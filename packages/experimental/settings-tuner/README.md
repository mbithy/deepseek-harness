---
description: "Measures a ladder of values for one Config field of one composition row and proposes the Pareto winner, judging every arm on trial score and context bytes per request together."
kind: "package-reference"
---

# @deepseek-ai/dsh-settings-tuner

English | [中文](README.zh.md)

## Summary

Measures a small ladder of values for one Config field of one composition row and proposes the best one. `ctx.settingsTuner` runs one harness trial and one context fold per value on the suite's evolve split, admits only arms whose trial score and context bytes per request are both no worse than the current value's, and returns the measured table with the winning overlay. The `settings_tuner` tool exposes the run to a model. It applies nothing.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the trial service, a suite loader, and the context report, then the tuner, then its tool. The service injects `harnessTrial`, `harnessSuite`, and `contextReport`; the tool plugin injects `tools`, `settingsTuner`, and `harnessTrial`. The package ships in no default composition and runs nothing on its own: a run exists only when a caller invokes `ctx.settingsTuner.tune`.

```yaml
- name: '@deepseek-ai/dsh-harness-suite'
- name: '@deepseek-ai/dsh-harness-trial'
- name: '@deepseek-ai/dsh-context-report'
- name: '@deepseek-ai/dsh-settings-tuner'
  config:
    heldOutRatio: 0.5
    salt: settings-tuner
- name: '@deepseek-ai/dsh-settings-tuner/tools'
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `heldOutRatio` | `0.5` | Fraction of the suite's tasks held out from every arm. A run measures the evolve side only. |
| `salt` | `'settings-tuner'` | Stable split salt, so two runs on one suite measure the same task set. |

`rolloutsPerTask` is not a field here: the tuner omits it and the trial service applies its own configured value. The budget is a call argument, not configuration, because it is what makes one run affordable.

### Service API

| Method | Contract |
|---|---|
| `tune(request)` | Measures the current value and every distinct ladder value, and returns the arms plus the proposal and notice the winner produced. |

`tune` takes the row id, a dotted config path such as `readMaxBytes`, the ordered candidate ladder, the suite path, the child profile, `{ maxTokens }`, and the calling `Agent`. The current value is always the first arm, so a ladder that repeats it never measures it twice.

### Cost

Every arm is a real harness trial, so a run spends real provider tokens on real child Sessions. This is the deliberate difference from the hand-run A/B recorded with the focus findings: that comparison held the model byte-identical by replay, so its unchanged score was not evidence about model performance, and its context saving was measured for free. This tuner runs real children, which is why it is off by default and requires an explicit `maxTokens`. A three-value ladder with the default five rollouts per task is fifteen child runs per task of the suite, not a cheap probe.

### Refusals

`tune` throws a `HarnessError` with a stable code: `SETTINGS_TUNER_INVALID_ARGUMENT` for an empty config path, an empty ladder, or a budget that is not a positive integer; `SETTINGS_TUNER_UNKNOWN_ROW` when the row is not in the resolved composition; `SETTINGS_TUNER_UNKNOWN_FIELD` when the resolved row config has no value at the path; and `SETTINGS_TUNER_SESSION_MISSING` when an arm's child Session cannot be measured. The `settings_tuner` tool reports each of these as `ok: false` with the code and message rather than failing the tool call.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

| File | Responsibility |
|---|---|
| `src/index.ts` | Public exports and the `settings-tuner` message source declaration |
| `src/service.ts` | The service: resolved base, split, arm loop, budget, Pareto selection, notice |
| `src/tune.ts` | The one-field arm overlay, admissibility, and the winner rule |
| `src/config-path.ts` | Dotted config reads and writes, and content comparison of JSON values |
| `src/notice.ts` | The notice text, its bounded summary, and the proposal reason |
| `src/tools.ts` | The `settings_tuner` function plugin and its output schema |
| `src/types.ts` | Request, arm, proposal, and report types |

### One field per arm

An arm is one `config` row operation produced by `armOverlay`. A patch replaces a row's `config` wholesale, so the operation carries the row's complete resolved config with exactly one leaf replaced; the trial service merges it over the same resolved base, and a sibling key that the overlay dropped would silently change a second setting. A ladder value that changes behavior by accident is worse than no measurement, so the arm construction is the first thing the tests pin.

### The Pareto rule

The current value is measured as arm zero, because "not below the current value's score" needs a measurement of the current value. An arm is admissible when `score >= baseline.score` and `contextBytesPerRequest <= baseline.contextBytesPerRequest`; a value that lowers context by lowering the score is rejected, and so is a value that raises both. Among admissible arms the winner is the lowest context bytes per request, then the lowest token usage, then the earliest position in the run order. The current value occupies position zero, so an arm that measures exactly like the current value never wins and never produces a notice.

### The budget

Arms run in ladder order and stop launching once the total spend exceeds `maxTokens`; the arm that crosses the bound is measured and reported. A run that measured fewer arms than it planned returns `status: 'budget-limited'`, no winner, and no proposal, so a partial comparison is never presented as a completed one. A run whose total spend exceeds the bound only on its last planned arm is complete, and the report states both the spend and the bound.

### The context measurement

Each arm's trial reports one child Session id per task. The run folds the persisted corpus once through `ctx.contextReport.corpus({ includeSubagents: true })` and aggregates the reported Sessions' `contextBytes` over their `requests`. A reported Session that the corpus does not hold fails the run with `SETTINGS_TUNER_SESSION_MISSING` rather than contributing a zero, because a silent zero would make that arm look like the cheapest one.

### The notice

A differing winner produces exactly one notice through `Agent.inject`, the non-waking context channel `idle-maintenance` uses. The message carries a `notice` form and the `settings-tuner` source kind, so the durable `user/message` record names this producer. An unchanged winner produces no message at all. A delivery failure is logged and reported as `notice: 'failed'`; it does not undo the measurement.

-----

<a id="model-experience"></a>
## Model Experience

### `settings_tuner` tool schema

#### What the model sees

While the composition mounts `@deepseek-ai/dsh-settings-tuner/tools`, the model receives one tool named `settings_tuner` with required `rowId`, `configPath`, `candidates`, `suitePath`, and `maxTokens`, plus an optional `profile`. The description states that every arm spends real tokens, that only values whose score and context are both no worse than the current value's are admissible, and that nothing is applied. The generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-settings-tuner) records the exact description and parameter schema.

#### Token effect

One fixed tool definition is advertised on every request while the plugin is mounted. The package registers no system-prompt section.

#### KV Cache effect

Append-only for a fixed composition: the definition is part of the stable request prefix, so mounting or unmounting this plugin adds or removes one tool definition and invalidates reuse from that point.

### `settings_tuner` tool result

#### What the model sees

One JSON object: `ok`, and either the run or a coded refusal. A run carries `status`, `rowId`, `configPath`, `current`, the measured `arms`, `maxTokens`, `spentTokens`, and `notice`; when every planned arm ran it also carries `winner` and, when the winner differs, `proposal` with `value`, `overlayYaml`, and `reason`. Each arm carries `value`, `isCurrent`, `trialId`, `revisionId`, `overlayYaml`, `score`, `totalTokens`, `contextBytesPerRequest`, `contextRequests`, and `admissible`. A refusal is `ok: false` with `code` and `message`.

#### Token effect

The result grows with the ladder: one arm row per measured value, plus the overlay YAML of each arm. The rendered text is the JSON document itself, and the arm count is bounded by the caller's ladder rather than by a package constant.

#### KV Cache effect

The result is appended after the request it answers. It never modifies an earlier request prefix, so provider cache reuse of prior tokens is unaffected.

### The `settings-tuner` notice

#### What the model sees

At its next step the calling agent receives one user-role message carrying the tuner's framing, the row, the field, both values, the measured trial-score and context deltas, the arm count, the spend, and a statement that nothing has been applied. A run whose winner equals the current value delivers no message.

#### Token effect

Bounded at 1,200 characters and delivered once per run at most. It joins the next step rather than opening a turn.

#### KV Cache effect

An injected message appends to the conversation, so it invalidates reuse from the point it joins and nothing before it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **It proposes and never applies.** A run returns overlay YAML and a reason. Nothing writes a profile, a bundle, or a running composition; applying the overlay stays a human action through the profile or plugin configuration path, with the review any composition change already gets.
- **It tunes one field of one row per run.** The ladder varies one dotted path; it cannot explore two fields together, an `insert` or `disable` operation, or a row whose value is only meaningful in combination with another. A two-field interaction needs two runs and a human reading both reports.
- **A Pareto winner is only as good as the suite.** The score is the suite's verdict, so a task set that does not exercise the field's failure mode selects the value that happens to suit those tasks. This is the same limit the trial harness carries, and it is why the suite is a call argument a person chooses rather than a default.
- **Real tokens are spent per arm.** Adding a ladder value adds one full trial, which is `rolloutsPerTask` children per suite task. The budget bounds a run but does not make it cheap, and there is no dry-run mode that estimates the cost first.
- **A small suite makes the comparison noisy, and `rolloutsPerTask` is the only defence.** A mean pass rate over a handful of tasks moves by a whole task's worth on one rollout, so two arms whose scores differ can be separated by sampling noise alone. Raising the trial service's `rolloutsPerTask` is the only lever this package offers; it does not intersect confidence intervals or refuse a comparison it cannot resolve.
- **An arm's context covers the Sessions the trial reported, not every rollout.** The trial reports one child Session id per task, so a run with several rollouts per task measures the last rollout's Session. The arm's context figure is therefore a sample of its rollouts too.
- **A child Session the persisted corpus does not hold fails the run.** The context report reads the composition's persistence tree. `harness-trial` redirects its children into the trial's own scratch directory, so a deployment whose children are not visible to that persistence cannot complete a run until the trial service exposes a child-session read.
- **The winner is a comparison, not a measurement of quality.** Both arms can be equally bad, and a value can win on context because it truncates more aggressively than the suite happens to tolerate. The report states the deltas; it does not claim the winner is good.

### Dev Note

The service holds no state between runs: one `tune` call resolves the base, loads the split, runs the arms, and returns. The only durable effects are the trial events `harness-trial` appends to the calling Session and the one notice, both owned by their packages rather than by this one.
