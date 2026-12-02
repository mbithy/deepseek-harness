# 设置调优器

[English](settings-tuner.md) | 中文

实验性的 [`@deepseek-ai/dsh-settings-tuner`](../../packages/experimental/settings-tuner/README.zh.md) 服务提供 `ctx.settingsTuner`。它为一个组合行的单个 Config 字段测量一档有序候选值，并给出帕累托胜者。每个候选都是[harness 试验](harness-improvement.zh.md)在[任务套件](harness-suite.zh.md) evolve 分片上的一次运行，同时也经过[上下文报告](context-report.zh.md)折叠，因此一个值同时按结果与上下文判定。该服务不应用任何改动。

## 每个候选只改一个字段

一个候选是一次 `config` 行操作，携带行完整的已解析配置，只替换一个点分叶子。补丁会整体替换行的 `config`，因此部分配置会丢掉更早层设置的每一个值，候选也就会测量另一个组合。`armOverlay` 在 `ctx.harnessTrial.resolvedEntries()` 从活动 Loader 返回的配置之上完成这次写入，试验自己的 `mergeConfig` 又会在同一基底上再合并一次。

当前值始终是第一个候选，因为可接纳性要对照当前值自己测量出的得分。与当前值相等的候选值不会被测量两次。

## 可接纳性与选择

当候选的试验得分不低于当前值的得分、且每请求上下文字节不高于当前值时，该候选可接纳。以降低得分换取更低上下文的候选被拒绝，两者都变差的候选也被拒绝。在可接纳的候选中，胜者是每请求上下文字节最低、其次是 token 用量最低、最后是运行顺序最靠前的那一个；当前值占据第零位，因此测量结果与当前值完全相同的候选永远不会胜出。

## 预算

候选按候选档顺序运行，一旦总花费超过请求的 `maxTokens` 就不再启动新的候选。越过边界的那个候选仍会被测量并报告。测得候选数少于计划数的运行返回 `status: 'budget-limited'`，没有胜者也没有提案，因此部分比较永远不会被报告为一次完成的比较。试验服务应用的 `rolloutsPerTask` 是它自己的配置值：调优器省略该字段，而不是复制这个可调项。

## 上下文测量

每个候选的试验为每个任务报告一个子 Session id。一次运行通过 `ctx.contextReport.corpus({ includeSubagents: true })` 折叠一次已持久化语料，并把所报告 Session 的平均上下文字节对其请求数聚合。语料中不存在的已报告 Session 会让运行以 `SETTINGS_TUNER_SESSION_MISSING` 失败，而不是贡献一个零，因为静默的零会让该候选看起来最便宜。

## 通知

与当前值不同的胜者恰好产生一条通知，经由 `Agent.inject` 发出，也就是 idle-maintenance 过程为自己的报告使用的同一条非唤醒上下文通道。消息带有 `notice` 形式与 `settings-tuner` 来源种类，因此持久化的 `user/message` 记录会指明这个产生者。未变化的胜者完全不产生消息，投递失败会被记录并报告为 `notice: 'failed'`，且不会撤销测量。

## 结果与拒绝

一次运行按运行顺序返回已测量的候选、花费与额度、帕累托胜者，以及当胜者不同时的一份提案，其 `overlayYaml` 就是人会应用的补丁。`tune` 抛出带稳定代码的 `HarnessError`：`SETTINGS_TUNER_INVALID_ARGUMENT`、`SETTINGS_TUNER_UNKNOWN_ROW`、`SETTINGS_TUNER_UNKNOWN_FIELD` 与 `SETTINGS_TUNER_SESSION_MISSING`。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsettingstuner--settingstunerservice"></a>

### `ctx.settingsTuner` — `SettingsTunerService`

Measures a Config ladder and proposes the Pareto winner.

The service holds no state between runs: one `tune` call loads the suite, resolves the current value, runs one trial and one context fold per arm, and returns the report. Nothing is written to a profile, a composition, or a stored Session by this package; the only durable effect is the trial events `harness-trial` appends to the calling Session.

```ts cordis-catalog
/**
 * Measure one Config ladder and propose its Pareto winner.
 *
 * The current value is always the first arm, so a value the ladder repeats is
 * not measured twice and an arm that measures exactly like the current value
 * cannot win. Arms run in ladder order; an arm that pushes the total spend past
 * `budget.maxTokens` is reported and no further arm starts, which makes the run
 * `budget-limited` and proposal-free rather than silently partial.
 *
 * @param request - row, field, ladder, suite, profile, budget, and owning agent.
 * @returns the measured arms, and the proposal and notice the winner produced.
 * @throws {@link HarnessError} `SETTINGS_TUNER_INVALID_ARGUMENT` for an empty
 *   ladder, an unusable budget, or an empty config path; `SETTINGS_TUNER_UNKNOWN_ROW`
 *   when the row is not in the resolved composition; `SETTINGS_TUNER_UNKNOWN_FIELD`
 *   when the row's resolved config has no leaf at the path;
 *   `SETTINGS_TUNER_SESSION_MISSING` when an arm's child Session cannot be measured.
 */
async tune(request: TuneRequest): Promise<TuneReport>
```

Source: [`packages/experimental/settings-tuner/src/service.ts`](../../packages/experimental/settings-tuner/src/service.ts)
<!-- END GENERATED cordis-surface -->
