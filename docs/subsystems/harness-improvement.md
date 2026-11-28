# Harness improvement

English | [中文](harness-improvement.zh.md)

The experimental [`@deepseek-ai/dsh-harness-trial`](../../packages/experimental/harness-trial/README.md) service provides `ctx.harnessTrial`. It materialises a candidate composition as one `--patch` overlay, runs that overlay against a task suite in isolated `dsh` child processes, decides every task by running the task's verifier in the task workspace, and stores the result. The [harness-suite](harness-suite.md) service owns the on-disk task format and the deterministic evolve/held-out split this service consumes.

## Candidate overlays and revisions

A candidate is a `CandidateOverlay`: an ordered list of row operations and a summary. A `config` operation carries the complete row config, never a delta, because a patch replaces `config` wholesale; `mergeConfig` performs the required one-level merge and a `null` value deletes the key. `materializeRevision` validates every operation against the resolved base composition and then emits the patch-list YAML whose `sha256` is the `RevisionId`. Equal overlays therefore produce equal ids and deduplicate naturally.

The resolved base comes from the live Loader in this process, read through `resolvedEntries()`. `dsh --dump-config` cannot substitute: it prints `!!js` expressions unevaluated and applies no schema defaults, so a base taken from it would inject literal expression text into every candidate that completes a config. The service refuses such a base with `HARNESS_CANDIDATE_UNRESOLVED`.

## Frozen rows

The frozen-row set is a fixed security invariant, not a setting. No candidate may `config`, `disable`, `enable`, or `insert`-over one of those rows, and `materializeRevision` throws `HARNESS_CANDIDATE_FROZEN` before any file is written. The service also refuses to run when a composition does not resolve a frozen row it is required to carry, because a frozen list naming a row that no longer exists protects nothing.

## Transport ordering

The candidate overlay is applied first and a generated transport overlay second: the child argv passes `--patch revision.yml --patch transport.yml`. `--patch` is repeatable and the later overlay wins for the same row, so this order redirects `session-persistence-jsonl` and `storage-json` roots to the trial's scratch directory even when a candidate patches those rows. The two mechanisms are independent on purpose: the rows are also frozen.

## Execution and verification

Each rollout spawns one child `dsh` with an exact argument vector and collected, byte-capped stdio; the task instruction is never shell-interpreted. The task's verifier then runs in the same workspace through the same subprocess seam, so `verify.argv` is never shell-interpreted either. A task passes only when the verifier exits zero: the child's text is evidence in the failure digest and never an input to the verdict. A child that fails to start, exceeds its deadline, or reports no token accounting is a failed task, not a silent pass.

## Results and cost

One trial runs `rolloutsPerTask` independent children per task. A task's score is the mean pass rate over its rollouts, and a task is reported as passed only when every rollout's verifier passed; the trial score is the mean of the task scores, which equals `passed / tasks.length` at one rollout per task. Token accounting is summed from the `status`/`step_end` records of the headless JSON stream, and a successful child that reported none fails the trial with `HARNESS_USAGE_MISSING` rather than reporting a free run.

## Types

```ts type-equiv
/**
 * One operation a candidate applies to a composition row. `config` carries the
 * complete row config, never a delta: a patch replaces `config` wholesale, so a
 * delta would silently drop every key the candidate did not repeat.
 */
type OverlayRowOp =
  | { readonly kind: 'config'; readonly rowId: string; readonly config: Readonly<Record<string, JsonValue>> }
  | { readonly kind: 'disable'; readonly rowId: string }
  | { readonly kind: 'enable'; readonly rowId: string }
  | {
    readonly kind: 'insert'
    readonly entry: {
      readonly id: string
      readonly name: string
      readonly config?: Readonly<Record<string, JsonValue>> | undefined
    }
  }
```

```ts type-equiv
/**
 * One composition row as the live Loader resolved it in this process: the row
 * id, the plugin name, the post-schema config, and whether it is disabled.
 */
interface ResolvedEntry {
  /** Patch row id a candidate addresses. */
  readonly id: string
  /** Plugin package name the row mounts. */
  readonly name: string
  /** Resolved post-schema config; never an unevaluated `!!js` expression. */
  readonly config: Readonly<Record<string, JsonValue>>
  /** Whether the row is disabled in the resolved composition. */
  readonly disabled: boolean
}
```

```ts type-equiv
/** One revision measured against one suite split. */
interface TrialResult {
  /** Trial identity. */
  readonly id: TrialId
  /** Revision the trial executed. */
  readonly revisionId: RevisionId
  /** Suite the task set came from. */
  readonly suiteId: SuiteId
  /** Split side that ran. */
  readonly which: 'evolve' | 'heldOut'
  /** Task results in split order, so two runs compare field by field. */
  readonly tasks: readonly TrialTaskResult[]
  /** Mean per-task pass rate; equals `passed / tasks.length` at one rollout per task. */
  readonly score: number
  /** Provider usage summed over every task and rollout. */
  readonly totalUsage: TrialUsage
  /** Wall-clock duration of the trial. */
  readonly durationMs: number
  /** Unix epoch milliseconds when the trial started. */
  readonly startedAt: number
  /** Unix epoch milliseconds when the trial finished. */
  readonly completedAt: number
}
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxharnesstrial--harnesstrialservice"></a>

### `ctx.harnessTrial` — `HarnessTrialService`

Runs candidate compositions against a task suite. The service owns the `harness_trial` domain and the in-memory trial cache; every task executes in its own child process and is decided by its own verifier.

```ts cordis-catalog
/**
 * Read the composition the live Loader resolved in this process.
 *
 * `dsh --dump-config` is not a usable source: it prints `!!js` expressions
 * unevaluated and applies no schema defaults, so a base taken from it would
 * put literal expression text into every candidate that completes a config.
 * @returns every resolved row, in Loader order, with its post-schema config.
 * @throws {@link HarnessError} `HARNESS_CANDIDATE_UNRESOLVED` when no live
 *   Loader owns this process, because no other source is resolved.
 */
resolvedEntries(): Promise<readonly ResolvedEntry[]>

/**
 * Profile this deployment configured for child boots.
 * @returns the configured profile name.
 */
defaultProfile(): string

/**
 * Replay a stored trial by identity.
 * @param id - trial identity.
 * @returns the stored trial result, or undefined when no such trial exists.
 */
get(id: TrialId): TrialResult | undefined

/**
 * Run one materialised revision against one suite split and store the result.
 *
 * Tasks run in split order and sequentially unless `concurrency` raises the
 * bound. Each task runs `rolloutsPerTask` independent children; the task
 * passes only when every rollout's verifier exited zero, and its score is the
 * mean pass rate.
 * @param request - suite, split, revision, profile, rollouts, and owning Session.
 * @returns the stored trial result, with tasks in split order.
 * @throws {@link HarnessError} `HARNESS_USAGE_MISSING` when a successful child
 *   reported no token accounting, and `HARNESS_TRIAL_ABORTED` when the request
 *   signal fired.
 */
async run(request: TrialRequest): Promise<TrialResult>
```

Source: [`packages/experimental/harness-trial/src/service.ts`](../../packages/experimental/harness-trial/src/service.ts)
<!-- END GENERATED cordis-surface -->
