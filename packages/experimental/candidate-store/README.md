---
description: "Lifecycle store for induced artifacts: measured promotion into a scanned skills directory, stale and archive retirement that keeps the evidence, explicit deletion, and recall with an environment diff."
kind: "package-reference"
---

# @deepseek-ai/dsh-candidate-store

English | [中文](README.zh.md)

## Summary

Owns the lifecycle of an induced artifact whose body a caller supplies. `ctx.candidateStore` keeps a draft that no skill loader scans, records a trial result or a human approval as the promotion measurement, writes a promoted skill into a configured skills directory as `<name>/SKILL.md`, and retires it through stale, archived, and recalled states without deleting its evidence. Promotion is refused without a qualifying measurement, and a recall re-enters the artifact as `proposed` with an environment diff and no measurement. The `candidate_store` tool exposes the lifecycle to a model in bounded JSON.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the storage hub, a backend, the domain form, the filesystem, the store, then the tool. The service injects `storageDomain` and `fs`; the tool plugin injects `tools` and `candidateStore`.

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config:
    root: !!js dshHomePath('storage')
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-fs-local'
- name: '@deepseek-ai/dsh-candidate-store'
  config:
    root: !!js dshHomePath('candidate-store')
    activeSkillsDir: !!js dshHomePath('skills')
    activeProjectRoots:
      - !!js dshPath('workspace')
- name: '@deepseek-ai/dsh-candidate-store/tools'
```

`activeSkillsDir` must be a directory the deployed `@deepseek-ai/dsh-skill-filesystem` provider scans. The store writes the bundle form, so a custom root needs `customSkillDirs`, while a project or user root needs no extra configuration beyond the provider's defaults.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `root` | required | Absolute root for draft bodies and evidence, one directory per candidate. |
| `activeSkillsDir` | required | Absolute skills directory a `skill-filesystem` provider scans. Activation writes `<name>/SKILL.md` here. |
| `staleAfterDays` | `30` | Days without use before an active candidate becomes stale. |
| `deleteAfterDays` | `365` | Days without use before an archived candidate becomes eligible for deletion. |
| `activeProjectRoots` | `[]` | Absolute project roots the deployment currently uses. Only their candidates are swept toward archived. |
| `toolVersions` | `{}` | Tool versions this deployment runs, merged over the versions a proposal recorded. A recall diffs the recorded ones against this map. |

### Service API

| Method | Contract |
|---|---|
| `propose(request)` | Writes the draft body and `evidence.json`, then stores a `proposed` record. The record never embeds the body; `bodyPath` is root-relative. |
| `attachMeasurement(candidateId, measurement)` | Stores a trial result or a human approval, stamps its attachment time, and moves the record to `measured`. A later attachment replaces the earlier one. |
| `promote(candidateId, reason)` | Activates a measured candidate whose measurement qualifies for `reason`. Returns an already-active or stale candidate unchanged. |
| `touch(candidateId)` | Records a use and returns a stale candidate to `active`. |
| `sweep(now?, request?)` | Marks stale, archives, and (only with `request.deleteArchived`) deletes. Stores a sweep record and returns it with its id. |
| `recallRequest(patternId, current?)` | Re-proposes the most recently archived candidate for the pattern, stores the environment diff, and returns the recall or `undefined`. |
| `get(id)` | Reads one record from memory. |
| `list(query)` | Reads records filtered by state, pattern, and project root, most recently transitioned first. |
| `readBody(id)` | Reads one candidate's draft body through `ctx.fs`. |

### Lifecycle

A candidate moves `proposed → measured → active → stale → archived → recalled`, and a recall creates a new `proposed` record instead of reactivating the archived one. `archived` keeps the draft body and evidence and removes only the active `SKILL.md`. The `candidate_store` domain records candidates, sweeps, and recalls in `per-record` layout.

A sweep marks an active candidate of an active project stale once its `lastUsedAt` is older than `staleAfterDays`, and archives an already-stale candidate on the next sweep. Two sweeps are required by design, so the stale state is observable and a person can act before the artifact leaves the catalog. Deletion requires a sweep that passes `deleteArchived`, an archived state, an age past `deleteAfterDays`, and a project that is not active; anything eligible but not requested is reported in `deleteEligible`.

### Recency

Every record carries a durable `sequence` that the store assigns on creation and again on each transition, one higher than the last; a higher value is more recent. The sequence is the ordering authority wherever a "most recent" record is needed, because it does not depend on clock resolution and does not change with a restart: one sweep stamps every candidate it archives with the same clock, so `archivedAt` cannot separate two archives of one run, and record ids are random. The timestamps stay on the record for display and are not used to order anything.

### Promotion

Promotion refuses with `CANDIDATE_UNMEASURED` unless the record carries a measurement that qualifies for the requested reason: a trial result whose `candidateScore` is not below its `baselineScore`, or a human approval that records its author. A worse trial is stored and refused with `CANDIDATE_MEASUREMENT_REGRESSED`; the opposite source refuses with `CANDIDATE_APPROVAL_MISSING` or `CANDIDATE_UNMEASURED`. The `SKILL.md` is written before the record is committed, so a failed write leaves the record `measured`. The store refuses to overwrite a file it did not write and refuses a skill name another active candidate holds.

### Recall

`recallRequest(patternId, current?)` selects the archived candidate for the pattern with the highest transition sequence, so a pattern with several candidates archived by one sweep resolves to the one archived last in that sweep rather than to whichever id sorts higher. It then diffs the environment recorded at validation against the current one. It compares the project root, the command shapes the candidate was derived from, and every tool version the recording carried. The current project root is checked against the filesystem when the caller supplies none, and a root that no longer resolves is reported as `null`; command shapes and tool versions come from the caller or from the configured `toolVersions`. The stored `brief` names the changed aspects, and `recallCount` on the new record counts the recalls in its chain.

### Error handling

Store failures are `CandidateStoreError` with a stable code: `CANDIDATE_INVALID_ARGUMENT`, `CANDIDATE_NOT_FOUND`, `CANDIDATE_STATE`, `CANDIDATE_CLASS_UNSUPPORTED`, `CANDIDATE_NAME_IN_USE`, `CANDIDATE_UNMEASURED`, `CANDIDATE_MEASUREMENT_REGRESSED`, `CANDIDATE_APPROVAL_MISSING`, `CANDIDATE_DRAFT_FAILED`, `CANDIDATE_ACTIVATION_FAILED`, `CANDIDATE_BODY_UNAVAILABLE`, and `CANDIDATE_RECALL_FAILED`. A sweep contains a failed archive or deletion in `failures` instead of aborting. Invalid service arguments that are pure caller errors (a negative list bound) throw `TypeError`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

| File | Responsibility |
|---|---|
| `src/index.ts` | The service: proposal, measurement, promotion, use, sweep, recall, and record queries |
| `src/artifact.ts` | Draft body, evidence file, and `SKILL.md` serialization |
| `src/environment.ts` | The environment recording diff and its revalidation brief |
| `src/spec.ts` | The `candidate_store` domain and its record schemas |
| `src/tools.ts` | The `candidate_store` function plugin and its bounded output |
| `src/types.ts` | Public lifecycle, environment, measurement, and request types |

### Write ordering

A proposal writes `body.md` and `evidence.json` before the record, and removes both when the record write fails. Activation writes `SKILL.md` before committing the `active` state; a failed write leaves the record `measured` and a failed commit removes the written file. Archiving removes `SKILL.md` and commits `archived`; a failed removal leaves the record stale and is reported by the sweep. Deletion removes the record first and then the retained files, so an unremovable file becomes a reported orphan rather than a record whose body is missing.

### Recall as one operation

The recall writes the new draft, commits the `proposed` record, marks the archived record `recalled`, and stores the recall in that order. A failure after the new record compensates by restoring the archived record and removing the new record and draft, and reports `CANDIDATE_RECALL_FAILED`. A candidate with no readable archived body is refused before any state changes.

### Name ownership

The active directory can already hold a skill with the same name, either written by a person or left by an interrupted activation. The store compares the existing file against the exact content it would write: an identical file is treated as its own earlier write and completed, and a different file refuses the promotion with `CANDIDATE_NAME_IN_USE`. It never overwrites content it did not produce.

-----

<a id="model-experience"></a>
## Model Experience

### `candidate_store` tool schema

#### What the model sees

While the composition mounts `@deepseek-ai/dsh-candidate-store/tools`, the model receives one tool named `candidate_store` with a required `operation` (`list`, `show`, `propose`, `promote`, `sweep`, or `recall`) and the operation's optional fields. The description states that promotion requires a measurement or a human approval and that a recalled candidate must be measured again. The generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-candidate-store) records the exact description and parameter schema.

#### Token effect

One fixed tool definition is advertised on every request while the plugin is mounted. The lifecycle states, the promotion gate, the two-sweep cadence, and the recall rule appear once in the description, so a caller does not need a second tool to learn them.

#### KV Cache effect

Append-only for a fixed composition: the definition is part of the stable request prefix, so mounting or unmounting this plugin adds or removes one tool definition and invalidates reuse from that point.

### `candidate_store` tool result

#### What the model sees

One JSON object: `operation`, `ok`, and the operation's payload. `list` carries `total`, `returned`, `truncated`, and at most `limit` candidate rows with `id`, `name`, `klass`, `state`, `patternId`, `recallCount`, `projectRoot`, and ISO-8601 timestamps. `show` adds the full candidate and a draft body capped at 8,000 characters with `bodyTruncated`. `propose` and `promote` return the candidate. `sweep` returns the sweep record. `recall` returns the recall with its stored diff and brief, plus the new candidate. A refusal is `ok: false` with `code` and `message` rather than a failed tool result.

#### Token effect

Bounded per operation: at most 25 rows, five evidence entries per list at 120 characters each, and 8,000 characters of body. The model receives the complete record only for the candidate it asked about, and every truncation is marked.

#### KV Cache effect

The result is appended after the request it answers. It never modifies an earlier request prefix, so provider cache reuse of prior tokens is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The store never authors a body.** Every proposal carries caller-supplied text; the store writes it, moves it between a draft directory and the catalog, and deletes it on request. It does not summarize, rewrite, or correct an artifact, and the `description` it promotes is whatever the caller supplied.
- **A promoted artifact is visible to the model only because a skill loader scans its directory.** The store writes `<activeSkillsDir>/<name>/SKILL.md`; nothing in this package changes a catalog. If the deployed `skill-filesystem` provider does not scan that directory, the artifact stays invisible while the record reads `active`.
- **Measurement is a trial result or a human approval, and there is no automatic quality judgement.** The store compares a trial's candidate score against its baseline and otherwise trusts a named person. It cannot tell whether the body is useful, whether the trial measured the right thing, or whether an approval was well considered.
- **A recalled candidate is untrusted until it is measured again.** A recall removes the measurement, so promotion refuses with `CANDIDATE_UNMEASURED`. The environment diff describes what changed; it does not establish that the artifact still works.
- **Only a candidate of an active project is retired automatically.** A candidate whose `projectRoot` is not listed in `activeProjectRoots` is never marked stale, so it stays in the catalog until its project is listed again. The configuration is the deployment's declaration of use; the store cannot infer it from a directory.
- **The store cannot observe a skill load.** `touch` is the only way `lastUsedAt` advances, and this package mounts no consumer that calls it. Without one, a promoted candidate ages from the time it was proposed and a sweep retires it even if the model used it.
- **Command-shape drift is only as good as the caller's report.** The store observes the project root through the filesystem, but it does not execute commands or read tool versions, so it compares the recorded command shapes against the caller-supplied current ones, and the configured `toolVersions` against the recorded ones.
- **A sweep needs two runs to archive.** The first run marks stale and the second archives. A deployment that runs one sweep is left with stale candidates and no archive until the next run.
- **Deletion leaves an empty candidate directory.** The filesystem service has no directory removal, so the record and both files go while `<root>/<id>/` remains.
- **An edit made directly to an active `SKILL.md` is not captured.** The archived body is the draft the store wrote; archive removes the published file, so a hand edit made after promotion is lost with it.
- **Scripts and notes are recorded but cannot be promoted.** The store activates the skill bundle form only. A script candidate is retained with its class and refused with `CANDIDATE_CLASS_UNSUPPORTED`, and its project-tooling activation remains deferred.
- **Only the most recently archived candidate per pattern is recalled.** A pattern with several archived candidates returns one of them, so a recall does not choose among competing scopes. The choice follows the transition sequence, which means the candidate a sweep archived last.
- **A record written before the domain reached version 2 has no `sequence`.** It stays readable, and the `candidate_store` domain declares version 1 compatible so an existing store opens without conversion. Such a record orders behind every sequenced record, because it was last written before any sequenced transition; among several of them the last write time and then the id break the tie, which is the only place the id participates in an order.
- **A description is unbounded and its catalog cost is permanent.** The payoff gate that should price a catalog entry lives outside this package; the store stores and publishes whatever description it receives.

### Dev Note

The store owns one durable domain, one body root, and one active directory, and it holds no live Session state. Every transition is one record write plus at most one filesystem effect, so a failure leaves the record at its previous state or is reported by the sweep that caused it.
