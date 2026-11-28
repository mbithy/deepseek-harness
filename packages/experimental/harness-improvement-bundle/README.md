---
description: "Opt-in measured harness trials: run a candidate composition against a task suite and record the verified score with its token cost."
kind: "package-bundle"
---

# @deepseek-ai/dsh-harness-improvement-bundle

English | [中文](README.zh.md)

## Summary

An optional, default-off bundle that mounts the harness suite loader, the harness trial service, and the `harness_trial` model tool as one group. Enabling it lets a model measure a candidate harness composition against a task suite in isolated child processes and read the verified score with its token cost.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Enable **Harness improvement** in the Plugin Manager, or add the bundle to a profile's own bundle list. The bundle inserts one `cordis:group` row, `optional-harness-improvement`, containing three rows:

```yaml
- id: harness-suite
  name: '@deepseek-ai/dsh-harness-suite'
- id: harness-trial
  name: '@deepseek-ai/dsh-harness-trial'
- id: harness-trial-tools
  name: '@deepseek-ai/dsh-harness-trial/tools'
```

Every row is addressed by id, so a later package of the same capability extends this bundle instead of shipping a second one that would collide on the row ids. The group mounts no Host, server, or client package: it contributes a service and a model tool.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The bundle package carries no runtime code; `cordis.patch.yml` is its whole composition and every bare plugin name in it is a dependency of this package. The suite loader computes the deterministic evolve/held-out split, the trial service materialises a candidate overlay and runs the split side in child `dsh` processes, and the tool plugin exposes the measurement to a model. The service and the tool are separate mounts because a service package default-exports its class while a function plugin needs named exports; mounting one specifier twice would mount the service twice.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Harness trial](../../experimental/harness-trial/README.md) — the service, its configuration, and the tool's contract.
- [Harness suite](../../experimental/harness-suite/README.md) — the on-disk task format and the deterministic split.
- [Harness improvement subsystem](../../../docs/subsystems/harness-improvement.md) — candidate overlays, frozen rows, and transport ordering.

-----

<a id="model-experience"></a>
## Model Experience

### The `harness_trial` tool

#### What the model sees

One tool definition contributed by the harness trial package: `harness_trial` with its name, description, parameters, and output schema. The bundle adds no prompt section, command, or client surface of its own.

#### Token effect

One fixed tool definition, a few hundred tokens, present only while the bundle is enabled. A measurement spends the child processes' tokens, not the calling session's context.

#### KV Cache effect

None beyond the fixed tool definition, which is stable across requests while the bundle stays enabled, so it sits inside the cached prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No container or VM isolation.** A measurement relies on process separation and file-effect confinement only: one child `dsh` per rollout plus the transport overlay that redirects the session and storage roots into the trial directory.
- **A trial score is a sample of model behaviour.** The score is a mean pass rate over rollouts, never a deterministic function of the composition.
- **The split is over the current task set.** Adding or removing a task can move a held-out boundary even with the same salt.
- **The frozen-row set is a fixed security invariant.** It is not configurable, and a candidate operation naming any frozen row is refused before a file is written.
- **`tool/ptc-dispatch` output is not attributable per tool.** Token accounting is a per-child total, so a measurement reports the whole run's cost rather than a per-tool breakdown.
- **Default off and experimental.** The bundle ships disabled and under evaluation with no product-support commitment; it may change or be withdrawn.
- **No improvement record yet.** Problem/attempt memory, ranking, and campaign rounds belong to later packages; this bundle currently ships measurement only.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The group row exists so the capability has exactly one bundle: two bundles inserting the same row ids collide at load. Keep every mounted bare plugin name in this package's `dependencies`, because per-layer resolution anchors on the bundle directory.

</details>
