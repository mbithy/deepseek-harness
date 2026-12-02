# Idle Maintenance

English | [中文](idle-maintenance.zh.md)

`@deepseek-ai/dsh-idle-maintenance` runs the maintenance pass that decides whether the persisted corpus holds new repeated-work material and, only when it does, scans for it out of process. The pass is free while nothing changed: it compares the persistence listing against a persisted watermark and stops before any log read or child process. A scan that does run happens in a child program, so the decoded Session logs — the dominant peak of a full mining scan — are allocated outside the long-lived Host.

Source: [`packages/experimental/idle-maintenance/src/index.ts`](../../packages/experimental/idle-maintenance/src/index.ts)

## Use this package

Mount the agent roster, the persistence backend that holds the Sessions, the storage hub with its domain form, and a subprocess provider, then the pass. It injects `agents`, `sessionPersistence`, `storageDomain`, and `subprocess`.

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
- name: '@deepseek-ai/dsh-subprocess-local'
- name: '@deepseek-ai/dsh-idle-maintenance'
  config:
    enabled: true
    agent: session-of-the-owning-agent
    sessionsRoot: !!js dshHomePath('sessions')
    storageRoot: !!js dshHomePath('storage')
```

`enabled: false` is the shipped state. A pass that names no owner, or no root, fails the plugin load rather than failing on every interval.

### Requests and results

| Operation | Returns |
|---|---|
| `runPass()` | The stored `PassRecord` for the pass it ran |
| `history(limit)` | The stored pass history, newest start first, at most the last 20 |

A pass record reports one of four outcomes — `skipped`, `unchanged`, `reported`, `failed` — and, when it scanned, the child's run counters, the refused count, and the classified change counts.

## The pass

| Step | What decides it |
|---|---|
| Owner and idle | `Agent.status` of the configured Session is `idle`; an unloaded agent or a running one ends the pass as `agent-unknown` or `agent-busy` |
| Material | The listing's change token and event count against the watermark; no material ends it as `no-new-events`, material below `minNewEvents` as `below-min-new-events` |
| Scan | The child's exit code, deadline, and the validated stdout summary |
| Change | A pattern id absent from the stored digest, or a failure fraction that rose across the alert line |
| Report | One injected notice, only when the change classification is non-empty |

The notice is one `Agent.inject` context message with form `notice`, the same non-waking channel the [Schedule](schedule.md) plugin uses for its change notices. It joins the owner's next step and opens no turn.

## Durable records

The `idle_maintenance` domain uses `single` layout: the whole domain is one small document each pass rewrites.

| Table | Key | Record |
|---|---|---|
| `watermark` | `current` | `{ sessions: Record<SessionId, { eventCount: number \| null, revision: string }>, scannedAt }` |
| `digest` | `current` | `{ passId, finishedAt, truncated, rows: GatedPatternRow[] }` |
| `passes` | pass id | One `PassRecord`, bounded to the last 20 |

The watermark keeps the backend's change token for every Session and its exact event count where the backend reports one, so a change is always detected and only a countable change is measured against the material floor. The digest is a projection of the miner's table — identity, display text, counts, failure fraction — never a second copy of it.

## Child protocol

The child prints one JSON object: the mining run's counters, the refused Session count, and the promotion-gated rows with a `truncated` flag. The packaged child mounts the JSONL session backend, the JSON storage backend, and the repetition miner, then mines only the events past the miner's own watermarks. A deployment on other backends supplies its own child through `scanArgv`; its stdout must satisfy the same schema.

## Related documentation

- [Repetition miner](repetition-miner.md) — the read-only miner whose pattern table this pass reports.
- [Persistence](persistence.md) — the `SessionPersistence` seam whose listing makes the change check free.
- [Storage](storage.md) — the storage hub and the domain data form behind the durable records.
- [Subprocess](subprocess.md) — the spawn seam the scan child runs through.
- [Schedule](schedule.md) — the non-waking notice channel this pass reuses.
- [Core](core.md) — the `Agent` lifecycle whose `status` is the idle predicate.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxidlemaintenance--idlemaintenanceservice"></a>

### `ctx.idleMaintenance` — `IdleMaintenanceService`

The idle maintenance pass.

One `runPass` call is one pass: it serializes on the service, so two callers cannot scan the same corpus twice. A pass reaches the child only when the owner is idle and the corpus holds new material past the watermark — at least `minNewEvents` where the backend reports exact event counts — and it advances the watermark only after the child produced a summary that satisfies the protocol. A failed pass therefore retries on the next interval with the same watermark. The pass never creates or modifies an artifact: its only durable writes are its own `idle_maintenance` records and the notice it injects into the owner's next step.

```ts cordis-catalog
/**
 * Run one pass now.
 *
 * Serialized on the service: a second call starts after the first settles, so
 * two callers cannot scan the same corpus twice. The idle predicate, the
 * material floor, and the wall clock apply exactly as they do for an
 * automatic pass; this method is the manual trigger, so it runs whether or
 * not the interval is enabled.
 *
 * @returns the pass record as stored in the bounded history.
 * @throws when the deployment did not configure the values a pass needs.
 */
async runPass(): Promise<PassRecord>

/**
 * Read the stored pass history, newest start first.
 * @param limit - how many records to return.
 * @returns up to `limit` pass records.
 * @throws {TypeError} when `limit` is not a positive safe integer.
 */
async history(limit: number): Promise<PassRecord[]>
```

Source: [`packages/experimental/idle-maintenance/src/index.ts`](../../packages/experimental/idle-maintenance/src/index.ts)
<!-- END GENERATED cordis-surface -->
