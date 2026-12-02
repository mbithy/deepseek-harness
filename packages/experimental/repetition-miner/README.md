---
description: "Incremental, read-only mining of repeated human requests and repeated tool-call sequences in persisted Sessions, the artifact class each pattern belongs to, and the model-facing repetition_report tool."
kind: "package-reference"
---

# @deepseek-ai/dsh-repetition-miner

English | [中文](README.zh.md)

## Summary

Mines persisted Sessions for repeated work and reports the artifact class each pattern belongs to. The configured `source` chooses the repeated unit. The default, `user-request`, mines the human prompt: it normalises the prompt into a request shape, pairs every occurrence with the tool calls that answered it, and clusters near-identical shapes so the record carries the request-to-solution pair. The alternative, `tool-sequence`, mines contiguous tool calls inside a turn. `ctx.repetitionMiner` reads stored logs through the persistence seam, accumulates records in its own `repetition_miner` domain behind per-Session watermarks, so a run mines only new material, and `repetition_report` returns bounded rows with the run record. It is an instrument, not an inducer: it creates no artifact and appends no session event.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the persistence backend that already holds the Sessions, the storage hub and its backends, then the miner service, then the tool plugin. The service injects `sessionPersistence` and `storageDomain`; the tool plugin injects `tools` and `repetitionMiner`.

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config:
    root: !!js dshHomePath('storage')
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: !!js dshHomePath('sessions')
- name: '@deepseek-ai/dsh-repetition-miner'
- name: '@deepseek-ai/dsh-repetition-miner/tools'
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `source` | `'user-request'` | Repeated unit to mine. `user-request` mines the human prompt and the tool calls that answered it; `tool-sequence` mines contiguous tool calls inside a turn. |
| `maxPatterns` | `20000` | Maximum accumulated records. Under `tool-sequence` this caps stored patterns; under `user-request` it caps the request shapes the clusters derive from, so cluster records never outnumber them. A run that would exceed the cap evicts records before writing and reports the count in `prunedPatterns`. |
| `pruneLowestScore` | `true` | Eviction order at the cap. `true` evicts the lowest-scoring records, `note` before anything else; `false` evicts the least recently seen records instead. |
| `maxWindowsPerSession` | `50000` | Maximum distinct entries one Session may add to the table a run is accumulating: a tool-sequence window or a request shape. One long Session can otherwise grow the scan without bound before anything is stored; a Session that exceeds the cap has its further unseen entries dropped, and the run reports the count in `droppedWindows`. |

### Service API

| Method | Contract |
|---|---|
| `mine(request)` | Mines the selected Sessions and returns the run record. Defaults to events after each watermark; `full` re-derives the accumulated tables from zero. The run reports `prunedPatterns` when the cap forced eviction and `droppedWindows` when a Session hit `maxWindowsPerSession`. |
| `patterns(request)` | Returns the accumulated patterns of the configured source, filtered by class, occurrence floor, and Session floor, ordered by score, then occurrences, Sessions, recency, then id, plus the total before the bound. |
| `runs(limit)` | Returns the most recent run records, newest start first. |

`mine({ sessionIds })` and `mine({ limit })` select Sessions, newest-created first; `mine({ includeSubagents })` adds subagent child Sessions, which are excluded by default. `full` cannot be combined with either selector because re-deriving from a subset would drop the records of every Session the request left out.

### Durable records

The `repetition_miner` domain is `per-record` layout and holds five tables: `watermarks` keyed by Session id, `patterns` keyed by the derived tool-sequence pattern id, `requests` keyed by the derived request-shape id, `clusters` keyed by the id of the cluster's representative request shape, and `runs` keyed by a per-run id.

| Record | Fields |
|---|---|
| Watermark | `seq` (highest mined event sequence), `minedAt`, `source?` |
| Tool-sequence pattern | `source: 'tool-sequence'`, `id`, `key`, `class`, `rule`, `ambiguity?`, `steps`, `occurrences`, `score`, `sessions`, `turns`, `firstSeen`, `lastSeen`, `failedOccurrences`, `attributedOccurrences`, `failureRate?`, `evidence` |
| Request shape | `source: 'user-request'`, `id`, `shape`, `occurrences`, `sessions`, `firstSeen`, `lastSeen`, `failedOccurrences`, `attributedOccurrences`, `evidence`, `handling`, `primary`, `alternatives` |
| Request cluster | `source: 'user-request'`, `id`, `key`, `class`, `rule`, `occurrences`, `score`, `sessions`, `shapes`, `firstSeen`, `lastSeen`, `failedOccurrences`, `attributedOccurrences`, `failureRate?`, `primary`, `alternatives`, `evidence` |
| Run | `startedAt`, `finishedAt`, `source`, `sessionsScanned`, `eventsScanned`, `newPatterns`, `updatedPatterns`, `prunedPatterns` |

A request shape is the accumulation of one normalised prompt: its occurrence counts, its distinct Sessions, up to five evidence references, and every handling it was seen with. `primary` is the most frequent handling and `alternatives` the rest; a handling is `{ id, names, steps, occurrences }`, where `id` identifies the exact normalised step list and `names` is the ordered tool names joined with `>`. `handling` states how much that pairing varies: `single` means every occurrence had the same exact handling, `names` means the tool-name sequence is stable while the arguments vary, and `variable` means both vary.

A request cluster is the derived artifact: the representative request shape in `key`, the summed counts, the number of member shapes, and the strongest handlings. `firstSeen` and `lastSeen` are event times in Unix epoch milliseconds. `score` is the payoff estimate described under [Ranking](#ranking). `evidence` keeps up to five occurrence references, sorted by Session then sequence. `failureRate` is `failedOccurrences / attributedOccurrences` and is absent when no occurrence had a recorded turn outcome.

The domain is version 3 and declares `compatibleVersions: [2]`, so version 2 records stay readable: a version 2 `patterns` record is a tool-sequence pattern, a version 2 run is a tool-sequence run, and a version 2 watermark without `source` records a tool-sequence position. All of them are disposable derived data; a `full` run under the configured source rewrites what it re-derives, and a run whose stored watermark names the other source re-mines that Session from zero.

### Error handling

An invalid `limit` rejects with `TypeError`, and so does a `full` run combined with a partial selection. A stored Session that the backend or format refuses to read is reported in `refused` with its id and message, and the run continues; that Session's watermark does not advance. Failures of the persistence or storage services themselves propagate.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

| File | Responsibility |
|---|---|
| `src/index.ts` | Service, Session selection, both incremental branches, pattern query, run history |
| `src/request.ts` | Request-shape normalisation, request extraction, deterministic clustering, request classification |
| `src/mine.ts` | Tool-sequence n-gram extraction, classification rules, failure fraction, prefix ids |
| `src/normalise.ts` | Conservative argument normalisation, shell setup stripping, and command shapes |
| `src/score.ts` | The payoff score that ranks patterns |
| `src/spec.ts` | The `repetition_miner` domain and its record schemas |
| `src/tools.ts` | The `repetition_report` function plugin and its bounded output |
| `src/types.ts` | Public source, pattern, watermark, run, request, and report types |

### Extraction

Under `user-request`, one occurrence is a `user/message` event whose `data.source.kind` is `user` — the direct human prompt, never a synthetic injection, runtime context, skill catalog, or relay. The prompt's text blocks are joined, normalised into a request shape, and paired with every normalised `tool/call` between the request and the end of its turn. A prompt recorded outside a turn contributes nothing, because there is no turn to pair it with. An occurrence counts as mined exactly when its request sequence is past the Session's watermark, so a turn a later append extends never re-counts a request already recorded.

Under `tool-sequence`, within each turn every contiguous run of `tool/call` events of length 1 through 5 becomes one window. The window's identity is its ordered steps, each a tool name and a normalised argument string; a window is new exactly when its last call's sequence is past the watermark, so a window that spans the cut is counted once and a window already counted is never counted again. A window that is a strict prefix of a longer stored window is not stored. The miner reads `tool/call` only; a PTC program's sub-calls exist as `tool/ptc-dispatch` records and are not mined, while the outer `run_code` call is.

### Request shapes

A prompt becomes a comparable shape through deterministic rules only — no embedding, no model, no dependence on mining order: lowercase; collapse whitespace; mask every absolute Windows or POSIX path as `<path>`; replace a UUID, an ISO-8601 date or date-time, a hexadecimal token of eight or more characters, and a bare number by `<id>`, `<date>`, `<id>`, and `<num>` in that precedence; strip leading fillers (`can you`, `could you`, `would you`, `please`, `pls`, `hello`, `hey`, `hi`, `okay`, `ok`, `so`, `now`) and trailing politeness (`thank you`, `thanks`, `please`, `pls`, `thx`, `cheers`) together with the punctuation around them; collapse whitespace again; and cap the shape at 400 characters. A prompt whose shape has no token left is not a request shape. Because masking runs in that order, an eight-digit numeric token is an `<id>`, not a `<num>`.

### Clustering

Two request shapes join one cluster when the Jaccard similarity of their token sets reaches `0.8`. Tokens are the placeholder tokens plus words, with `.` and `/` kept inside a token so a file name is one token. Shapes are taken in a canonical order — by their sorted token set, then by the shape text, compared by code unit rather than the host locale — so the clusters depend only on the set of shapes, never on event order or Session order. Each unassigned shape starts a cluster and absorbs every later unassigned shape within the threshold. The representative is the first member in that order, and its shape id is the cluster id.

### Normalisation

Valid JSON keeps its key order — position is part of a sequence — and every string value is normalised on its own: UUIDs, ISO-8601 instants, and hexadecimal tokens of eight or more characters become `<id>`, and an absolute path under the Session's effective working directory becomes `<workspace>/<basename>`. That directory is the stored header's `cwd`, moved by every recorded `workspace-root/change` or `working-directory/change`.

A shell tool's command becomes its command shape: the program, up to two leading subcommands per command, every flag, and pipe or redirect operators. Quoted text, numbers, and paths are argument values and are dropped. Recognised setup is stripped from the front of the command before the shape is derived: assignments to `$ErrorActionPreference` or `$ProgressPreference`, `Set-Location`, `Push-Location`, `cd`, and a leading `cmd /c` wrapper. Setup prepares the shell, so recording it as the program would say nothing about what ran. A command that is only setup records no shape, and neither does one whose first remaining token is a variable reference, so neither contributes a step. Text that is not JSON cannot be reduced, so its raw form, capped, is the identity.

A request's handling uses the same step normalisation, so a solution reads exactly like a tool-sequence step: shell commands become their command shapes and setup-only calls are absent.

### Classification

A request cluster is classified by how its occurrences were handled, and the record names the rule that fired.

| Rule | Class | Firing condition |
|---|---|---|
| `no-handling` | `note` | Every occurrence's turn ran no tool call. |
| `fixed-command` | `script` | Every occurrence had the same exact handling, and every step is a shell call. |
| `fixed-tool` | `tool` | Every occurrence had the same exact handling of one non-shell call. |
| `stable-handling` | `skill` | Every occurrence had the same exact handling, with a non-shell step; or the tool-name sequence is stable while the arguments vary. |
| `variable-handling` | `note` | The tool-name sequences differ between occurrences. |

A request seen once is nothing: its shape is accumulated, so a later occurrence can complete the repetition, but no cluster is stored until the shape occurs at least twice.

A tool-sequence pattern is classified by the composition of its steps.

| Rule | Class | Meaning |
|---|---|---|
| `single-step` | `note` | One repeated call: there is no sequence to capture. |
| `all-shell` | `script` | Every step is a shell call, so the sequence is deterministic. |
| `judgement-step` | `skill` | The ordering is stable while at least one step is not a shell call. |

A window that mixes shell and non-shell steps is classified by the documented tie-break — every step shell means `script`, at least one non-shell step means `skill` — and the record carries `ambiguity: 'rules'` so the tie-break is visible.

### Ranking

Every pattern carries a `score`, and `patterns()` ranks by it. The formula is

`score = occurrences^0.5 * spread * stepWeight * (1 + failureRate)`, with a `note` multiplied by `0.25`.

`spread` is the distinct Session count. `stepWeight` is `1 + 0.5 * min(steps - 1, 4)`, so one step weighs 1 and five or more weigh 3; for a request cluster `steps` is the longest listed handling, because the cluster's procedure is the handling it carries. A pattern with no attributable outcome counts as no observed failure.

Frequency ranks whatever a user does most, which is usually the harness's own control chatter and shell boilerplate. Payoff ranks what is worth capturing: the square root keeps a frequent single-Session habit below a moderate one spread over several Sessions, `spread` distinguishes a habit from one long loop, `stepWeight` credits the procedure a longer handling captures, and `(1 + failureRate)` treats a failing shape as evidence the repetition is not working. A note is scaled down because a single call or an unstable handling is recorded to be ignored; a script and a tool keep the full weight, because both are cheap artifacts. `occurrences` stays on every record and row so the frequency behind a score remains visible.

### Bounded storage

The storage domain loads every accumulated record into memory when it opens, so an unbounded table would be resident memory for the life of the process. Under `tool-sequence`, a window that is a strict prefix of a longer stored window is never stored, and a run that would exceed `maxPatterns` evicts patterns before writing: the lowest-scoring first, `note` before anything else, or the least recently seen when `pruneLowestScore` is `false`.

Under `user-request`, the cap bounds the accumulated request shapes, which is what a run adds to memory; clusters derive from what survives, so cluster records never outnumber them. A run evicts shapes by their own provisional payoff — the same formula on the shape alone — or by recency. Evicting a shape deletes its request record, and a cluster that loses enough occurrences to fall below two disappears with it. The run reports the evicted count in `prunedPatterns`.

### Scan memory

A run holds one Session at a time. It decodes a stored log, hands each derived occurrence straight to the accumulator that folds it, and releases the log and the occurrences before decoding the next Session, so nothing from a finished Session is reachable while the next one is read. `observeSession` and `observeRequests` visit each occurrence as it is derived instead of returning an array of every occurrence. What survives a Session is only what a record needs: counts, distinct Session ids, first and last event times, at most five evidence references, and one entry per distinct handling.

`maxWindowsPerSession` bounds what one Session may add to the table a run is still building. A Session that produces more unseen entries than the cap has the rest dropped, and the run reports the count in `droppedWindows`; an entry another Session already contributed is never dropped, because it costs no new memory.

Peak memory is therefore the accumulated records plus one decoded Session log, not the corpus. The decoded log dominates once a Session is large, and the persistence backend that supplies it decodes the whole stored file before this package sees it, so a single very large Session sets the floor for a scan.

### Incremental runs

A tool-sequence window is recorded once it repeats: one occurrence is not yet a repetition, so it is not stored, and its events then sit behind the advanced watermark. A recurrence in a later run therefore starts a fresh count instead of adding to that unseen occurrence. A request shape is accumulated from its first occurrence, so a request seen in one run and seen again in a later run becomes a cluster without needing a `full` run.

Each run writes its accumulated records first, then advances the watermarks, then writes the run record. A failed record write therefore leaves a watermark behind the log instead of ahead of it; the next run re-mines those events, and `full: true` repairs the accumulation from zero. Every run reads every selected log, because only the log says which occurrences are new: the watermark bounds pattern work, not storage reads. A run deletes the records it evicted and the clusters that lost their repetition, and a `full` run deletes every record it did not re-derive.

A watermark names the source that wrote it. A run whose stored watermark names the other source starts that Session from zero instead of silently mining nothing, so switching `source` costs one full re-read of the corpus.

A subagent child Session is sliced at its inherited cut, so only its own events are mined. When the cut falls inside the inherited turn, the request branch restores that open turn so the child's first owned prompt still belongs to it.

Runs are serialized on the service, so two callers cannot mine the same events twice.

-----

<a id="model-experience"></a>
## Model Experience

### `repetition_report` tool schema

#### What the model sees

While the composition mounts `@deepseek-ai/dsh-repetition-miner/tools`, the model receives one tool named `repetition_report` with five optional parameters: `full`, `klass` (`script`, `tool`, `skill`, or `note`), `minOccurrences`, `minSessions`, and `limit` (1–25). The generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-repetition-miner) records the exact description and parameter schema.

#### Token effect

One fixed tool definition is advertised on every request while the plugin is mounted. The description states the source split, the request-shape and cluster rules, the class rules, the score ordering, the failure-rate definition, and that the complete records are on disk, so the result can stay bounded without losing the contract.

#### KV Cache effect

Append-only for a fixed composition: the definition is part of the stable request prefix, so mounting or unmounting this plugin adds or removes one tool definition and invalidates reuse from that point.

### `repetition_report` tool result

#### What the model sees

One JSON object: `full`, `source`, the `run` record (`startedAt`, `finishedAt`, `source`, `sessionsScanned`, `eventsScanned`, `newPatterns`, `updatedPatterns`, `prunedPatterns`), `totalMatched`, `returned`, `truncated`, and up to `limit` pattern rows ordered by score. Each row carries `id`, `source`, `class`, `rule`, `ambiguity`, `request`, `steps`, `alternatives`, `occurrences`, `score`, the distinct-Session count, `turns`, `firstSeen` and `lastSeen` as ISO-8601 instants, and `failureRate` as a number or `null`. For a request cluster, `request` is the representative shape, `steps` is the dominant handling, `alternatives` lists up to three other handlings, and `turns` is `null`. For a tool-sequence pattern, `request` is `null` and `alternatives` is empty. Step text is capped at 120 characters per step and the request shape at 200.

#### Token effect

Bounded three times: at most 25 rows, at most 120 characters per step, and at most three alternative handlings. The default is 10 rows. The complete records stay on disk in the `repetition_miner` domain, and `truncated` tells the model when the row bound hid matches.

#### KV Cache effect

The result is appended after the request it answers. It never modifies an earlier request prefix, so provider cache reuse of prior tokens is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Classification is a heuristic over recorded shapes, not a semantic judgement.** The miner reads no result content and no model reasoning. A request whose handling is a fixed command sequence is called a script because shell steps are deterministic, not because the resulting command sequence is correct or worth capturing; a stable tool-name sequence is called a skill without examining the decisions inside it.
- **Request clustering is exact-token similarity.** A paraphrase with low token overlap does not merge, so two phrasings of the same request can stay apart; the threshold and the token rules are the whole measure, and a shape is compared with a cluster representative rather than with every member.
- **Short control prompts dominate a personal corpus.** `continue`, `retry`, `done`, and `commit` are repeated requests; they form clusters and are classified from the few calls that answered them. They are not capabilities, and the report shows them so a reader can ignore them.
- **A request seen once is accumulated but not reported.** It becomes a cluster only when the shape occurs at least twice.
- **A prompt outside a turn is not mined.** The extraction pairs a request with its turn's calls, so a `user/message` recorded with no open turn contributes nothing.
- **The shape cap can merge long prompts.** A prompt longer than 400 characters keeps only its leading normalised characters, so two long prompts that open the same way can cluster.
- **Masking precedence can hide a number.** An eight-or-more-digit numeric token is masked as `<id>` before the numeric rule runs, so a ticket number and a generated id share a placeholder.
- **Request shapes grow with their distinct handlings.** A shape record lists every distinct handling it has been seen with, so a request handled in many different ways grows that record; a cluster record lists only the strongest eight handlings.
- **The cap evicts evidence.** Crossing `maxPatterns` deletes records permanently, lowest score first (or oldest first), so their occurrences are recoverable only by a full re-mine of the Sessions that still hold them. Evicting a request shape can remove the cluster it supported.
- **The entry cap drops occurrences.** A Session that adds more than `maxWindowsPerSession` unseen entries has the rest dropped, so a pattern held only by those entries can be undercounted or missed entirely; the run reports the total in `droppedWindows`.
- **A scan's peak memory follows its largest Session.** Only one decoded log is held at a time, but the log is decoded whole before the miner sees it, so one very large stored Session dominates the peak regardless of how many Sessions the corpus holds.
- **Every run reads every selected stored log.** The watermark bounds pattern work, not I/O; incremental mining avoids recounting, not re-reading. A large corpus therefore costs one full read per run.
- **Switching `source` re-reads the corpus.** A stored watermark names its source, so a run under the other source starts from zero rather than mining nothing.
- **Pattern writes precede watermark writes.** A failure between them leaves a watermark behind the log, so the next run re-mines those events and can double-count occurrences already written. `full: true` re-derives the tables from zero and repairs it.
- **A request record's `turns` is not reported.** A request is its own unit, so the model-facing row shows `turns: null`; only tool-sequence patterns carry a turn count.
- **The per-record JSON backend requires path-safe record keys.** A Session id outside `[a-zA-Z0-9_-]` cannot be stored as a watermark key by that backend, and the run fails loudly rather than skipping the Session.

### Dev Note

No maintained working context beyond the limitations above. The miner owns one durable domain, holds no live Session state, caps its accumulated records, and serializes runs on the service instance.
