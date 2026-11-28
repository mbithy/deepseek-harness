---
description: "Load a harness task suite from disk and compute its deterministic evolve/held-out split."
kind: "package-reference"
---

# @deepseek-ai/dsh-harness-suite

English | [中文](README.zh.md)

## Summary

Reads one task suite from a directory and partitions its current task set into an evolve split and a held-out split with `sha256`, so two machines with the same suite and salt agree on the partition. A task is an instruction, an optional fixture, and a verifier whose exit code decides the outcome. The package only reads files and computes: it appends no session events, declares no storage domain, and makes no model calls.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the service where `ctx.fs` is already available.

```yaml
- name: '@deepseek-ai/dsh-fs-local'
- name: '@deepseek-ai/dsh-harness-suite'
```

`ctx.harnessSuite.load(path)` reads and validates one suite, then caches it per canonical root. A repeated load of the same root returns the cached suite; a rejected load is not cached, so a corrected suite loads on the next call. `split(suite, { heldOutRatio, salt })` returns the deterministic partition. `select(split, which, ids?)` resolves task ids declared by one side of that split and returns the tasks in split order; it rejects a requested id that the side does not declare and a split id that the loaded suite does not have, so a held-out id cannot be selected as an evolve task.

A suite is a directory holding `suite.yaml` and one directory per task under `tasks/`.

```text
<suite-root>/
  suite.yaml
  tasks/
    <task-id>/
      task.md
      task.yaml
      verify/             # optional, copied into the workspace with the fixture
      fixture/            # optional, copied into the workspace before the run
```

`suite.yaml` declares the suite identity and the task timeout used when a task does not set its own.

```yaml
version: 1
id: tb4-mini
description: Four containerless terminal tasks
defaultTimeoutMs: 300000
```

`task.yaml` declares the report label, the verifier command, an optional timeout override, and optional environment variables. `task.md` is the instruction handed to the child agent.

```yaml
version: 1
title: Configure a git web server
verify:
  argv: ["node", "verify.mjs"]
timeoutMs: 300000
env:
  TASK_MODE: strict
```

Loading is strict. A missing `suite.yaml`, `task.yaml`, or `task.md`; unparsable YAML; an unknown document version; an unknown field; a task directory name outside `^[a-z0-9][a-z0-9-]*$`; an empty `verify.argv`; or a shell metacharacter in `verify.argv[0]` fails with `HarnessError` code `HARNESS_SUITE_INVALID`, naming the file and the field. A suite with fewer than two tasks cannot be split and fails with `HARNESS_SUITE_UNSPLITTABLE`. `verify.argv` is spawned without a shell, so a command such as `node verify.mjs && echo ok` could never run as written; whitespace stays legal because an absolute interpreter path such as `C:\Program Files\nodejs\node.exe` contains it.

The service has no configuration fields: a suite path is a call argument, and the held-out fraction and salt are per-campaign arguments.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The split computes `sha256` over the salt, a NUL separator, and each task id, then orders the ids by the digest bytes with the id as tie-break. A fixed-length digest followed by the id bytes is one ordering key, so the sort is a single byte comparison with no locale, RNG, or directory order involved. `heldOutCount = max(1, min(n - 1, round(n * heldOutRatio)))`; the first `heldOutCount` ids are held out and the rest evolve. Because the partition is a function of the current task set, adding a task can move a held-out boundary.

The loader resolves the suite root to a canonical absolute path, sorts tasks by id in UTF-8 code-unit order, and fills a task's `timeoutMs` from its own `timeoutMs` or the suite's `defaultTimeoutMs`. `fixtureDir` is the absolute `fixture/` directory when it exists as a directory and `undefined` otherwise. The optional `verify/` directory has no field of its own: the format fixes its location at `<root>/tasks/<task-id>/verify`, so a consumer reads it from `suite.root` and `task.id`.

| Source | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | `ctx.harnessSuite` service: load cache, split delegation, task selection |
| [`src/load.ts`](src/load.ts) | Strict directory loading, file reads, and format errors |
| [`src/schema.ts`](src/schema.ts) | `suite.yaml` and `task.yaml` documents |
| [`src/split.ts`](src/split.ts) | Digest ordering and the evolve/held-out partition |
| [`src/types.ts`](src/types.ts) | Task, suite, and split types |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Harness suite subsystem](../../../docs/subsystems/harness-suite.md) — the on-disk format, the split algorithm, and the generated Cordis API.
- [Filesystem seam](../../fs/fs/README.md) — the provider this service reads through.

-----

<a id="model-experience"></a>
## Model Experience

None, as the loader registers no tool, prompt section, or session event, and a suite reaches a model only through a consumer that hands `task.instruction` to a child agent.

#### KV Cache effect

None. No suite content enters a model request through this package.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A suite needs at least two tasks** — one task cannot be split, so `load` and `splitSuite` reject it with `HARNESS_SUITE_UNSPLITTABLE` rather than driving one task and calling it two populations.
- **The split is not a durable assignment** — it is computed over the current task set, so adding or removing a task can move a held-out boundary even with the same salt.
- **`verify.argv` is never shell-interpreted** — the verifier is spawned as an argument vector, so pipelines, redirection, and substitution must be expressed in a script the argv names, not in the argv text.
- **No trial harness consumes this package yet** — the loader and split exist; measuring a composition against a suite belongs to the separate trial package and is not implemented here.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The digest ordering and the held-out count formula are the whole split contract: changing either silently reassigns the held-out tasks of every campaign that reuses a salt. Directory names become task ids only in the loader, so format validation stays there and a programmatic `HarnessSuite` is trusted as typed. The service owns the only mutable state (the load cache and the suite index); keep it on the instance so disposing the fiber releases it.

</details>
