# Harness suites

English | [中文](harness-suite.zh.md)

The experimental [`@deepseek-ai/dsh-harness-suite`](../../packages/experimental/harness-suite/README.md) service provides `ctx.harnessSuite`. It reads one task suite from a directory and computes a deterministic evolve/held-out split of the suite's current task set. Loading a suite appends no session events, declares no storage domain, and makes no model calls; a suite reaches a model only when a consumer hands a task instruction to a child agent. The [package README](../../packages/experimental/harness-suite/README.md) owns the callable API and the error taxonomy.

## On-disk format

A suite root holds `suite.yaml` and one directory per task under `tasks/`. `suite.yaml` declares `version: 1`, the suite id, an optional description, and `defaultTimeoutMs`. Each task directory holds `task.md` (the instruction), `task.yaml` (title, verifier argv, optional timeout override, optional environment variables), and optionally `fixture/` and `verify/`. Loading is strict: a missing file, unparsable YAML, an unknown version, an unknown field, a task id outside `^[a-z0-9][a-z0-9-]*$`, an empty `verify.argv`, or a shell metacharacter in `verify.argv[0]` fails with `HARNESS_SUITE_INVALID`, and a suite with fewer than two tasks fails with `HARNESS_SUITE_UNSPLITTABLE`.

`verify.argv` is an argument vector the loader never shell-interprets, so one entry containing shell syntax would be passed to the child as a literal argument and could never run the pipeline its author intended. Whitespace is admitted because an absolute interpreter path such as `C:\Program Files\nodejs\node.exe` contains it.

## Split

The split sorts task ids by the bytes of `sha256(salt + "\u0000" + id)` with the id as tie-break, then holds out `max(1, min(n - 1, round(n * heldOutRatio)))` ids and leaves the rest in the evolve side. A fixed-length digest followed by the id bytes is one ordering key, so the sort is a single byte comparison with no RNG, locale, or directory order. The partition is a function of the current task set, so adding a task can move a held-out boundary. `select` resolves ids from one side only, so a held-out id can never be selected as an evolve task.

## Types

```ts type-equiv
/**
 * One task the harness is measured on: the instruction handed to a child agent,
 * its world verifier, and an optional fixture directory.
 */
interface HarnessTask {
  /** Directory name under `tasks/`, matching `^[a-z0-9][a-z0-9-]*$`. */
  readonly id: TaskId
  /** Human label shown in reports. */
  readonly title: string
  /** `task.md` content handed to the child agent. */
  readonly instruction: string
  /** Verifier spawned in the workspace after the task turn; it is never shell-interpreted. */
  readonly verify: { readonly argv: readonly string[] }
  /** Task timeout, defaulted from the suite's `defaultTimeoutMs`. */
  readonly timeoutMs: number
  /** Environment variables added to the task's child processes. */
  readonly env: Readonly<Record<string, string>>
  /** Absolute directory of the optional `fixture/`, copied into the workspace before the run. */
  readonly fixtureDir: string | undefined
}
```

```ts type-equiv
/** One named task set loaded from disk, with its tasks in id order. */
interface HarnessSuite {
  /** `suite.yaml` id; the key a split resolves against. */
  readonly id: SuiteId
  /** Canonical absolute suite root holding `suite.yaml` and `tasks/`. */
  readonly root: string
  /** Optional human description from `suite.yaml`. */
  readonly description: string | undefined
  /** Every task, sorted by id in UTF-8 code-unit order. */
  readonly tasks: readonly HarnessTask[]
}
```

```ts type-equiv
/** Deterministic evolve/held-out partition of one suite. */
interface SuiteSplit {
  /** Suite the partition was computed for. */
  readonly suiteId: SuiteId
  /** Task ids the improvement loop may measure and learn from. */
  readonly evolve: readonly TaskId[]
  /** Task ids reserved for the final score; never recorded against an attempt. */
  readonly heldOut: readonly TaskId[]
}
```

```ts type-equiv
/** Input to `splitSuite`. */
interface SplitRequest {
  /** Suite whose current task set is partitioned. */
  readonly suite: HarnessSuite
  /** Fraction of tasks held out, strictly between 0 and 1; 0.5 mirrors the paper's split. */
  readonly heldOutRatio: number
  /** Stable salt so two campaigns on one suite can use different splits. */
  readonly salt: string
}
```

`TaskId` and `SuiteId` are [branded ids](core.md#branded-ids) from `@deepseek-ai/dsh-brand`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxharnesssuite--harnesssuiteservice"></a>

### `ctx.harnessSuite` — `HarnessSuiteService`

Loads task suites from disk and resolves their deterministic evolve/held-out partitions. Suites are cached per canonical root and indexed by suite id, so a split resolves against the most recently loaded suite that declares its id.

```ts cordis-catalog
/**
 * Load and cache one suite rooted at `path`.
 * @param path - directory holding `suite.yaml` and `tasks/`; a relative path
 *   resolves against the filesystem provider's working directory.
 * @returns the validated suite; a repeated load of the same root returns the
 *   cached instance instead of reading the files again.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` or
 *   `HARNESS_SUITE_UNSPLITTABLE` for an unusable suite; the failed root is not
 *   cached, so a corrected suite loads next time.
 */
async load(path: string): Promise<HarnessSuite>

/**
 * Compute the deterministic split of a loaded suite.
 * @param suite - suite whose current task set is partitioned.
 * @param request - held-out fraction and campaign salt.
 * @returns the held-out and evolve task ids in `sha256` order.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` or
 *   `HARNESS_SUITE_UNSPLITTABLE` for an unusable request.
 */
split(suite: HarnessSuite, request: Omit<SplitRequest, 'suite'>): SuiteSplit

/**
 * Resolve task ids declared by one side of a split.
 * @param split - split produced by {@link split} for a loaded suite.
 * @param which - split side to select from.
 * @param ids - subset to resolve; omission selects every task on that side.
 * @returns the selected tasks in split order.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` when the suite is not
 *   loaded, a requested id is not declared by that side, or a split id does not
 *   resolve to a task, so a held-out id can never be selected as an evolve task.
 */
select(split: SuiteSplit, which: 'evolve' | 'heldOut', ids?: readonly TaskId[]): readonly HarnessTask[]
```

Source: [`packages/experimental/harness-suite/src/index.ts`](../../packages/experimental/harness-suite/src/index.ts)
<!-- END GENERATED cordis-surface -->
