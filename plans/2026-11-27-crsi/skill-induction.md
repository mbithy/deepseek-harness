# Skill induction from repeated work

A design note for turning a user's own repeated actions into reusable artifacts. Companion to [Plan 1](plan-1-harness-suite-and-trial.md). Not yet implemented.

## 1. The claim being tested

A skill library that the harness grows from a person's own repeated work beats a skill library someone else wrote, because it encodes that person's procedures, tools, and projects. If true, the product is the inducer, not the library: every install diverges, and each diverges toward its own user.

This is a different object from the paper's Self-Improvement Memory. The paper records *rationale about edits to the harness*. This records *procedures extracted from behaviour*. The paper's unit is a problem and its attempts; this unit is a recurring action sequence and its distillation.

## 2. Where the idea breaks, and the rules that follow

**Repetition is not evidence of quality.** A user who deletes `node_modules` three times a week has a repeated action and an inefficient habit. Inducing it locks the habit in. Every induced artifact therefore needs an outcome check, not a frequency check alone.

**A skill costs context on every request, forever.** Its description enters the catalog whether or not it is used. The failure mode we just named, tunnel vision inverted: an inducer that is easy to run grows the catalog until focus degrades. Creation is cheap and automatic; retirement is neither. Without retirement the library only grows and the "exponential benefit" becomes an exponential tax.

**Prose is the weakest artifact.** A skill is instructions the model may or may not follow, and it costs catalog bytes permanently. A repeated *command sequence* is better served by a script: exact, free at request time, and verifiable. Most "repeated actions" are commands, not judgements.

**Project scope is not global scope.** A procedure learned in one repository is often wrong in another. Induction defaults to project scope and earns wider scope only through observed cross-project reuse.

## 3. The artifact ladder

Induct into the weakest artifact that captures the repetition. Do not default to a skill.

| Repetition shape | Artifact | Why |
|---|---|---|
| Fixed command sequence with parameters (build, test, deploy, lint a family of files) | **Script** under the project's tooling, plus a one-line pointer | Deterministic, verifiable by re-running, no catalog cost |
| A judgement pattern with a stable decision rule ("when a test fails on a fixture, re-record rather than edit the fixture") | **Skill** | Needs model judgement; prose is the right medium |
| A single fact or path convention | **Nothing** | Put it in project instructions, not the catalog |
| A multi-step procedure that varies each time | **Skill with a checklist** | Structure helps; determinism does not apply |

A skill is the artifact of last resort, chosen when the repeating thing is a decision rather than a command.

## 3a. Mine the demand side, not the supply side

The first real run mined tool calls and the top twenty came back as shell one-liners, polling and setup preambles. That is not a defect in the ranking. It is the wrong input.

A person who already turns repeated actions into tools and skills by hand has a curated supply side. Mining tool calls therefore reports churn in machinery the user is managing anyway, and the fact that `list_agents` ran 109 times says something about one agent's polling habit, not about work worth capturing.

**The repeated thing worth capturing is what the user asks for.** The request is the demand side, and a request that recurs is the evidence that a capability is missing, not the sequence of calls it happened to produce.

So the miner's primary input becomes the human prompt: `user/message` whose `source.kind === 'user'`. Tool calls are kept only as the *answer* to a request, so the record can say how a repeated request was handled, never as the unit of repetition.

This changes the classification:

| What repeats | Artifact |
|---|---|
| A request, with a stable handling shape | **skill** — the how-to for that request |
| A request whose handling is a fixed tool or command sequence | **tool or script** — the automation |
| A request that recurs but is handled differently each time | **note** — a checklist candidate, not an artifact |
| A request seen once | nothing |

The valuable signal is the **pair**: request shape to solution shape. That pair is exactly what a skill encodes, and it is invisible when the miner counts tool calls.

Dropping tool calls as the unit also makes the miner cheaper: human prompts are a small fraction of events, so both the scan time and the peak memory fall for the same reason the pattern table shrank when prefix windows were suppressed.

## 4. The promotion gate

An induced artifact is created only when all four hold:

1. **Frequency.** The sequence occurs at least `minOccurrences` times (default 3) across at least `minSessions` distinct sessions (default 2), so one long session cannot induce.
2. **Scope.** The occurrences share a project root, unless the candidate is proposed for user scope after appearing under two or more roots.
3. **Payoff.** Estimated saving per use exceeds the artifact's recurring cost times expected remaining uses. For a skill, cost is its catalog description bytes, paid on every request. For a script, cost is approximately zero.
4. **Outcome.** The occurrences do not correlate with a failure rate above the session baseline. A habit that usually fails is not a procedure.

Rule 3 is the one that keeps the library honest, and it needs a number: a 40-token description at ten requests an hour over a month costs far more than a five-second manual action saved ten times. Most inductions should fail this gate, and that is the gate working.

## 5. What the harness can measure today

Everything the gate needs is already in the log:

- **Occurrences**: `tool/call` with `{name, arguments}` (`packages/core/session/src/types.ts:364-369`). Normalise arguments by parsing JSON, dropping volatile fields (timestamps, ids, absolute paths to the session workspace), and sorting keys. Sequence over a sliding window within a turn, and across turns for multi-step procedures.
- **Scope**: `header.cwd`, folded with `working-directory/change`.
- **Outcome**: `step/end` and `turn/end.reason` per occurrence; failure rate against the session baseline.
- **Per-skill usage**: `tool/call` with `name === 'skill'`, whose argument names the skill. This is the load signal.
- **Catalog cost**: the `skill-catalog` message's `entries[].description` bytes, already exact.
- **Saving**: the difference in tool-call count and step count for sessions where the skill loaded against those where it did not, matched on project and task shape.

Nothing here needs a model call. Induction is a batch job over the corpus.

## 6. Lifecycle, which is the part that decides whether this works

```
observed -> candidate -> trials -> active -> (stale) -> archived -> (recalled) -> candidate again
```

- **Candidate**: written to a project-local candidate directory, not the catalog. Costs nothing, visible to the user, not to the model.
- **Trials**: the candidate carries its evidence. Promotion to active requires measured use with a measured saving, not a promise.
- **Active**: enters the catalog.
- **Stale**: no load in `staleAfterDays` (default 30) while its project is active. A skill nobody uses is pure cost.
- **Archived**: removed from the catalog, kept on disk with its evidence and the environment it was validated in. Archiving is not deletion: the record survives so a later recurrence is recognized as a recall, not as a new idea.
- **Recalled**: an archived artifact is proposed again. It must **re-enter as a candidate and re-earn activation through the same gate**, because the conditions that made it correct have had time to change: the tool version, the project layout, the command flags, the surrounding conventions. A recall is evidence that the *shape* of the work recurred, never evidence that the artifact still works.
- **Deleted**: only when the underlying action has not recurred for a long horizon (default 365 days) and no project that used it remains active.

The point of the distinction is that recall is cheap and revalidation is not, so an archive is a hypothesis carrying the environment it was validated in, not a trusted asset. `staleAfterDays` governs the move out of the catalog; a separate `revalidateOnRecall` rule refuses a direct reactivation, so a recall path cannot skip the trial that a first-time candidate would face.

Retirement must be automatic and must run on the same schedule as induction. Without it, the catalog is a ratchet.

## 6a. Why the person, not the plateau, is the reason this keeps paying

A user's work changes: projects end, tool versions move, teams rename things. That churn is why a library that saturates is not a library that stops being useful. The stable state is not "no new skills"; it is a rotating set whose membership tracks the current work, with an archive that holds the retirement evidence.

Two consequences worth building in from the start:

- Every artifact records the **environment it was validated in**: tool versions where the log records them, the project root, the command shapes it was derived from. A recall compares that environment with the current one and reports the delta as the revalidation brief.
- Recall is a signal in its own right. A skill archived and recalled twice is a skill whose scope was too narrow, and the inducer should treat the third occurrence as evidence for broader scope rather than repeating the same archive cycle.

## 6b. Maintenance: the library has to be tended, not just grown

Three periodic jobs, all running while the machine is idle and none of them writing to the catalog directly.

**Change detection is deterministic and runs first.** Checking whether a skill's world moved is cheap and needs no model: does the command still exist, does the referenced path still resolve, does the tool version the skill was validated against still match, does the project still have the file layout the skill assumes. This produces a *diff*, and a diff is the only thing that may spend model tokens.

**Then, and only then, an update pass.** For each skill with a non-empty diff, one bounded call proposes a revision, which becomes a candidate under the normal trial gate. No diff, no spend. This is the whole reason the idle job is affordable: on a quiet week it costs nothing but a few process spawns.

**And the archive sweep on the same schedule.** Staleness, recall revalidation, and deletion are the same pass as induction, not a separate subsystem. One scheduler entry, one budget, one report.

The scheduler already exists (`packages/schedule/schedule`), so the trigger is configuration rather than new machinery: an interval rule, an idle predicate, and a token ceiling per run. A maintenance run that exceeds its ceiling stops and reports, exactly like a campaign budget stop.

## 6c. Consolidation and categorisation

**Collapse is a cost decision, not a tidiness decision.** Five narrow skills cost five catalog descriptions on every request; one broad skill costs one. But a merged skill has weaker trigger conditions, so it fires when it should not and the model follows instructions meant for a different situation. The merge gate is therefore: overlapping trigger conditions **and** bodies that converge after removing the differing specifics. Merging on similarity of names is how a library becomes unusable.

Measured caveat: the catalog is only 1.09% of context bytes ([focus-findings.md](focus-findings.md)). Merging to save catalog cost therefore has a ceiling of about one percent, which does not justify the precision risk on its own. What makes merging worth doing is selection quality — sharper triggers, fewer near-duplicates competing for the model's attention — and the fact that a merged skill can become a delegated tool, which removes both the catalog entry *and* the body from the parent. Bodies are the real cost, and they live in tool results, not in the catalog.

Order of preference when two skills overlap: merge (if the gate passes), else keep both and narrow their trigger conditions so they cannot both match, else archive the one with fewer uses.

**Categories are for people, not for the model.** DSH's catalog is a flat list of one-line entries (`packages/skill/tool-skill/src/index.ts:262-278`). Adding taxonomy would spend recurring tokens on headings that do not help the model choose, and the model selects on the description, not on a hierarchy. Keep categorisation in the on-disk directory structure, which the user and a future UI can browse, and leave the catalog flat. If the library ever grows past what a flat list can select from, the answer is better descriptions and rank, not a tree.

## 6d. Where this leaves the compounding claim

Induction adds artifacts; consolidation removes catalog cost; maintenance keeps membership current; archive makes recall cheap but untrusted. Together those four are what makes a personal library worth having, and the exponential claim becomes a modest, testable one: the catalog cost stays bounded while the fraction of your repeated work that is already captured rises, until it plateaus.



## 6e. Delegation is the release valve for a bulky skill

A bulky skill costs its whole body in every request of the turn that loaded it. Delegation moves that cost: the child loads the body, does the work, and returns a result; the parent carries the task and the result, never the instructions. The bulky body is paid once in a child instead of being resident in the parent for the rest of the turn, and the parent's prompt prefix stays stable so cache reuse improves.

**Bulk is the motive; definability is the precondition.** A skill can be delegated only when it has a definable input and a discrete deliverable — a report, a patch, a decision with its rationale, a generated file. A skill whose value is continuous shaping of the conversation (a persona, a style, a review stance applied to everything) cannot be delegated, because there is no moment at which it is done and nothing to hand back. So the question is never "is this skill big", it is "does this skill produce a thing".

### The policy

DSH already types skill invocation as `{ modelInvocable, userInvocable }` (`packages/skill/skill/src/index.ts:49`). Add a third mode rather than a convention:

```ts
interface DelegatedInvocation {
  /** Shown in the catalog in place of the body. One line: what it does and what it returns. */
  summary: string
  /** What the child must be told. The parent fills these from the task. */
  inputs: Record<string, string>
  /** What comes back. A schema, so the parent gets a value and not prose. */
  returns: ObjectJsonSchema
  preset?: string
  model?: string
  maxTokens?: number
}
```

A delegated skill is registered with `modelInvocable: false` and this contract. The catalog carries the one-line summary, never the body, so the model knows the capability exists and what it costs. Loading the body in the parent is refused, which is what makes the saving real rather than advisory.

**Give each delegated skill its own tool.** A generated `skill_<name>` tool derived from the contract is better than asking the model to remember the `subagent` dance: arguments are the declared inputs, the result is schema-validated, and the parent turn blocks on the child the way any tool does. The tool is the mechanism behind "automatically".

### Bounds

A delegated skill can spawn children, and those children can delegate again. Inherit the existing depth limit and add a per-skill token ceiling. Three checks: depth (already enforced by the subagent seam), total spend per invocation, and a refusal when the child returns something that does not satisfy `returns`. A child that cannot satisfy its contract is a failure, not a partial success.

### What it changes elsewhere

- **Induction must record the contract at birth.** An induced artifact is written either with a goal contract (delegatable) or without one (model-loaded). Inferring delegatability later is guesswork, and the contract is exactly the thing that says whether the skill was ever well defined. A skill induced from repeated commands will almost always have one, which is another reason the artifact ladder prefers scripts.
- **Consolidation has a new axis.** Two skills that merge into one deliverable-producing skill can also become one delegated tool, which removes both catalog entries and both bodies. That is the strongest case for merging.
- **The measurement is direct.** Parent context bytes, catalog bytes, cache-read share, and child spend, before and after moving a skill to delegation. The instrument already reports every one of them, so this is an A/B rather than an argument.

### Honest limits

Delegation is a round trip, so a skill that does ten seconds of work is slower delegated. A child starts fresh, so a skill that silently depends on everything earlier in the conversation cannot be delegated however definable its goal looks. And the saving is real only if the parent genuinely never needs the body; a workflow that delegates and then re-reads the instructions in the parent has moved the cost, not removed it.

## 7. Privacy and locality

Induction reads the user's session logs. That data must not leave the machine: the inducer runs locally, writes only local artifacts, and sends nothing. This is also what makes the divergent-library thesis work — each library is personal because each corpus is personal.

An induced skill derived from one person's sessions should not be published to a shared marketplace by default. The shareable artifact is the inducer, not the induced.

## 8. Honest expectation for the curve

"Exponential" is unlikely. The realistic curve saturates: the first few weeks capture the obvious repeated commands, then the marginal candidate gets rarer, because most of what a person does repeatedly is either already a script or genuinely varies. Expect the library to reach a plateau of perhaps a few dozen artifacts that earn their place, not hundreds.

That plateau is still a real gain, and it is measurable: once the library is stable, the focus profile should show a stable catalog cost and a falling count of repeated identical calls. Those are the two numbers this idea should move.

## 9. Build order

1. Finish the baseline from `context-report` so the repetition and catalog numbers exist before anything changes.
2. Add a repetition miner as a read-only pass over the corpus. No artifacts, no writes: just "these sequences recur, in these projects, at this failure rate".
3. Review the miner's output by hand. If the top twenty candidates are not things a person would actually want, the idea is wrong at the detection step and no amount of lifecycle design fixes it.
4. Only then build the candidate, trial, and retirement machinery.
