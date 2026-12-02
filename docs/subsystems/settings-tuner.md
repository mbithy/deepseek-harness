# Settings tuner

English | [中文](settings-tuner.zh.md)

The experimental [`@deepseek-ai/dsh-settings-tuner`](../../packages/experimental/settings-tuner/README.md) service provides `ctx.settingsTuner`. It measures an ordered ladder of values for one Config field of one composition row and proposes the Pareto winner. Every arm is a [harness trial](harness-improvement.md) on the evolve split of a [task suite](harness-suite.md), and every arm is also folded through the [context report](context-report.md), so a value is judged on its outcome and on its context together. The service applies nothing.

## One field per arm

An arm is one `config` row operation carrying the row's complete resolved config with exactly one dotted leaf replaced. A patch replaces a row's `config` wholesale, so a partial config would drop every value an earlier layer set and the arm would measure a different composition. `armOverlay` performs that write on top of the config `ctx.harnessTrial.resolvedEntries()` returned from the live Loader, and the trial's own `mergeConfig` merges it over the same base again.

The current value is always the first arm, because admissibility compares against the current value's own measured score. A ladder value equal to the current value is not measured twice.

## Admissibility and selection

An arm is admissible when its trial score is not below the current value's and its context bytes per request are not above it. A value that lowers context by lowering the score is refused, and so is one that raises both. Among admissible arms the winner is the lowest context bytes per request, then the lowest token usage, then the earliest position in the run order; the current value occupies position zero, so an arm that measures exactly like the current value never wins.

## The budget

Arms run in ladder order and stop launching once the total spend exceeds the request's `maxTokens`. The arm that crosses the bound is measured and reported. A run that measured fewer arms than it planned returns `status: 'budget-limited'` with no winner and no proposal, so a partial comparison is never reported as a completed one. The `rolloutsPerTask` the trial service applies is its own configured value: the tuner omits the field rather than duplicating the tunable.

## The context measurement

Each arm's trial reports one child Session id per task. The run folds the persisted corpus once through `ctx.contextReport.corpus({ includeSubagents: true })` and aggregates the reported Sessions' mean context bytes over their request counts. A reported Session the corpus does not hold fails the run with `SETTINGS_TUNER_SESSION_MISSING` instead of contributing a zero, because a silent zero would make that arm look like the cheapest one.

## The notice

A differing winner produces exactly one notice through `Agent.inject`, the non-waking context channel the idle-maintenance pass uses for its own report. The message carries a `notice` form and a `settings-tuner` source kind, so the durable `user/message` record names this producer. An unchanged winner produces no message at all, and a delivery failure is logged and reported as `notice: 'failed'` without undoing the measurement.

## Result and refusals

One run returns the measured arms in run order, the spend and the allowance, the Pareto winner, and, when the winner differs, a proposal whose `overlayYaml` is the patch a person would apply. `tune` throws a `HarnessError` with a stable code: `SETTINGS_TUNER_INVALID_ARGUMENT`, `SETTINGS_TUNER_UNKNOWN_ROW`, `SETTINGS_TUNER_UNKNOWN_FIELD`, and `SETTINGS_TUNER_SESSION_MISSING`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
