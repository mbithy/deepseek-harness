---
description: "Materialise a candidate harness composition, run it against a task suite in isolated child processes, and decide every task in the world."
kind: "package-reference"
---

# @deepseek-ai/dsh-harness-trial

English | [中文](README.zh.md)

## Summary

Turns one candidate composition change into a `--patch` overlay, runs it against a task suite in isolated `dsh` child processes, decides every task by running the task's verifier in the task workspace, and stores the verified score with its token cost. The service provides `ctx.harnessTrial` and stores results in the `harness_trial` domain; the `harness_trial` model tool ships from the `./tools` subpath.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the service where storage, a filesystem, the suite loader, and the subprocess seam are already available, then mount the tool plugin beside it.

```yaml
- name: '@deepseek-ai/dsh-harness-suite'
- name: '@deepseek-ai/dsh-harness-trial'
- name: '@deepseek-ai/dsh-harness-trial/tools'
```

`ctx.harnessTrial.run(request)` materialises the revision the request already carries, runs the requested split side, and resolves with a `TrialResult`. The tool does the whole path for a model: it loads the suite, splits it, materialises the candidate against the live composition, and runs the evolve side only.

A candidate is a `CandidateOverlay`: a summary and an ordered list of row operations.

```ts
import type { CandidateOverlay } from '@deepseek-ai/dsh-harness-trial'

const overlay: CandidateOverlay = {
  summary: 'loosen the repeat reminder',
  ops: [{ kind: 'config', rowId: 'repeat-tool-reminder', config: { thresholds: [2, 4] } }],
}
```

A `config` operation carries the complete row config, because a patch replaces `config` wholesale. `materializeRevision` merges the operation over the resolved base, emits the patch-list YAML, and hashes that YAML into the `RevisionId`.

| Field | Type | Default | Meaning |
|---|---|---|---|
| `dshBin` | `string \| undefined` | resolved from this installation | Launcher program; installed and source launches differ |
| `dshArgs` | `string[]` | `[]` | Leading launcher arguments; a source launch supplies the CLI entry here |
| `profile` | `string` | `'headless'` | Profile each child boots |
| `concurrency` | `number` | `1` | Tasks run at once; `1` keeps cost accounting comparable |
| `taskTimeoutMs` | `number` | `900000` | Child deadline used when a task declares none |
| `graceMs` | `number` | `5000` | Termination grace for the subprocess provider |
| `maxEvidenceChars` | `number` | `4000` | Character cap on one task's evidence |
| `maxChildOutputBytes` | `number` | `1000000` | In-memory cap on each collected child stream |
| `rolloutsPerTask` | `number` | `5` | Independent attempts per task |
| `sandboxMode` | `'read-only' \| 'workspace-write' \| 'danger-full-access'` | `'workspace-write'` | Verifier confinement level, capped at the host's mode |
| `trialsRoot` | `string \| undefined` | host temporary directory | Root under which each trial directory is created |

The tool has its own config: `heldOutRatio` (default `0.5`) and `salt` (default `'harness-trial'`), because a split fraction and a salt are per-deployment choices.

Failures are coded, and the tool returns them as a refusal value rather than a thrown error:

| Condition | Code |
|---|---|
| A candidate touches a frozen row | `HARNESS_CANDIDATE_FROZEN` |
| A candidate names a row the composition does not have | `HARNESS_CANDIDATE_UNKNOWN_ROW` |
| The resolved base still holds an unevaluated `!!js` expression | `HARNESS_CANDIDATE_UNRESOLVED` |
| A frozen row the composition must carry does not resolve | `HARNESS_FROZEN_ROW_UNRESOLVED` |
| A successful child reported no token accounting | `HARNESS_USAGE_MISSING` |
| The caller cancelled the trial | `HARNESS_TRIAL_ABORTED` |
| The configured bounds or launcher are unusable | `HARNESS_TRIAL_CONFIG` |

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The resolved base comes from the live Loader in this process, through `resolvedEntries()`; `dsh --dump-config` cannot substitute because it prints `!!js` expressions unevaluated and applies no schema defaults. One trial directory holds `revision.yml`, `transport.yml`, and one workspace per task and rollout; the revision overlay is written first and the transport overlay second, so `--patch revision.yml --patch transport.yml` lets the transport overlay win for the rows that decide where the child writes sessions and storage.

Both overlays precede the child's own `--json` flag. The `dsh` launcher stops parsing at the first token it does not own, so an app flag placed before the overlays would hand them to the app, which rejects them.

Each rollout spawns a child through `ctx.subprocess.spawn` with collected, byte-capped stdio and `cwd` set to the rollout workspace; the task instruction is one argv element. After settlement the task's verifier runs in the same workspace through the same seam, so `verify.argv` is never shell-interpreted. A confined verifier mode is capped at the host's current mode and requires a mounted sandbox provider; without one the task fails closed with `SANDBOX_UNAVAILABLE` in its evidence.

| Source | Responsibility |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.harnessTrial`, trial directories, workspaces, rollouts, domain records |
| [`src/overlay.ts`](src/overlay.ts) | Complete-row config merge, frozen guard, patch-list YAML, `RevisionId` |
| [`src/transport.ts`](src/transport.ts) | Scratch-root transport overlay and the child argument vector |
| [`src/child.ts`](src/child.ts) | Collected child execution and verifier exit-code verdicts |
| [`src/ndjson.ts`](src/ndjson.ts) | Token accounting from `status`/`step_end` records |
| [`src/spec.ts`](src/spec.ts) | `harness_trial` domain, version 1, `per-record` |
| [`src/events.ts`](src/events.ts) | The three log-only `harness-trial/*` session events |
| [`src/tools.ts`](src/tools.ts) | The `harness_trial` model tool |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Harness improvement subsystem](../../../docs/subsystems/harness-improvement.md) — candidate overlays, the frozen set, transport ordering, and the generated Cordis API.
- [Harness suite](../../experimental/harness-suite/README.md) — the on-disk task format and the deterministic split this service consumes.
- [Testing policy](../../../docs/testing.md) — why a verifier, not a model report, decides a task.

-----

<a id="model-experience"></a>
## Model Experience

### The `harness_trial` tool

#### What the model sees

One tool definition: its name, description, three parameters (`suitePath`, `overlayOps`, `profile`), and an output schema carrying either the measured score with per-task results or a coded refusal. Everything else — the resolved composition, the overlay YAML, the child processes, the verifier output — never enters the calling model's request. A child's own session is a separate log, and the task instruction reaches only that child's model.

#### Token effect

The tool definition is fixed text, a few hundred tokens, added once per request while the tool is mounted. A trial itself spends the child's tokens; those are summed into `TrialUsage` and reported to the caller but are not part of the caller's context.

#### KV Cache effect

None on the calling session's prefix beyond the fixed tool definition, which is stable across requests and therefore sits inside the cached prefix. Trial results are appended as log-only session events and do not alter the message surface.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No container or VM isolation.** A trial relies on process separation and file-effect confinement only: one child `dsh` per rollout plus the transport overlay that redirects the session and storage roots into the trial directory. A child that escapes its confinement shares the host kernel and filesystem with the harness.
- **A trial score is a sample of model behaviour.** The score is a mean pass rate over rollouts, never a deterministic function of the composition; a single rollout is one sample and cannot distinguish a better composition from a luckier one.
- **The split is over the current task set.** Adding or removing a task can move a held-out boundary even with the same salt, so a split is not a durable assignment.
- **The frozen-row set is a fixed security invariant.** It is not configurable, it cannot be extended or narrowed by a deployment, and a candidate operation naming any frozen row is refused before a file is written.
- **`tool/ptc-dispatch` output is not attributable per tool.** A PTC dispatch reports one run's output; token accounting is a per-child total, so a trial reports the whole run's cost rather than a per-tool breakdown.
- **Verifier confinement depends on a mounted sandbox provider.** With no provider a confined mode fails the task closed; the default deployment mode is `danger-full-access` only when the host policy permits it.
- **Trials run sequentially by default.** Raising `concurrency` trades comparable cost accounting for wall-clock time and multiplies peak host load.
- **No improvement record yet.** Storing trials, revisions, and prediction/observation attribution against problems belongs to the later improvement-memory package.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The frozen list, the transport-before-revision ordering, and the exit-code verdict are the three load-bearing invariants; each has a test that fails if the mechanism is weakened. `resolvedEntries()` is the only resolved-base source: it reads `fiber.effectiveConfig` (the post-schema config) and drops computed, non-JSON entries a patch could not express. Session events are declared here because this package owns the `harness-trial/*` discriminators; a consumer appending them takes a type-only import. The service owns its domain handle and trial cache on the instance, so disposing the fiber releases both.

</details>
