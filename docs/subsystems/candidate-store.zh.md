# 候选库

[English](candidate-store.md) | 中文

`@deepseek-ai/dsh-candidate-store` 掌管一个诱导产物的完整生命周期。正文由调用方提供；本库先把它保存为任何 skill 加载器都不会扫描的草稿，记录允许晋升的度量，再把产物写入 `skill-filesystem` 提供方会扫描的技能目录，最后经由过期与归档状态将其退役，同时不删除证据。`ctx.candidateStore` 持有持久记录；`candidate_store` 工具是面向模型的消费方。

来源：[`packages/experimental/candidate-store/src/index.ts`](../../packages/experimental/candidate-store/src/index.ts)

## 使用本包

先挂载存储中心、一个后端、域数据形式与文件系统，再挂载本库及其工具。服务注入 `storageDomain` 与 `fs`；工具注入 `tools` 与 `candidateStore`。

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config:
    root: !!js dshHomePath('storage')
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-fs-local'
- name: '@deepseek-ai/dsh-candidate-store'
  config:
    root: !!js dshHomePath('candidate-store')
    activeSkillsDir: !!js dshHomePath('skills')
    activeProjectRoots:
      - !!js dshPath('workspace')
- name: '@deepseek-ai/dsh-candidate-store/tools'
```

活动目录必须正是部署中 `@deepseek-ai/dsh-skill-filesystem` 提供方所扫描的目录——自定义目录、项目的 `.dsh/skills`，或用户技能根目录。本库写出目录包形式（`<name>/SKILL.md`）；正是该提供方让晋升后的候选对模型可见。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `root` | 必填 | 草稿正文与证据的绝对根目录，每个候选一个目录。 |
| `activeSkillsDir` | 必填 | `skill-filesystem` 提供方扫描的绝对技能目录。激活时在此写入 `<name>/SKILL.md`。 |
| `staleAfterDays` | `30` | 活跃候选在被标记为过期之前允许的未使用天数。 |
| `deleteAfterDays` | `365` | 已归档候选在可被删除之前允许的未使用天数。 |
| `activeProjectRoots` | `[]` | 部署当前使用的绝对项目根。只有这些项目的候选会朝归档方向被清理。 |
| `toolVersions` | `{}` | 本部署运行的工具版本，会覆盖提案记录的版本。召回时用该映射对比已记录版本。 |

### 请求与结果

| 类型 | 字段 |
|---|---|
| `ProposeRequest` | `patternId?`、`klass`、`name`、`description`、`whenToUse?`、`body`、`projectRoot`、`evidence` |
| `CandidateEvidence` | `occurrences`、`sessions`、`commandShapes`、`toolVersions?`、`note?` |
| `MeasurementInput` | 一次试验（`trialId`、`suiteId`、`revisionId`、`baselineScore`、`candidateScore`），或一次人工批准（`approvedBy`、`note?`） |
| `CandidateRecord` | `id`、`patternId?`、`klass`、`name`、`description`、`whenToUse?`、`state`、`projectRoot`、`bodyPath`、`evidence`、`environment`、`measurement?`、`promoteReason?`、`recallCount`、`recalledFrom?`、`sequence?` 与各时间戳 |
| `SweepResult` | `sweepId`、`sweptAt`、`markedStale`、`archived`、`deleted`、`deleteEligible`、`failures` |
| `RecallRecord` | `id`、`patternId`、`recalledCandidateId`、`candidateId`、`recallCount`、`recalledAt`、`environment`、`diff`、`brief` |

`ctx.candidateStore.propose(request)` 写入草稿正文及其证据，然后保存一条 `proposed` 记录。`ctx.candidateStore.attachMeasurement(candidateId, measurement)` 保存试验结果或人工批准，并把记录移到 `measured`。`ctx.candidateStore.promote(candidateId, reason)` 激活一个已度量候选。`ctx.candidateStore.touch(candidateId)` 记录一次使用。`ctx.candidateStore.sweep(now?, request?)` 执行退役。`ctx.candidateStore.recallRequest(patternId, current?)` 重新提案一个已归档匹配。`ctx.candidateStore.get(id)`、`ctx.candidateStore.list(query)` 与 `ctx.candidateStore.readBody(id)` 读取本库。

## 生命周期

| 状态 | 含义 |
|---|---|
| `proposed` | `root` 下的一条记录与一份草稿正文，对模型不可见。 |
| `measured` | 已附带试验结果或人工批准。 |
| `active` | 已写为 `<activeSkillsDir>/<name>/SKILL.md`，因此技能提供方的下一次扫描会把它纳入目录。 |
| `stale` | 仍在目录中，但在其项目活跃时 `lastUsedAt` 已早于 `staleAfterDays`。 |
| `archived` | 已从技能目录移除；正文与证据保留。 |
| `recalled` | 一个模式再次出现、从而被召回的已归档候选；召回会提案一条新记录，而不是重新激活这条记录。 |

一次清理把活跃候选标记为过期，稍后的清理再把已经过期的候选归档。两次处理是刻意的：标记可被观察到，人可以在产物离开目录之前作出反应。只有 `projectRoot` 列在 `activeProjectRoots` 中的候选会这样被清理；未列出项目的候选留在原处，直到该项目再次被列出。

删除先移除记录，再移除其正文与证据文件。它只发生在传入 `deleteArchived` 的清理中，且只针对早于 `deleteAfterDays`、项目已不活跃的已归档候选。没有该请求的清理不删除任何内容，并把符合条件的候选报告在 `deleteEligible` 中。归档或删除失败会报告在 `failures` 中，且不会中断清理的其余部分。

## 晋升

候选只有在携带合格度量时才变为 `active`，记录会保留是哪种来源允许了晋升。

| `reason` | 合格度量 | 缺失时的拒绝 |
|---|---|---|
| `measured` | 一次 `candidateScore` 不低于 `baselineScore` 的试验 | `CANDIDATE_UNMEASURED`；更差的试验以 `CANDIDATE_MEASUREMENT_REGRESSED` 拒绝 |
| `human-approved` | 一条带作者的人工批准 | `CANDIDATE_UNMEASURED`；只有试验而无批准时以 `CANDIDATE_APPROVAL_MISSING` 拒绝 |

晋升还会以 `CANDIDATE_CLASS_UNSUPPORTED` 拒绝非 skill 产物，以 `CANDIDATE_NAME_IN_USE` 拒绝被其他候选或非本库写入的文件占用的名称，并以 `CANDIDATE_ACTIVATION_FAILED` 拒绝失败的写入。`SKILL.md` 先于记录提交写入，因此写入失败会让记录保持不变。已经处于活跃或过期状态的候选会原样返回。

## 召回与环境差异

`recallRequest(patternId, current?)` 找到该模式中持久转换序号最高的已归档候选，把验证时记录的环境与当前环境比较，将差异存入一条 `recalls` 记录，把已归档候选标记为 `recalled`，并把保留的正文提案为一条新的 `proposed` 记录，其 `recallCount` 加一且不带度量。差异比较三个方面：

| 方面 | 当前侧 |
|---|---|
| `projectRoot` | 调用方提供的根；当记录的根不再可解析时为 `null` |
| `commandShapes` | 调用方提供的形态；当本库无法自行观察命令世界时为已记录的形态 |
| `toolVersions` | 配置中的 `toolVersions` 映射 |

已记录而当前映射不再携带的工具版本属于变更；候选从未记录、仅当前存在的新版本不算变更。存储的 `brief` 说明哪些方面发生了变化，新候选在晋升前必须重新度量。记录与工具输出上的 `recallCount` 是模式范围过窄的信号，因为一个被召回两次的候选已经两次未能通过同一轮退役。

## 持久记录

`candidate_store` 域以 `per-record` 布局持有三张表：按候选 id 索引的 `candidates`、按清理 id 索引的 `sweeps`，以及按召回 id 索引的 `recalls`。正文与证据位于 `root` 之下：草稿为 `<id>/body.md` 与 `<id>/evidence.json`，候选活跃期间为 `<activeSkillsDir>/<name>/SKILL.md`。归档移除 `SKILL.md` 并保留候选目录；删除移除这两个文件。文件系统服务没有目录删除操作，因此删除后仍会留下一个空的候选目录。

该域处于版本 2。候选记录携带本库在创建时以及每次转换时分配的 `sequence`，它按从新到旧排列记录；版本 1 的记录无需转换仍可读取，因为该字段在当前模式中是可选的，而没有该字段的记录排在任何带序号的记录之后。

## 相关文档

- [Skills](skills.zh.md) — 技能注册表，以及让活跃候选可见的 `skill-filesystem` 提供方。
- [Filesystem](filesystem.zh.md) — 本库写入所经过的 `ctx.fs` 接缝。
- [Storage](storage.zh.md) — 存储中心，以及持久记录背后的域数据形式。
- [Harness improvement](harness-improvement.zh.md) — 可作为度量的试验结果。
- [Repetition miner](repetition-miner.zh.md) — 报告候选所诱导的重复工作的工具。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcandidatestore--candidatestoreservice"></a>

### `ctx.candidateStore` — `CandidateStoreService`

Lifecycle store for induced artifacts.

A candidate is proposed with a caller-supplied body and evidence; the body and an `evidence.json` are written into their own directory under Config.root, and a lifecycle record is stored in the `candidate_store` domain. Nothing is visible to the model until `promote` writes `<name>/SKILL.md` into Config.activeSkillsDir, which is visible only because a `skill-filesystem` provider scans that directory. `archive` removes the file and keeps the body, and `recallRequest` proposes the archived body again with an environment diff and without a measurement, so a recall cannot skip revalidation.

```ts cordis-catalog
/**
 * Propose a candidate from a caller-supplied body.
 *
 * The draft body and its `evidence.json` are written before the record, so a
 * failed write leaves no candidate behind. The record starts `proposed` and is
 * invisible to the model: it lives under {@link Config.root}, never in a
 * directory the skill loader scans.
 *
 * @param request - class, name, description, body, project root, and evidence.
 * @returns the stored candidate record.
 * @throws {CandidateStoreError} `CANDIDATE_INVALID_ARGUMENT` for a malformed
 * request, `CANDIDATE_DRAFT_FAILED` when a draft file cannot be written.
 */
async propose(request: ProposeRequest): Promise<CandidateRecord>

/**
 * Attach a trial result or a human approval to a candidate.
 *
 * The record moves to `measured`. The measurement is stored as reported: a
 * trial that scored below its baseline is kept and refuses promotion later,
 * because hiding a bad result would defeat the gate. Attaching again replaces
 * the measurement; the store's clock stamps the attachment time.
 *
 * @param candidateId - candidate to measure.
 * @param measurement - trial result or human approval.
 * @returns the updated record.
 * @throws {CandidateStoreError} `CANDIDATE_NOT_FOUND` for an unknown id,
 * `CANDIDATE_STATE` when the candidate is already active,
 * `CANDIDATE_INVALID_ARGUMENT` for a malformed measurement.
 */
async attachMeasurement(candidateId: string, measurement: MeasurementInput): Promise<CandidateRecord>

/**
 * Promote a measured candidate into the active skills directory.
 *
 * Promotion refuses unless the attached measurement qualifies for the
 * requested reason: a trial whose score is not below its baseline, or a
 * recorded human approval. The `SKILL.md` is written before the record is
 * committed, so a failed write leaves the record unchanged; when an unrelated
 * file already occupies `<name>/SKILL.md`, or another active candidate holds
 * the name, the promotion is refused rather than overwriting it. A candidate
 * that is already active or stale is returned unchanged.
 *
 * @param candidateId - candidate to activate.
 * @param reason - which source allows activation.
 * @returns the active record.
 * @throws {CandidateStoreError} `CANDIDATE_UNMEASURED`,
 * `CANDIDATE_MEASUREMENT_REGRESSED`, `CANDIDATE_APPROVAL_MISSING`,
 * `CANDIDATE_CLASS_UNSUPPORTED`, `CANDIDATE_NAME_IN_USE`,
 * `CANDIDATE_STATE`, or `CANDIDATE_ACTIVATION_FAILED`.
 */
async promote(candidateId: string, reason: PromotionReason): Promise<CandidateRecord>

/**
 * Record that a candidate was just used, moving a stale candidate back to active.
 *
 * The store cannot observe a skill load itself; the consumer that loads the
 * artifact calls this so the age-based sweep measures use rather than age. A
 * candidate outside `active` or `stale` cannot be used.
 *
 * @param candidateId - candidate that was used.
 * @throws {CandidateStoreError} `CANDIDATE_NOT_FOUND` for an unknown id, or `CANDIDATE_STATE` when the candidate is not in the catalog.
 */
async touch(candidateId: string): Promise<void>

/**
 * Run one retirement sweep.
 *
 * An active candidate of an active project whose `lastUsedAt` is older than
 * {@link Config.staleAfterDays} becomes stale; a stale candidate past the same
 * age is archived, which removes its `SKILL.md` and keeps its body and
 * evidence. Two sweeps separate the flag from the removal so the stale state
 * is observable and a person can react between them. Deletion happens only
 * for an archived candidate older than {@link Config.deleteAfterDays} whose
 * project is not active, and only when the request asks for it explicitly;
 * otherwise those candidates are reported in `deleteEligible`. Every
 * transition is committed on its own, and a failed archive or deletion is
 * reported in `failures` without aborting the rest of the sweep.
 *
 * @param now - sweep clock in Unix epoch milliseconds; defaults to the current time.
 * @param request - explicit deletion request.
 * @returns the sweep result, also stored as a run record.
 * @throws {TypeError} when `now` is not a finite non-negative number.
 */
async sweep(now: number = Date.now(), request: SweepRequest = {}): Promise<SweepResult>

/**
 * Re-propose an archived candidate whose pattern recurred.
 *
 * The most recently archived candidate for the pattern is diffed against the
 * current environment; the diff is stored on the recall and becomes the
 * revalidation brief. "Most recently archived" is the record whose durable
 * transition sequence is highest, so a pattern with several candidates
 * archived by one sweep resolves deterministically instead of by archive time
 * or record id. The archived candidate is marked `recalled` and a new
 * record starts `proposed` with the retained body and evidence, one higher
 * `recallCount`, and no measurement, so promotion refuses until the new
 * candidate is measured again.
 *
 * @param patternId - pattern whose archived candidate should return.
 * @param current - observed current environment; omitted derives it from the recorded root and the configured tool versions.
 * @returns the stored recall, or `undefined` when the pattern has no archived candidate.
 * @throws {CandidateStoreError} `CANDIDATE_BODY_UNAVAILABLE` for a missing
 * archived body, or `CANDIDATE_RECALL_FAILED` when the recall cannot be committed.
 */
async recallRequest(patternId: string, current?: CurrentEnvironment): Promise<RecallRecord | undefined>

/**
 * Read one stored candidate.
 * @param id - candidate id.
 * @returns the record, or `undefined` when the store holds none.
 */
get(id: string): CandidateRecord | undefined

/**
 * List candidates matching a query.
 * @param query - state, pattern, project, and bound filters.
 * @returns matching records, most recently created or transitioned first by their durable sequence.
 * @throws {TypeError} when `limit` is not a positive safe integer.
 */
list(query: CandidateQuery = {}): readonly CandidateRecord[]

/**
 * Read the draft body of one stored candidate.
 * @param candidateId - candidate whose body to read.
 * @returns the draft body text.
 * @throws {CandidateStoreError} `CANDIDATE_NOT_FOUND` for an unknown id, or `CANDIDATE_BODY_UNAVAILABLE` when the file cannot be read.
 */
async readBody(candidateId: string): Promise<string>
```

Source: [`packages/experimental/candidate-store/src/index.ts`](../../packages/experimental/candidate-store/src/index.ts)
<!-- END GENERATED cordis-surface -->
