# Harness 改进

[English](harness-improvement.md) | 中文

实验性的 [`@deepseek-ai/dsh-harness-trial`](../../packages/experimental/harness-trial/README.zh.md) 服务提供 `ctx.harnessTrial`。它把候选组合物化为一个 `--patch` 覆盖层，在隔离的 `dsh` 子进程中针对任务套件运行该覆盖层，通过在任务工作区中运行任务校验器来判定每个任务，并存储结果。[harness-suite](harness-suite.zh.md) 服务负责本服务消费的磁盘任务格式与确定性 evolve/留出切分。

## 候选覆盖层与修订

候选是一个 `CandidateOverlay`：一串有序的行操作与一个摘要。`config` 操作携带完整的行配置，而不是增量，因为补丁会整体替换 `config`；`mergeConfig` 执行所需的一层合并，`null` 值删除该键。`materializeRevision` 先对照已解析的基础组合校验每个操作，再生成补丁列表 YAML，其 `sha256` 即 `RevisionId`。因此相同的覆盖层得到相同的 id 并自然去重。

已解析的基础来自本进程内活动的 Loader，通过 `resolvedEntries()` 读取。`dsh --dump-config` 无法替代：它会原样打印未求值的 `!!js` 表达式，且不应用 schema 默认值，因此以它为来源会把字面表达式文本注入每个补全配置的候选。服务以 `HARNESS_CANDIDATE_UNRESOLVED` 拒绝这样的基础。

## 冻结行

冻结行集合是固定的安全不变量，而不是配置项。任何候选都不得对其中某行执行 `config`、`disable`、`enable` 或 `insert` 覆盖，`materializeRevision` 会在写入任何文件之前抛出 `HARNESS_CANDIDATE_FROZEN`。当组合未能解析出它必须携带的冻结行时，服务同样拒绝运行，因为一份命名了已不存在行的冻结列表保护不了任何东西。

## 传输顺序

候选覆盖层先应用，生成的传输覆盖层后应用：子进程 argv 传入 `--patch revision.yml --patch transport.yml`。`--patch` 可重复，且同一行的后一个覆盖层胜出，因此即使候选改动了这些行，该顺序仍会把 `session-persistence-jsonl` 与 `storage-json` 的根重定向到 trial 的临时目录。这两个机制彼此独立是刻意的：这些行同时也在冻结集合中。

## 执行与验证

每个 rollout 生成一个 `dsh` 子进程，使用精确的参数向量与有界收集的 stdio；任务指令从不经过 shell 解释。随后任务校验器通过同一 subprocess seam 在同一工作区运行，因此 `verify.argv` 同样不经过 shell 解释。只有校验器以零退出时任务才算通过：子进程的文本只是失败摘要中的证据，绝不作为判定输入。无法启动、超期或未报告令牌计量的子进程意味着任务失败，而不是静默通过。

## 结果与成本

一次 trial 为每个任务运行 `rolloutsPerTask` 个独立子进程。任务得分是其 rollout 通过率的均值，只有每个 rollout 的校验器都通过时该任务才报告为通过；trial 得分是各任务得分的均值，在每个任务一个 rollout 时等于 `passed / tasks.length`。令牌计量由 headless JSON 流中 `status`/`step_end` 记录汇总，成功退出却未报告计量的子进程会让 trial 以 `HARNESS_USAGE_MISSING` 失败，而不是报告为免费运行。

## 类型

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

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
