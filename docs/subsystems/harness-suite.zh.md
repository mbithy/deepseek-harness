# Harness 套件

[English](harness-suite.md) | 中文

实验性的 [`@deepseek-ai/dsh-harness-suite`](../../packages/experimental/harness-suite/README.zh.md) 服务提供 `ctx.harnessSuite`。它从目录读取一个任务套件，并对套件当前的任务集计算确定性的 evolve/留出切分。加载套件不追加会话事件、不声明存储域，也不发起模型调用；只有当消费方把任务指令交给子代理时，套件才会到达模型。[包 README](../../packages/experimental/harness-suite/README.zh.md) 负责可调用 API 与错误分类。

## 磁盘格式

套件根目录包含 `suite.yaml` 与 `tasks/` 下每个任务一个目录。`suite.yaml` 声明 `version: 1`、套件 id、可选描述与 `defaultTimeoutMs`。每个任务目录包含 `task.md`（指令）、`task.yaml`（标题、校验器 argv、可选超时覆盖、可选环境变量），以及可选的 `fixture/` 与 `verify/`。加载是严格的：缺少文件、无法解析的 YAML、未知版本、未知字段、不匹配 `^[a-z0-9][a-z0-9-]*$` 的任务 id、空的 `verify.argv`，或 `verify.argv[0]` 中的 shell 元字符，都会以 `HARNESS_SUITE_INVALID` 失败；少于两个任务的套件以 `HARNESS_SUITE_UNSPLITTABLE` 失败。

`verify.argv` 是加载器从不经过 shell 解释的参数向量，因此包含 shell 语法的单个条目会作为字面参数传给子进程，永远无法按作者意图运行管道。空白字符是允许的，因为 `C:\Program Files\nodejs\node.exe` 这类解释器绝对路径包含它。

## 切分

切分按 `sha256(salt + "\u0000" + id)` 的字节对任务 id 排序，并以 id 作为并列时的次序，然后留出 `max(1, min(n - 1, round(n * heldOutRatio)))` 个 id，其余留在 evolve 一侧。固定长度的摘要后接 id 字节构成单个排序键，因此排序只是一次字节比较，不涉及随机数、区域设置或目录顺序。切分是当前任务集的函数，因此新增任务可能移动留出边界。`select` 只解析某一侧的 id，因此留出 id 永远不会被当作 evolve 任务选取。

## 类型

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

`TaskId` 与 `SuiteId` 是来自 `@deepseek-ai/dsh-brand` 的[品牌 id](core.zh.md#branded-ids)。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
