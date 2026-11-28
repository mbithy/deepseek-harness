# Context Report

English | [中文](context-report.zh.md)

`@deepseek-ai/dsh-context-report` measures how a Session spent its request context. It lists persisted Sessions through the persistence seam, folds each Session's durable events into a focus profile, and aggregates those profiles over a corpus. The analysis is read-only: it appends no session event, declares no storage domain, and mutates no stored log.

Source: [`packages/experimental/context-report/src/index.ts`](../../packages/experimental/context-report/src/index.ts)

## Use this package

Mount the persistence backend that already holds the Sessions, then the report service, then the model-facing tool plugin. The service injects `sessionPersistence`; the tool plugin injects `tools` and `contextReport`.

```yaml
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: !!js dshHomePath('sessions')
- name: '@deepseek-ai/dsh-context-report'
- name: '@deepseek-ai/dsh-context-report/tools'
```

`ctx.contextReport.analyze(header, events)` is a pure fold over the supplied events. `ctx.contextReport.corpus(request)` lists stored Sessions, reads each selected log through `readColdSessionLog`, and records a Session the backend or format refuses in the report's `refused` list instead of aborting the run. `ctx.contextReport.render(report)` returns deterministic Markdown with one measurement label beside every number.

## Measurement labels

Byte totals, record counts, and provider token usage are read or derived from recorded values. Component token shares and compaction shadow prices come from the token-meter's fixed-density estimator.

| Metric | Label | Source |
|---|---|---|
| `requests` | exact | one observation per `assistant/message` or `assistant/attempt` |
| `contextBytes` | exact | UTF-8 text bytes of each observed request surface |
| `share.bytes` | exact | UTF-8 text bytes of the final request surface by component |
| `share.tokens` | approximate | fixed-density estimator over the same components |
| `supersededRuntimeContext` | exact | runtime-context snapshot nodes before the last one |
| `toolSurface` | exact | the final `request/header` tool schemas |
| `skillCatalog` | exact | the latest skill-catalog node's entries |
| `resultBytes` | exact | recorded `tool/result` and `tool/ptc-dispatch` text |
| `largestResults` | exact | the same recorded result bytes, ranked |
| `toolResultCost` | exact | per-tool `tool/call` counts and `tool/result` bytes, results, and errors |
| `waste` | exact | repeated call keys, repeated read paths, steps without a call |
| `tokens` | exact | provider usage samples plus their four disjoint counters |
| `compaction.count` | exact | `compaction/summary` plus `compaction/prune` records |
| `compaction.shadowedTokenCount` | approximate | the recorded heuristic shadow prices |

## Reading path

The fold applies each event's `surfaceOp`: `append` pushes the projection, and a replace splices the cited nodes before inserting the new one. A request observation snapshots the surface at each `assistant/message` or `assistant/attempt` before that event settles, so the settlement itself never enters the request it answers. A subagent child contributes only its child-owned events; the corpus slices the stored log at `inheritedEventCount` before folding, which is why a replacement citing an inherited node appends instead of failing.

## Related documentation

- [Persistence](persistence.md) — the `SessionPersistence` seam and the JSONL backend.
- [Session query](session-query.md) — the cold-read helper this analyzer uses.
- [Tools](tools.md) — the tool definition and execution pipeline the model-facing plugin uses.
- [Token meter](token-meter.md) — the fixed-density estimator behind the approximate labels.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcontextreport--contextreportservice"></a>

### `ctx.contextReport` — `ContextReportService`

Read-only corpus analyzer for persisted Sessions.

The service never writes: ContextReportService.analyze is a pure fold, and ContextReportService.corpus only lists and reads stored logs through `ctx.sessionPersistence`. A Session whose backend or format refuses a read is reported in the corpus as refused instead of aborting the whole run.

```ts cordis-catalog
/**
 * Fold one Session's events into its focus profile.
 *
 * The caller passes exactly the events to analyze: a subagent child's inherited
 * prefix is excluded by slicing at the stored inherited event count.
 *
 * @param header - stored Session header supplying identity, creation time, and delegation depth.
 * @param events - durable events in seq order.
 * @returns the Session focus profile with a measurement label per metric.
 */
analyze(header: SessionHeader, events: readonly SessionEvent[]): SessionFocusProfile

/**
 * Analyze the persisted corpus.
 *
 * `limit` selects the most recently created Sessions after the subagent
 * selector applies. A listed Session that the backend or format refuses to
 * read is recorded in `refused`; the remaining Sessions still produce a report.
 *
 * @param request - optional Session bound and subagent selector.
 * @returns the corpus report, including per-Session profiles and per-depth aggregates.
 * @throws {TypeError} when `limit` is not a positive safe integer.
 */
async corpus(request: CorpusRequest = {}): Promise<CorpusReport>

/**
 * Render one corpus report as deterministic Markdown.
 * @param report - the report to render.
 * @returns Markdown text with one measurement label beside every number.
 */
render(report: CorpusReport): string
```

Types: [SessionEvent](session.md) · [SessionHeader](persistence.md)

Source: [`packages/experimental/context-report/src/index.ts`](../../packages/experimental/context-report/src/index.ts)
<!-- END GENERATED cordis-surface -->
