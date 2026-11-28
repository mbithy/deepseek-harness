---
description: "Read-only focus profiles over persisted Sessions and the model-facing context_report tool."
kind: "package-reference"
---

# @deepseek-ai/dsh-context-report

English | [中文](README.zh.md)

## Summary

Measures how a Session spent its request context and aggregates that measurement over the persisted corpus. `ctx.contextReport` lists stored Sessions, folds each log into a focus profile, and renders a deterministic report that names the tools producing the result bytes; the `context_report` tool returns the corpus aggregate as JSON. The package is a read-only instrument: it appends no session event, declares no storage domain, and mutates no stored log.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the JSONL persistence backend that already holds the Sessions, then the report service, then the tool plugin. The service injects `sessionPersistence`; the tool plugin injects `tools` and `contextReport`. No configuration fields exist on either plugin.

```yaml
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: !!js dshHomePath('sessions')
- name: '@deepseek-ai/dsh-context-report'
- name: '@deepseek-ai/dsh-context-report/tools'
```

### Service API

| Method | Contract |
|---|---|
| `analyze(header, events)` | Pure fold over the supplied events; the caller owns the analyzed window. |
| `corpus(request)` | Lists stored Sessions, reads each selected log, and returns the aggregate plus per-Session and per-depth profiles. |
| `render(report)` | Deterministic Markdown with one measurement label beside every number. |

`corpus({ limit })` selects the most recently created Sessions after the subagent selector applies. `corpus({ includeSubagents })` defaults to excluding child Sessions; an included child contributes only its child-owned events.

### Error handling

A listed Session that the backend or storage format refuses to read is recorded in `refused` with its id and message, and the remaining Sessions still produce a report. An invalid `limit` rejects with `TypeError`. Failures of the persistence service itself propagate.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The fold is a pure function of the stored header and events. It applies each event's `surfaceOp` — `append` pushes, and a replace splices the cited surface nodes before inserting the new one — and snapshots the surface at every `assistant/message` or `assistant/attempt` before that event settles. The last snapshot is the final request surface used for component shares, superseded runtime-context detection, and the advertised tool surface.

| File | Responsibility |
|---|---|
| `src/index.ts` | Service, corpus selection, cold reads, per-depth aggregation |
| `src/fold.ts` | Surface fold, metric folds, corpus aggregation |
| `src/render.ts` | Deterministic Markdown rendering with measurement labels |
| `src/tools.ts` | The `context_report` function plugin and its output schema |
| `src/types.ts` | Public profile, request, and report types |
| `src/exactness.ts` | The label of every reported metric |

Tokenizer work is delegated: component token shares call the token-meter's fixed-density estimator, and compaction shadow prices are the recorded heuristic values. Byte totals count only `text` content blocks of recorded messages; a spilled tool result keeps its preview and notice, so its omitted bytes are not recoverable and are not counted.

The per-tool breakdown attributes `tool/call` counts and `tool/result` bytes, results, and errors to the recorded tool name, ordered by result bytes then name. Rendered tables keep the top 15 tools by result bytes; the aggregate array is complete.

-----

<a id="model-experience"></a>
## Model Experience

### `context_report` tool schema

#### What the model sees

While the composition mounts `@deepseek-ai/dsh-context-report/tools`, the model receives one tool named `context_report` with two parameters: `limit` (1–200, omitted means every matching Session) and `includeSubagents` (default false). The generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-context-report) records the exact description and parameter schema.

#### Token effect

One fixed tool definition is advertised on every request while the plugin is mounted. The package registers no system-prompt section and adds no other request tokens.

#### KV Cache effect

Append-only for a fixed composition: the definition is part of the stable request prefix, so mounting or unmounting this plugin adds or removes one tool definition and invalidates reuse from that point.

### `context_report` tool result

#### What the model sees

One JSON object with the corpus aggregate: `sessions`, `requests`, `contextBytes`, five `shares`, `supersededRuntimeContext`, `toolSurface`, `skillCatalog`, `resultBytes` (including `largest`), `waste`, `tokens`, `compaction`, and the scope fields. No per-Session row is returned.

#### Token effect

The result is bounded by `limit` and the fixed aggregate fields. Raising `limit` does not grow the output row count; it changes the values.

#### KV Cache effect

The result is appended after the request it answers. It never modifies an earlier request prefix, so provider cache reuse of prior tokens is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Token shares are heuristic estimates; byte shares are exact.** Per-component token counts are not recorded, so `share.tokens`, `tokenShare`, and the compaction shadow price come from the fixed-density estimator. Byte totals and record counts are exact.
- **A Session whose persisted version exceeds the supported one is refused, not analysed.** The JSONL backend classifies it as unsupported, so it never appears in the analyzed corpus; the report does not fall back or downgrade.
- **Superseded-context detection covers append-only supersession, not compaction-shadowed nodes.** Only runtime-context snapshot nodes still present on the final request surface are compared; a node removed by a compaction replacement is absent and is not reported as superseded.
- **Tool calls inside a PTC program are counted from `tool/ptc-dispatch` only.** The outer `run_code` call is a normal `tool/call`; its sub-calls exist only as dispatch records, so repeated-call and never-called detection use those records.
- **Spilled results undercount bytes.** A spilled tool result keeps only its retained preview and prose notice; the omitted bytes are not recoverable from the log and are excluded from `resultBytes`.
- **The per-tool breakdown covers `tool/result` records only.** A PTC sub-call result enters `resultBytes` through `tool/ptc-dispatch` and has no `tool/call` record, so it is not attributed to a tool; the rendered shares cover the attributed part of the corpus total.
- **Advertised-but-never-called names are judged over the analyzed window.** A child Session contributes only its child-owned events, so a tool it inherited from its parent and never called is reported as never called for that child.
- **`contextBytes` averages per Session.** Each Session contributes its own mean over its request observations, so a Session with one large request and one with many small requests weigh the same in the corpus figure.

### Dev Note

No maintained working context beyond the limitations above. The fold is pure and the corpus read uses only the persistence listing and the session-query cold read, so the package owns no lifecycle state.
