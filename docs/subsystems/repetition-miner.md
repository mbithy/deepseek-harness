# Repetition Miner

English | [中文](repetition-miner.zh.md)

`@deepseek-ai/dsh-repetition-miner` mines a user's persisted Sessions for repeated work and reports each pattern with the artifact class it belongs to. It reads stored logs through the persistence seam and accumulates records in its own `repetition_miner` storage domain behind per-Session watermarks. The configured `source` chooses the repeated unit: `user-request` (the default) mines the human prompt and the tool calls that answered it, and `tool-sequence` mines contiguous tool calls inside a turn. The analysis is read-only over Sessions: it appends no session event and creates no script, skill, or note.

Source: [`packages/experimental/repetition-miner/src/index.ts`](../../packages/experimental/repetition-miner/src/index.ts)

## Use this package

Mount the persistence backend that holds the Sessions, the storage hub and its backends, then the miner service, then the model-facing tool plugin. The service injects `sessionPersistence` and `storageDomain`; the tool plugin injects `tools` and `repetitionMiner`.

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

`ctx.repetitionMiner.mine(request)` reads the selected stored logs, mines the events after each Session's watermark, and returns the run record; `full: true` re-derives the accumulated records from zero. `ctx.repetitionMiner.patterns(query)` returns the records of the configured source, and `ctx.repetitionMiner.runs(limit)` returns the run history.

### Requests and results

| Type | Fields |
|---|---|
| `MineRequest` | `full?`, `sessionIds?`, `limit?`, `includeSubagents?` |
| `MineResult` | `full`, `source`, `runId`, `startedAt`, `finishedAt`, `sessionsScanned`, `eventsScanned`, `newPatterns`, `updatedPatterns`, `prunedPatterns`, `refused`, `droppedWindows` |
| `PatternQuery` | `klass?`, `minOccurrences?`, `minSessions?`, `limit?` |
| `PatternPage` | `total` (matches before the bound), `patterns`, ordered by `score` |
| `RunRecord` | The stored run: `startedAt`, `finishedAt`, `source`, `sessionsScanned`, `eventsScanned`, `newPatterns`, `updatedPatterns`, `prunedPatterns` |

`sessionIds` and `limit` select Sessions, and `includeSubagents` adds child Sessions; `full` refuses either selector because re-deriving from a subset would drop the records of Sessions the request left out.

## Durable records

The `repetition_miner` domain is version 3, `per-record` layout, and holds five tables: `watermarks` keyed by Session id, `patterns` keyed by the derived tool-sequence pattern id, `requests` keyed by the derived request-shape id, `clusters` keyed by the id of the cluster's representative request shape, and `runs` keyed by a per-run id.

| Record | Fields |
|---|---|
| Watermark | `seq` (highest mined event sequence), `minedAt`, `source?` |
| Tool-sequence pattern | `source`, `id`, `key`, `class`, `rule`, `ambiguity?`, `steps`, `occurrences`, `score`, `sessions`, `turns`, `firstSeen`, `lastSeen`, `failedOccurrences`, `attributedOccurrences`, `failureRate?`, `evidence` |
| Request shape | `source`, `id`, `shape`, `occurrences`, `sessions`, `firstSeen`, `lastSeen`, `failedOccurrences`, `attributedOccurrences`, `evidence`, `handling`, `primary`, `alternatives` |
| Request cluster | `source`, `id`, `key`, `class`, `rule`, `occurrences`, `score`, `sessions`, `shapes`, `firstSeen`, `lastSeen`, `failedOccurrences`, `attributedOccurrences`, `failureRate?`, `primary`, `alternatives`, `evidence` |
| Run | `startedAt`, `finishedAt`, `source`, `sessionsScanned`, `eventsScanned`, `newPatterns`, `updatedPatterns`, `prunedPatterns` |

A request shape is the accumulation of one normalised prompt: its counts, distinct Sessions, up to five evidence references, and every handling it was seen with. A request cluster is the derived artifact: the representative shape, the summed counts, the member-shape count, and the strongest handlings. A handling is `{ id, names, steps, occurrences }`, where `id` identifies the exact normalised step list and `names` is the ordered tool names joined with `>`.

`firstSeen` and `lastSeen` are event times in Unix epoch milliseconds. `score` is the payoff estimate `patterns()` ranks by; the package README owns the formula. `failureRate` is `failedOccurrences / attributedOccurrences` and is absent when no occurrence had a recorded turn outcome, which the record shows as `attributedOccurrences: 0` rather than as a zero that would claim the pattern never failed.

The domain declares `compatibleVersions: [2]`, so version 2 records stay readable. A version 2 pattern is a tool-sequence pattern, a version 2 run is a tool-sequence run, and a version 2 watermark without `source` records a tool-sequence position. All of them are disposable derived data: a `full` run under the configured source rewrites what it re-derives, and a run whose stored watermark names the other source re-mines that Session from zero.

## Extraction and classification

Under `user-request`, one occurrence is a `user/message` whose `source.kind` is `user`; its text becomes a request shape and its turn's later tool calls become the handling. Shapes are clustered by token-set Jaccard similarity at 0.8, taking shapes in a canonical order so the clusters do not depend on event or Session order. The exact normalisation, token, masking, and clustering rules belong to the [package README](../../packages/experimental/repetition-miner/README.md).

Under `tool-sequence`, a pattern is a contiguous run of one through five `tool/call` events inside one turn, identified by its ordered `(tool name, normalised arguments)` steps.

A request cluster is classified by how its occurrences were handled, and the record names the rule that fired.

| Rule | Class | Firing condition |
|---|---|---|
| `no-handling` | `note` | Every occurrence's turn ran no tool call. |
| `fixed-command` | `script` | Every occurrence had the same exact handling, and every step is a shell call. |
| `fixed-tool` | `tool` | Every occurrence had the same exact handling of one non-shell call. |
| `stable-handling` | `skill` | Every occurrence had the same exact handling with a non-shell step; or the tool-name sequence is stable while the arguments vary. |
| `variable-handling` | `note` | The tool-name sequences differ between occurrences. |

A request seen once is accumulated but not reported; it becomes a cluster once the shape occurs at least twice.

A tool-sequence pattern is classified by its step composition.

| Rule | Class | Firing condition |
|---|---|---|
| `single-step` | `note` | The window has one step. |
| `all-shell` | `script` | Every step is a shell call. |
| `judgement-step` | `skill` | At least one step is not a shell call. |

A window that mixes shell and non-shell steps is the ambiguous case, so the documented tie-break decides it: every step shell is a script, at least one non-shell step is a skill. Such a record carries `ambiguity: 'rules'`.

## Incremental mining

Under `user-request`, an occurrence is new exactly when its request sequence is past the Session's watermark, so a turn that a later append extends never re-counts a request already recorded. Request shapes accumulate from their first occurrence, so a request seen in one run and again in a later run becomes a cluster without a `full` run. Clusters are derived from the accumulated shapes after each run; a run rewrites the clusters whose membership or counts changed and deletes the clusters that lost their repetition.

Under `tool-sequence`, a window is new exactly when its last call's sequence is past the watermark, so a window that spans the cut is counted once and a window already counted is never counted again. A window is recorded only once it repeats, and a window that is a strict prefix of a longer stored window is not stored. Accumulated records are written before the watermarks advance, so a failed write leaves a watermark behind the log rather than ahead of it, and a `full` run repairs any residue. Runs are serialized on the service instance.

The domain loads the whole accumulated table when it opens, so the table is capped at `maxPatterns` (default 20000). Under `tool-sequence` the cap applies to stored patterns; under `user-request` it applies to request shapes, so clusters never outnumber them. A run that would exceed the cap evicts records before writing, lowest score first with `note` before anything else, and reports the count in `prunedPatterns`; `pruneLowestScore: false` evicts the least recently seen records instead.

A stored watermark names the source that wrote it, so a run under the other source starts that Session from zero instead of silently mining nothing.

## Related documentation

- [Context report](context-report.md) — the sibling read-only instrument over the same persisted corpus.
- [Persistence](persistence.md) — the `SessionPersistence` seam and the JSONL backend.
- [Session query](session-query.md) — the cold-read helper this miner reads logs with.
- [Storage](storage.md) — the storage hub and the domain data form behind the durable records.
- [Sessions](session.md) — the `user/message`, `tool/call`, and `turn/end` events the miner reads.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
