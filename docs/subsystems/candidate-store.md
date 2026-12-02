# Candidate Store

English | [中文](candidate-store.zh.md)

`@deepseek-ai/dsh-candidate-store` owns the lifecycle of an induced artifact. A caller supplies the body; the store keeps it as a draft that no skill loader scans, records the measurement that allows promotion, writes the artifact into a skills directory a `skill-filesystem` provider scans, and then retires it through stale and archived states without deleting its evidence. `ctx.candidateStore` holds the durable records; the `candidate_store` tool is the model-facing consumer.

Source: [`packages/experimental/candidate-store/src/index.ts`](../../packages/experimental/candidate-store/src/index.ts)

## Use this package

Mount the storage hub, a backend, the domain form, and the filesystem, then the store and its tool. The service injects `storageDomain` and `fs`; the tool injects `tools` and `candidateStore`.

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

The active directory must be the one the deployed `@deepseek-ai/dsh-skill-filesystem` provider scans — a custom directory, the project's `.dsh/skills`, or the user skills root. The store writes the bundle form (`<name>/SKILL.md`); the provider is what makes a promoted candidate visible to the model.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `root` | required | Absolute root for draft bodies and evidence, one directory per candidate. |
| `activeSkillsDir` | required | Absolute skills directory a `skill-filesystem` provider scans. Activation writes `<name>/SKILL.md` here. |
| `staleAfterDays` | `30` | Days without use before an active candidate becomes stale. |
| `deleteAfterDays` | `365` | Days without use before an archived candidate becomes eligible for deletion. |
| `activeProjectRoots` | `[]` | Absolute project roots the deployment currently uses. Only their candidates are swept toward archived. |
| `toolVersions` | `{}` | Tool versions this deployment runs, merged over the versions a proposal recorded. A recall diffs the recorded ones against this map. |

### Requests and results

| Type | Fields |
|---|---|
| `ProposeRequest` | `patternId?`, `klass`, `name`, `description`, `whenToUse?`, `body`, `projectRoot`, `evidence` |
| `CandidateEvidence` | `occurrences`, `sessions`, `commandShapes`, `toolVersions?`, `note?` |
| `MeasurementInput` | A trial (`trialId`, `suiteId`, `revisionId`, `baselineScore`, `candidateScore`) or a human approval (`approvedBy`, `note?`) |
| `CandidateRecord` | `id`, `patternId?`, `klass`, `name`, `description`, `whenToUse?`, `state`, `projectRoot`, `bodyPath`, `evidence`, `environment`, `measurement?`, `promoteReason?`, `recallCount`, `recalledFrom?`, `sequence?`, dates |
| `SweepResult` | `sweepId`, `sweptAt`, `markedStale`, `archived`, `deleted`, `deleteEligible`, `failures` |
| `RecallRecord` | `id`, `patternId`, `recalledCandidateId`, `candidateId`, `recallCount`, `recalledAt`, `environment`, `diff`, `brief` |

`ctx.candidateStore.propose(request)` writes the draft body and its evidence, then stores a `proposed` record. `ctx.candidateStore.attachMeasurement(candidateId, measurement)` stores a trial result or a human approval and moves the record to `measured`. `ctx.candidateStore.promote(candidateId, reason)` activates a measured candidate. `ctx.candidateStore.touch(candidateId)` records a use. `ctx.candidateStore.sweep(now?, request?)` runs retirement. `ctx.candidateStore.recallRequest(patternId, current?)` re-proposes an archived match. `ctx.candidateStore.get(id)`, `ctx.candidateStore.list(query)`, and `ctx.candidateStore.readBody(id)` read the store.

## Lifecycle

| State | Meaning |
|---|---|
| `proposed` | A record and a draft body under `root`, invisible to the model. |
| `measured` | A trial result or a human approval is attached. |
| `active` | Written as `<activeSkillsDir>/<name>/SKILL.md`, so the skill provider's next scan enters it into the catalog. |
| `stale` | Still active, but `lastUsedAt` is older than `staleAfterDays` while its project is active. |
| `archived` | Removed from the skills directory; the body and evidence stay. |
| `recalled` | An archived candidate whose pattern recurred; the recall proposes a new record instead of reactivating this one. |

A sweep marks an active candidate stale, and a later sweep archives an already-stale candidate. The two passes are deliberate: the flag is observable and a person can react before the artifact leaves the catalog. Only a candidate whose `projectRoot` is listed in `activeProjectRoots` is swept this way; a candidate of an unlisted project stays in place until that project is listed again.

Deletion removes the record and then its body and evidence files. It happens only in a sweep that passes `deleteArchived`, and only for an archived candidate older than `deleteAfterDays` whose project is not active. A sweep without that request deletes nothing and reports the eligible candidates in `deleteEligible`. An archive or deletion that fails is reported in `failures` and does not abort the rest of the sweep.

## Promotion

A candidate becomes `active` only with a qualifying measurement, and the record keeps which source allowed it.

| `reason` | Qualifying measurement | Refusal when absent |
|---|---|---|
| `measured` | A trial whose `candidateScore` is not below its `baselineScore` | `CANDIDATE_UNMEASURED`; a worse trial refuses with `CANDIDATE_MEASUREMENT_REGRESSED` |
| `human-approved` | A recorded human approval with its author | `CANDIDATE_UNMEASURED`; a trial without an approval refuses with `CANDIDATE_APPROVAL_MISSING` |

Promotion also refuses a non-skill artifact with `CANDIDATE_CLASS_UNSUPPORTED`, an active name held by another candidate or by a file the store did not write with `CANDIDATE_NAME_IN_USE`, and a failed write with `CANDIDATE_ACTIVATION_FAILED`. The `SKILL.md` is written before the record is committed, so a failed write leaves the record unchanged. A candidate that is already active or stale is returned unchanged.

## Recall and the environment diff

`recallRequest(patternId, current?)` finds the archived candidate for the pattern with the highest durable transition sequence, compares the environment recorded at validation against the current one, stores the diff on a `recalls` record, marks the archived candidate `recalled`, and proposes the retained body as a new `proposed` record with one higher `recallCount` and no measurement. The diff compares three aspects:

| Aspect | Current side |
|---|---|
| `projectRoot` | The caller-supplied root, or `null` when the recorded root no longer resolves |
| `commandShapes` | The caller-supplied shapes, or the recorded ones when the store cannot observe the command world itself |
| `toolVersions` | The configured `toolVersions` map |

A recorded tool version the current map no longer carries is a change; a current version the candidate never recorded is not. The stored `brief` states which aspects changed, and the new candidate must be measured again before promotion. `recallCount` on the record and on the tool output is the signal that a pattern's scope was too narrow, because a candidate recalled twice has now failed the same retirement twice.

## Durable records

The `candidate_store` domain holds three tables in `per-record` layout: `candidates` keyed by candidate id, `sweeps` keyed by sweep id, and `recalls` keyed by recall id. Bodies and evidence live under `root`: `<id>/body.md` and `<id>/evidence.json` for a draft, and `<activeSkillsDir>/<name>/SKILL.md` while a candidate is active. Archiving removes the `SKILL.md` and leaves the candidate directory; deletion removes both files. The filesystem service has no directory removal, so an empty candidate directory remains after deletion.

The domain is at version 2. A candidate record carries a `sequence` the store assigns on creation and on every transition, which orders records newest first; version 1 records stay readable without conversion because the field is optional in the current schema, and a record without one orders behind every sequenced record.

## Related documentation

- [Skills](skills.md) — the skill registry and the `skill-filesystem` provider that makes an active candidate visible.
- [Filesystem](filesystem.md) — the `ctx.fs` seam this store writes through.
- [Storage](storage.md) — the storage hub and the domain data form behind the durable records.
- [Harness improvement](harness-improvement.md) — the trial result that can serve as the measurement.
- [Repetition miner](repetition-miner.md) — the instrument that reports the repeated work a candidate is induced from.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
