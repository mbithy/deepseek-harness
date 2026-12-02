# 重复挖掘

[English](repetition-miner.md) | 中文

`@deepseek-ai/dsh-repetition-miner` 从用户已持久化的 Session 中挖掘重复的工作，并连同每个模式所属的产物类别一并报告。它通过持久化接缝读取已存储日志，并在自己的 `repetition_miner` 存储域中按每个 Session 的水位累积记录。配置项 `source` 决定重复的单位：`user-request`（默认）挖掘人类提示词以及回答了它的工具调用，`tool-sequence` 挖掘一个轮次内连续的工具调用。该分析对 Session 是只读的：它不追加 Session 事件，也不创建任何 script、skill 或 note。

来源：[`packages/experimental/repetition-miner/src/index.ts`](../../packages/experimental/repetition-miner/src/index.ts)

## 使用本包

先挂载持有这些 Session 的持久化后端，再挂载存储中心及其后端，然后是挖掘服务，最后是面向模型的工具插件。服务注入 `sessionPersistence` 与 `storageDomain`；工具插件注入 `tools` 与 `repetitionMiner`。

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config:
    root: !!js dshHomePath('storage')
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: !!js dshHomePath('sessions')
- name: '@deepseek-ai/dsh-repetition-miner'
- name: '@deepseek-ai/dsh-repetition-miner/tools'
```

`ctx.repetitionMiner.mine(request)` 读取被选中的已存储日志，挖掘每个 Session 水位之后的事件，并返回运行记录；`full: true` 从零重新推导累积记录。`ctx.repetitionMiner.patterns(query)` 返回配置来源的记录，`ctx.repetitionMiner.runs(limit)` 返回运行历史。

### 请求与结果

| 类型 | 字段 |
|---|---|
| `MineRequest` | `full?`、`sessionIds?`、`limit?`、`includeSubagents?` |
| `MineResult` | `full`、`source`、`runId`、`startedAt`、`finishedAt`、`sessionsScanned`、`eventsScanned`、`newPatterns`、`updatedPatterns`、`prunedPatterns`、`refused`、`droppedWindows` |
| `PatternQuery` | `klass?`、`minOccurrences?`、`minSessions?`、`limit?` |
| `PatternPage` | `total`（应用上限前的匹配数）、`patterns`，按 `score` 排序 |
| `RunRecord` | 已存储的运行：`startedAt`、`finishedAt`、`source`、`sessionsScanned`、`eventsScanned`、`newPatterns`、`updatedPatterns`、`prunedPatterns` |

`sessionIds` 与 `limit` 选择 Session，`includeSubagents` 加入子 Session；`full` 拒绝这两种选择器，因为从子集重新推导会丢掉请求未包含的 Session 的记录。

## 持久化记录

`repetition_miner` 域为版本 3、`per-record` 布局，保存五张表：以 Session id 为键的 `watermarks`、以派生的工具序列模式 id 为键的 `patterns`、以派生的请求形状 id 为键的 `requests`、以聚类代表请求形状的 id 为键的 `clusters`，以及以每次运行的 id 为键的 `runs`。

| 记录 | 字段 |
|---|---|
| 水位 | `seq`（已挖掘的最高事件序号）、`minedAt`、`source?` |
| 工具序列模式 | `source`、`id`、`key`、`class`、`rule`、`ambiguity?`、`steps`、`occurrences`、`score`、`sessions`、`turns`、`firstSeen`、`lastSeen`、`failedOccurrences`、`attributedOccurrences`、`failureRate?`、`evidence` |
| 请求形状 | `source`、`id`、`shape`、`occurrences`、`sessions`、`firstSeen`、`lastSeen`、`failedOccurrences`、`attributedOccurrences`、`evidence`、`handling`、`primary`、`alternatives` |
| 请求聚类 | `source`、`id`、`key`、`class`、`rule`、`occurrences`、`score`、`sessions`、`shapes`、`firstSeen`、`lastSeen`、`failedOccurrences`、`attributedOccurrences`、`failureRate?`、`primary`、`alternatives`、`evidence` |
| 运行 | `startedAt`、`finishedAt`、`source`、`sessionsScanned`、`eventsScanned`、`newPatterns`、`updatedPatterns`、`prunedPatterns` |

请求形状是某一个归一化提示词的累积：它的计数、不同的 Session、最多五条证据引用，以及它被观察到的每种处理方式。请求聚类是派生出的产物：代表形状、汇总计数、成员形状数量以及最强的若干处理方式。一种处理方式是 `{ id, names, steps, occurrences }`，其中 `id` 标识精确的归一化步骤列表，`names` 是用 `>` 连接的有序工具名。

`firstSeen` 与 `lastSeen` 是 Unix epoch 毫秒的事件时间。`score` 是 `patterns()` 排序所用的收益估计；公式由本包 README 拥有。`failureRate` 为 `failedOccurrences / attributedOccurrences`，当没有任何出现带有已记录的轮次结果时缺省；记录以 `attributedOccurrences: 0` 表明这一点，而不是给出一个声称该模式从未失败的零。

该域声明 `compatibleVersions: [2]`，因此版本 2 的记录仍然可读。版本 2 的模式是工具序列模式，版本 2 的运行是工具序列运行，没有 `source` 的版本 2 水位记录的是工具序列位置。它们都是可丢弃的派生数据：在配置来源下的一次 `full` 运行会重写它重新推导的内容，而水位记录属于另一来源的运行会从零重新挖掘该 Session。

## 抽取与分类

在 `user-request` 下，一次出现是一个 `source.kind` 为 `user` 的 `user/message`；它的文本成为请求形状，其轮次中随后的工具调用成为处理方式。形状按 `0.8` 的词元集合 Jaccard 相似度聚类，并按规范顺序处理形状，因此聚类不依赖事件顺序或 Session 顺序。确切的归一化、词元、掩码与聚类规则由[本包 README](../../packages/experimental/repetition-miner/README.zh.md)拥有。

在 `tool-sequence` 下，一个模式是一个轮次内一到五个连续 `tool/call` 事件组成的段，由其有序的 `(工具名, 归一化参数)` 步骤标识。

请求聚类按其各次出现的处理方式分类，记录中写明触发的规则。

| 规则 | 类别 | 触发条件 |
|---|---|---|
| `no-handling` | `note` | 每次出现所在的轮次都没有运行任何工具调用。 |
| `fixed-command` | `script` | 每次出现都采用同一种精确处理，且每一步都是 shell 调用。 |
| `fixed-tool` | `tool` | 每次出现都采用同一种精确处理，且该处理是一次非 shell 调用。 |
| `stable-handling` | `skill` | 每次出现都采用同一种精确处理且含非 shell 步骤；或工具名序列稳定而参数变化。 |
| `variable-handling` | `note` | 各次出现的工具名序列不同。 |

只出现一次的请求会被累积但不会报告；当形状至少出现两次时它才成为聚类。

工具序列模式按其步骤构成分类。

| 规则 | 类别 | 触发条件 |
|---|---|---|
| `single-step` | `note` | 窗口只有一个步骤。 |
| `all-shell` | `script` | 每一步都是 shell 调用。 |
| `judgement-step` | `skill` | 至少一步不是 shell 调用。 |

同时包含 shell 与非 shell 步骤的窗口是有歧义的情形，由文档化的决胜规则决定：全部为 shell 即 script，至少一步非 shell 即 skill。此类记录带有 `ambiguity: 'rules'`。

## 增量挖掘

在 `user-request` 下，当且仅当请求序号超过该 Session 的水位时，这次出现是新的，因此后续追加延长的轮次不会重复计入已经记录的请求。请求形状从第一次出现起累积，因此一次运行中见过、之后又见到的请求会成为一个聚类，无需 `full` 运行。聚类在每次运行后由累积的形状派生；运行会重写成员或计数发生变化的聚类，并删除失去重复的聚类。

在 `tool-sequence` 下，当且仅当窗口最后一次调用的序号超过水位时，该窗口是新的，因此跨越切点的窗口只计一次，已计过的窗口不会再次计入。窗口只在重复之后才被记录，严格作为更长已存储窗口前缀的窗口不会被存储。累积记录先于水位推进写入，因此写入失败会让水位落后于日志而不是超前，`full` 运行会修复任何残留。运行在服务实例上串行化。

域在打开时载入整张累积表，因此表以 `maxPatterns`（默认 20000）为上限。在 `tool-sequence` 下上限作用于已存储模式；在 `user-request` 下作用于请求形状，因此聚类数量不会超过它们。会超过上限的运行在写入前淘汰记录，先淘汰评分最低的、`note` 先于其他类别，并在 `prunedPatterns` 中报告数量；`pruneLowestScore: false` 改为淘汰最久未出现的记录。

已存储水位标识写入它的来源，因此在另一来源下的运行会从零开始该 Session，而不是静默地什么都不挖。

## 相关文档

- [上下文报告](context-report.zh.md) — 面向同一已持久化语料的姊妹只读测量工具。
- [持久化](persistence.zh.md) — `SessionPersistence` 接缝与 JSONL 后端。
- [会话查询](session-query.zh.md) — 本挖掘器读取日志所用的冷读辅助。
- [存储](storage.zh.md) — 持久化记录背后的存储中心与域数据形式。
- [会话](session.zh.md) — 挖掘器读取的 `user/message`、`tool/call` 与 `turn/end` 事件。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxrepetitionminer--repetitionminerservice"></a>

### `ctx.repetitionMiner` — `RepetitionMinerService`

Incremental miner for repeated work in persisted Sessions.

Every run reads the selected stored logs through `ctx.sessionPersistence`, mines only the events after each Session's watermark, and accumulates them in the `repetition_miner` domain. Under `user-request` (the default) a human prompt becomes a normalised request shape, its turn's tool calls become the handling, and near-identical shapes derive into clusters. Under `tool-sequence` contiguous runs of `tool/call` inside a turn become patterns.

A record is stored once it repeats, because one occurrence is not yet a repetition. A tool-sequence window that is a strict prefix of a longer stored window is not stored, because the longer window carries the information. The accumulated table is capped at Config.maxPatterns, and a run that would exceed it evicts records before writing. Those records are resident memory for as long as the domain is open, so the cap bounds the service, not only the disk. Accumulated records are written before the watermarks advance, so a failed write leaves the watermarks behind the log rather than ahead of it; a `full` run re-derives the tables from zero and repairs any residue. Queries rank by estimated payoff (`score`) rather than raw frequency.

A run holds one Session at a time: each stored log is decoded, folded into the accumulators entry by entry, and released before the next log is decoded, so peak memory follows the largest single Session plus the accumulated records rather than the whole corpus.

Runs are serialized: a second `mine` call starts after the first settles, so two callers cannot mine the same events twice.

```ts cordis-catalog
/**
 * Mine the selected Sessions.
 *
 * The default run mines only the events after each Session's watermark, so a
 * second run over an unchanged corpus mines nothing. A record is recorded
 * only after it repeats, so a sequence or request seen once is not a pattern
 * yet and, because its events are then behind the watermark, a recurrence in
 * a later run starts a fresh count under `tool-sequence`; request shapes keep
 * accumulating. A `full` run ignores and replaces the accumulated tables and
 * re-mines every selected Session from zero; it refuses a partial selection
 * because re-deriving from a subset would drop the records of every Session
 * the request left out. Whichever kind of run, the accumulated table never
 * grows past {@link Config.maxPatterns}: a run that would exceed it evicts
 * records before writing and reports the count in `prunedPatterns`. A single
 * Session contributes at most {@link Config.maxWindowsPerSession} unseen
 * entries to the running table; the rest are dropped and counted in
 * `droppedWindows`.
 *
 * @param request - selection, bound, and whether to re-derive from zero.
 * @returns the run record and what it covered.
 * @throws {TypeError} for an invalid bound, or for `full` combined with a partial selection.
 */
async mine(request: MineRequest = {}): Promise<MineResult>

/**
 * Query the accumulated patterns of the configured source.
 * @param request - class, occurrence and Session floors, and an optional page bound.
 * @returns the matching patterns ordered by score, plus the total before the bound.
 * @throws {TypeError} when `limit` is not a positive safe integer.
 */
async patterns(request: PatternQuery = {}): Promise<PatternPage>

/**
 * List the most recent mining runs.
 * @param limit - how many runs to return, newest first.
 * @returns the run records, newest start first.
 * @throws {TypeError} when `limit` is not a positive safe integer.
 */
async runs(limit: number): Promise<RunRecord[]>
```

Source: [`packages/experimental/repetition-miner/src/index.ts`](../../packages/experimental/repetition-miner/src/index.ts)
<!-- END GENERATED cordis-surface -->
