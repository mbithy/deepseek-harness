# Design spec: continual harness improvement for DeepSeek Harness

Implements and improves on arXiv:2611.18856. Read [README.md](README.md) for the impact assessment this spec answers. Read this before executing any of the three plans.

## Contents

- [1. Scope and non-goals](#1-scope-and-non-goals)
- [2. Vocabulary](#2-vocabulary)
- [3. Seam: harness suite](#3-seam-harness-suite)
- [4. Seam: harness trial](#4-seam-harness-trial)
- [5. Seam: improvement memory](#5-seam-improvement-memory)
- [6. Seam: self-improvement](#6-seam-self-improvement)
- [7. Session event vocabulary](#7-session-event-vocabulary)
- [8. Storage domains](#8-storage-domains)
- [9. Configuration catalogue](#9-configuration-catalogue)
- [10. Security invariants](#10-security-invariants)
- [11. Determinism rules](#11-determinism-rules)
- [12. Failure modes](#12-failure-modes)
- [13. Decision log](#13-decision-log)

-----

## 1. Scope and non-goals

**Scope.** A DSH-native capability that measures a candidate harness composition against a task suite, records what was tried and what happened, and uses that record to continue improving toward a new model or a new task distribution.

**In scope:**

- A task-suite format and loader with a deterministic evolve/held-out split.
- A candidate composition represented as row operations over a resolved profile, materialised as a `--patch` overlay.
- Isolated execution of one candidate against one task, in a child `dsh` process, with world verification.
- A durable, installation-level improvement store with pre-registered predictions and derived observations.
- A round driver that proposes, screens, trials, selects, and records.

**Out of scope, deliberately:**

- Mutating the user's profile automatically. A campaign produces a replayable patch; applying it is an explicit action through the existing Plugin Manager or config editor.
- Changing model weights. The policy model is fixed per campaign, as in the paper.
- Container or VM isolation. DSH has none; trials use process separation plus file-effect confinement (`packages/sandbox/README.md:12`), and the plans say so rather than implying a stronger boundary.
- A shipped default-on loop. Every package ships in `packages/experimental/` behind a default-disabled bundle.
- Web UI. The projection is registered in Plan 2 so a UI can follow, but no client package is in scope.

**Non-negotiable inherited rules.** Everything here is an ordinary Cordis plugin: Config fields for every deployment-varying choice, registrations as effects, session events for model-visible data, no `agent-loop` change, package README plus JSDoc in the same commit, both SDK projections updated for any `SessionEventMap` change.

## 2. Vocabulary

Terms used by every plan. Each has exactly one meaning.

| Term | Meaning |
|---|---|
| **Composition** | The resolved ordered plugin entry list a `dsh` process boots: layers from bundle patches through `--patch` overlays. Identified by a `CompositionId`. |
| **Candidate** | A `CandidateOverlay`: an ordered list of row operations intended to be applied on top of a base composition. Not a running thing. |
| **Revision** | A candidate that has been materialised to a YAML overlay file and content-hashed. `RevisionId` is the hash, so equal content always compares equal. |
| **Trial** | One revision executed against one suite split, producing one `TrialResult`. |
| **Task** | One unit of work: an instruction, a fixture, and a verifier that decides the world, not the model's report. |
| **Suite** | A named set of tasks plus a deterministic evolve/held-out split. |
| **Campaign** | One improvement run: a base composition, a suite, a policy model, budgets, and rounds. |
| **Problem** | A root-cause hypothesis about the harness, e.g. "completion is accepted without execution evidence". Attempts attach to problems. |
| **Attempt** | One candidate proposed against one problem, with a pre-registered prediction and, after a trial, a derived observation. |
| **Prediction** | The task ids an attempt claims it will fix. Written before the trial exists, never edited afterwards. |
| **Observation** | What the trial actually did to those tasks, derived from per-task results, never written by a model. |
| **Frozen row** | A composition row no candidate may change. Security invariant, not policy. |

The paper's "harness" is DSH's **composition**. The paper's "SIM entry" is a **problem** with its **attempts**. The paper's `carried_from` is an ordinary **provenance** field.

## 3. Seam: harness suite

Package `@deepseek-ai/dsh-harness-suite` at `packages/experimental/harness-suite`. Service key `ctx.harnessSuite`.

### 3.1 On-disk format

```
<suite-root>/
  suite.yaml
  tasks/
    <task-id>/
      task.md
      task.yaml
      verify/             # optional, copied into the workspace with the fixture
      fixture/            # optional, copied into the workspace before the run
```

`suite.yaml`:

```yaml
version: 1
id: tb4-mini
description: Four containerless terminal tasks
defaultTimeoutMs: 300000
```

`task.yaml`:

```yaml
version: 1
title: Configure a git web server          # human label, shown in reports
verify:
  argv: ["node", "verify.mjs"]             # run in the workspace after the task turn
timeoutMs: 300000
env:
  TASK_MODE: strict
```

`task.md` is the instruction handed to the child agent.

Loading is strict and fails loud: duplicate task ids, a missing `task.md`, an empty `verify.argv`, an unknown `version`, or a `task-id` outside `^[a-z0-9][a-z0-9-]*$` throws `HarnessError` with code `HARNESS_SUITE_INVALID` and names the file and the offending field. A suite with fewer than two tasks cannot be split and is rejected with `HARNESS_SUITE_UNSPLITTABLE`.

### 3.2 Types

```ts
import type { Branded } from '@deepseek-ai/dsh-brand'

export type TaskId = Branded<'TaskId'>
export type SuiteId = Branded<'SuiteId'>

export interface HarnessTask {
  readonly id: TaskId
  readonly title: string
  readonly instruction: string
  readonly verify: { readonly argv: readonly string[] }
  readonly timeoutMs: number
  readonly env: Readonly<Record<string, string>>
  readonly fixtureDir: string | undefined
}

export interface HarnessSuite {
  readonly id: SuiteId
  readonly root: string
  readonly description: string | undefined
  readonly tasks: readonly HarnessTask[]
}

export interface SuiteSplit {
  readonly suiteId: SuiteId
  readonly evolve: readonly TaskId[]
  readonly heldOut: readonly TaskId[]
}
```

### 3.3 Deterministic split

```ts
export interface SplitRequest {
  readonly suite: HarnessSuite
  /** Fraction of tasks held out. 0.5 mirrors the paper's approximately equal split. */
  readonly heldOutRatio: number
  /** Stable salt so two campaigns on one suite can use different splits. */
  readonly salt: string
}

export function splitSuite(request: SplitRequest): SuiteSplit
```

Algorithm, fixed by this spec so two machines agree:

1. Sort task ids with `<` on their UTF-8 code units.
2. For each id compute `sha256(salt + "\u0000" + id)` from `node:crypto`.
3. Order by digest bytes, tie-break by id.
4. `heldOutCount = Math.max(1, Math.min(n - 1, Math.round(n * heldOutRatio)))`.
5. The first `heldOutCount` entries are held out; the rest evolve.

No RNG, no locale, no filesystem order. `heldOutRatio` and `salt` are Config fields; the algorithm is not.

### 3.4 Service

```ts
export class HarnessSuiteService extends Service {
  static inject: ['fs']
  /** Load and cache one suite rooted at `path`; throws HarnessError on any invalid input. */
  load(path: string): Promise<HarnessSuite>
  /** Deterministic split of a loaded suite. */
  split(suite: HarnessSuite, request: Omit<SplitRequest, 'suite'>): SuiteSplit
  /** Resolve one task's declared ids against a split, rejecting an undeclared id. */
  select(split: SuiteSplit, which: 'evolve' | 'heldOut', ids?: readonly TaskId[]): readonly HarnessTask[]
}
```

## 4. Seam: harness trial

Package `@deepseek-ai/dsh-harness-trial` at `packages/experimental/harness-trial`. Service key `ctx.harnessTrial`. Registers the `harness_trial` tool.

### 4.1 Candidate overlay

```ts
export type OverlayRowOp =
  | { readonly kind: 'config'; readonly rowId: string; readonly config: Readonly<Record<string, JsonValue>> }
  | { readonly kind: 'disable'; readonly rowId: string }
  | { readonly kind: 'enable'; readonly rowId: string }
  | { readonly kind: 'insert'; readonly entry: { readonly id: string; readonly name: string; readonly config?: Readonly<Record<string, JsonValue>> } }

export interface CandidateOverlay {
  readonly summary: string
  readonly ops: readonly OverlayRowOp[]
}

export type RevisionId = Branded<'RevisionId'>
```

`config` operations carry the **complete** row config, not a delta. This is forced by verified behaviour: a patch replaces `config` wholesale, so a partial config silently drops values set by earlier layers. The generator is therefore responsible for merging:

```ts
export interface ResolvedEntry {
  readonly id: string
  readonly name: string
  readonly config: Readonly<Record<string, JsonValue>>
  readonly disabled: boolean
}

/** Full-row merge over the resolved base. Pure; the single place a delta becomes a config. */
export function mergeConfig(
  base: Readonly<Record<string, JsonValue>>,
  delta: Readonly<Record<string, JsonValue>>,
): Record<string, JsonValue>
```

`mergeConfig` merges one level deep, and a `null` value in `delta` deletes the key from `base`. Nested objects are replaced, matching how a reader would resolve them anyway; the plan pins this with a test rather than inviting a deep merge nobody asked for.

### 4.2 Revision materialisation

```ts
export interface MaterializeRequest {
  readonly overlay: CandidateOverlay
  /** Resolved base entries, from the live composition dump. */
  readonly base: readonly ResolvedEntry[]
  /** Rows no candidate may touch. */
  readonly frozenRowIds: readonly string[]
}

export interface MaterializedRevision {
  readonly revisionId: RevisionId
  readonly yaml: string
  /** Row operations in application order, for the improvement record. */
  readonly ops: readonly OverlayRowOp[]
}

export function materializeRevision(request: MaterializeRequest): MaterializedRevision
```

`materializeRevision` throws `HarnessError` code `HARNESS_CANDIDATE_FROZEN` when any op targets a frozen row, and `HARNESS_CANDIDATE_UNKNOWN_ROW` when a `config`, `disable`, or `enable` op names a row absent from `base`. `revisionId` is the hex `sha256` of the emitted YAML, so identical overlays deduplicate naturally.

### 4.3 Trial execution

One child process per task. The child argv:

```
<dsh-bin> --profile <profile> --json \
          --patch <revision.yml> \
          --patch <transport.yml> \
          "<instruction>"
```

`<transport.yml>` is written after the revision so it wins. Verified: `--patch` accepts repetition and a later overlay overrides an earlier one for the same row. That ordering is the whole tamper guard for the scratch roots, so the transport file must never be written before the revision file.

`transport.yml` content, generated per trial:

```yaml
- id: session-persistence-jsonl
  config:
    root: <trialDir>/sessions
- id: storage-json
  config:
    root: <trialDir>/storages
```

`storage-json` is the correct row for storage isolation. `storage` carries no `root` in `packages/bundle/base/cordis.patch.yml:183-190`.

Spawn through the subprocess seam. `SubprocessCollect` requires an in-memory byte cap, so the cap is a Config field rather than a post-hoc truncation:

```ts
const handle = ctx.subprocess.spawn({
  argv,
  cwd: workspaceDir,
  stdio: {
    stdin: 'ignore',
    stdout: { maxBytes: config.maxChildOutputBytes },
    stderr: { maxBytes: config.maxChildOutputBytes },
  },
  graceMs: config.graceMs,
  signal,
  env: { ...task.env, DSH_TRIAL: '1' },
})
```

Read collected streams with `handle.collected.stdout?.readFrom(0)`, which returns `{ text, nextOffset, lossy, spillPath? }` and not a string.

**World verification.** After the child exits, the verifier runs in the same workspace, in the parent process, through the subprocess seam so `verify.argv` is never shell-interpreted:

```ts
const handle = ctx.subprocess.spawn({
  argv: task.verify.argv,
  cwd: workspaceDir,
  stdio: { stdin: 'ignore', stdout: { maxBytes: 64_000 }, stderr: { maxBytes: 64_000 } },
  graceMs: config.graceMs,
  signal,
})
const outcome = await handle.done
passed = outcome.exitCode === 0
```

`ctx.shell` is not used: its `ShellExecRequest.command` is a single string interpreted by the host shell, which would both be a type error against `verify.argv` and introduce the shell interpretation the format exists to avoid.

Confinement is a `SandboxExecutionPolicy`, constructed explicitly from the trial's workspace, and its mode is capped at the host's current mode. Raising `sandboxMode` above the host mode is a separate, reviewed configuration change, not a trial setting.

A task passes only when the verifier says so. The child's final assistant text is recorded as evidence and is never an input to the verdict. This is the repository's own rule (`docs/testing.md:33-36`), and it is the paper's largest unenforced assumption.

### 4.4 Types

```ts
export type TrialId = Branded<'TrialId'>

/** Provider usage for one child run, summed across its model calls. */
export interface TrialUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
}

export interface TrialRequest {
  readonly suite: HarnessSuite
  readonly split: SuiteSplit
  readonly which: 'evolve' | 'heldOut'
  readonly taskIds?: readonly TaskId[]
  readonly revision: MaterializedRevision
  readonly profile: string
  /**
   * Independent attempts per task. A single rollout is one sample of model
   * behaviour; a task's score is the mean pass rate over its rollouts, and a
   * trial built on one rollout per task reports a sample as if it were a
   * measurement. Defaults to the configured `rolloutsPerTask`.
   */
  readonly rolloutsPerTask?: number
  /** Session that owns the trial events; the caller passes `exec.agent.session`. */
  readonly session: Session
  readonly signal?: AbortSignal
}

export interface TrialTaskResult {
  readonly taskId: TaskId
  readonly passed: boolean
  readonly exitCode: number | null
  readonly verifierExitCode: number | null
  /** Tail of the child's structured output, for the failure digest. Bounded by config. */
  readonly evidence: string
  readonly usage: TrialUsage
  readonly durationMs: number
  readonly sessionId: string | undefined
}

export interface TrialResult {
  readonly id: TrialId
  readonly revisionId: RevisionId
  readonly suiteId: SuiteId
  readonly which: 'evolve' | 'heldOut'
  readonly tasks: readonly TrialTaskResult[]
  /** Fraction of tasks that passed. */
  readonly score: number
  readonly totalUsage: TrialUsage
  readonly durationMs: number
  readonly startedAt: number
  readonly completedAt: number
}
```

`score = passed / total` with `total > 0`. `trialTaskResults` order follows the task id order of the split so two runs are comparable field by field.

### 4.5 Service

```ts
export class HarnessTrialService extends Service {
  static inject: ['storageDomain', 'storage', 'harnessSuite', 'subprocess']
  /** Materialise a candidate against a resolved base and run it. */
  run(request: TrialRequest): Promise<TrialResult>
  /**
   * Resolved entries read from the live Loader in this process.
   * `dsh --dump-config` is not a usable source: it prints `!!js` expressions
   * unevaluated and applies no schema defaults, so a base taken from it would
   * inject literal `!!js` text into every candidate that completes a config.
   */
  resolvedEntries(): Promise<readonly ResolvedEntry[]>
  /** Replay a stored trial by id. */
  get(id: TrialId): TrialResult | undefined
}
```

Trials run sequentially by default. Concurrency is a Config field and defaults to 1, because the paper's own comparison unit is one trial per condition and because concurrent paid rollouts multiply cost with no scoring benefit.

## 5. Seam: improvement memory

Package `@deepseek-ai/dsh-improvement-memory` at `packages/experimental/improvement-memory`. Service key `ctx.improvementMemory`. Registers the `improvement_memory` tool.

### 5.1 Types

```ts
export type ProblemId = Branded<'ProblemId'>
export type AttemptId = Branded<'AttemptId'>
export type CampaignId = Branded<'CampaignId'>

export interface Problem {
  readonly id: ProblemId
  readonly name: string
  readonly openedAt: number
  readonly openedInCampaign: CampaignId | undefined
  readonly componentRowIds: readonly string[]
  readonly attemptIds: readonly AttemptId[]
  readonly resolvedBy: AttemptId | undefined
}

export interface AttemptProvenance {
  readonly campaignId: CampaignId | undefined
  readonly round: number
  readonly suiteId: SuiteId
  readonly modelLabel: string
  readonly profile: string
}

export interface Prediction {
  readonly taskIds: readonly TaskId[]
  readonly recordedAt: number
  /** The trial that was planned when the prediction was written. */
  readonly plannedRevisionId: RevisionId
}

export interface ObservedOutcome {
  readonly fixed: readonly TaskId[]
  readonly missed: readonly TaskId[]
  readonly passed: number
  readonly total: number
  readonly score: number
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly totalTokens: number }
  readonly derivedFrom: TrialId
}

export interface Attempt {
  readonly id: AttemptId
  readonly problemId: ProblemId
  readonly provenance: AttemptProvenance
  readonly rationale: string
  readonly overlay: CandidateOverlay
  readonly revisionId: RevisionId
  readonly prediction: Prediction
  readonly observed: ObservedOutcome | undefined
  readonly accepted: boolean
  readonly supersededBy: AttemptId | undefined
}
```

`fixed` and `missed` are computed, never supplied:

```ts
fixed  = prediction.taskIds.filter(id => view.tasks.find(t => t.taskId === id)?.passed === true)
missed = prediction.taskIds.filter(id => view.tasks.find(t => t.taskId === id)?.passed === false)
```

A predicted id with no corresponding task in the trial is an error, not a silent miss: `HarnessError` code `HARNESS_PREDICTION_UNRESOLVED`. That is the paper's `missed`-versus-`planned` distinction made explicit.

### 5.2 Service

```ts
export interface OpenProblemRequest {
  /** Session that receives improvement/problem-opened. */
  readonly session: Session
  readonly name: string
  readonly componentRowIds: readonly string[]
  readonly campaignId: CampaignId | undefined
}

export interface RecordPredictionRequest {
  readonly session: Session
  readonly problemId: ProblemId
  readonly rationale: string
  readonly overlay: CandidateOverlay
  readonly revisionId: RevisionId
  readonly prediction: readonly TaskId[]
  readonly provenance: AttemptProvenance
}

/**
 * The only part of a trial the store needs. Deliberately not `TrialResult`:
 * the memory must be usable without the trial package present, and a narrow
 * view keeps the dependency edge one-directional.
 */
export interface TrialOutcomeView {
  readonly trialId: string
  readonly which: 'evolve' | 'heldOut'
  readonly tasks: readonly { readonly taskId: TaskId; readonly passed: boolean }[]
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly totalTokens: number }
}

export interface RecordOutcomeRequest {
  readonly session: Session
  readonly attemptId: AttemptId
  readonly view: TrialOutcomeView
}

export class ImprovementMemoryService extends Service {
  static inject: ['storageDomain', 'sessionProjections', 'sessions']
  openProblem(request: OpenProblemRequest): Promise<Problem>
  /** Refuses a duplicate problem name; merging is an explicit `mergeProblems`. */
  mergeProblems(into: ProblemId, from: readonly ProblemId[], alias: string): Promise<Problem>
  recordPrediction(request: RecordPredictionRequest): Promise<Attempt>
  /** Refuses a second outcome for one attempt and any held-out view. */
  recordOutcome(request: RecordOutcomeRequest): Promise<Attempt>
  accept(attemptId: AttemptId, round: number): Promise<Attempt>
  supersede(from: AttemptId, by: AttemptId): Promise<Attempt>
  problem(id: ProblemId): Problem | undefined
  attempt(id: AttemptId): Attempt | undefined
  /** Resolve a merged problem name to the problem it was folded into. */
  resolveAlias(alias: string): ProblemId | undefined
  attempts(problemId: ProblemId): readonly Attempt[]
  /** Bounded, ranked rendering for a proposer or selector prompt. */
  render(request: RenderRequest): RenderedMemory
}

export interface RenderRequest {
  readonly campaignId: CampaignId | undefined
  readonly componentRowIds: readonly string[]
  readonly modelLabel: string
  readonly suiteId: SuiteId
  readonly maxChars: number
  /** `off` renders nothing; `problems` renders names only; `full` renders everything above. */
  readonly mode: 'off' | 'problems' | 'full'
  /** When false the observation block is omitted while predictions are kept. */
  readonly includeObservations: boolean
}

export interface RenderedMemory {
  readonly text: string
  readonly problemIds: readonly ProblemId[]
  readonly digest: string
  readonly chars: number
  readonly omitted: number
}
```

`render` never includes held-out observations, because none are ever attached to an attempt (see §10).

### 5.3 Ranked recall

The paper injects the whole record into every proposer and selector prompt. This spec ranks instead, so the record can grow across a whole installation.

Per problem, `relevance` is the sum of:

| Component | Weight |
|---|---|
| shares at least one `componentRowId` with the request | 3 |
| its attempts' `suiteId` equals the request suite | 2 |
| its attempts' `modelLabel` equals the request model label | 1 |
| it has an attempt whose prediction contains an unresolved id | 2 |
| recency, `floor(1 / (1 + daysSinceLastAttempt))` | 0..1 |

Sort by `relevance` descending, then by `id` ascending. Append problems until `maxChars` is reached, then stop and report `omitted`. `mode: 'off'` returns an empty `text` with `digest` set so the record can still show that no memory was given.

## 6. Seam: self-improvement

Package `@deepseek-ai/dsh-self-improvement` at `packages/experimental/self-improvement`. Service key `ctx.selfImprovement`. Registers the `improve_harness` tool.

### 6.1 Campaign

```ts
export interface CampaignBudgets {
  readonly rounds: number
  readonly candidatesPerRound: number
  readonly maxTotalTokens: number
  readonly maxWallClockMs: number
  readonly maxTrialsPerRound: number
}

export interface CampaignRequest {
  readonly suitePath: string
  readonly profile: string
  readonly modelLabel: string
  readonly budgets: CampaignBudgets
  readonly memoryMode: 'off' | 'problems' | 'full'
  readonly predictionPolicy: 'required' | 'optional'
  readonly heldOutRatio: number
  readonly salt: string
  readonly signal?: AbortSignal
}

export type CampaignStatus = 'running' | 'completed' | 'budget-limited' | 'stalled' | 'cancelled'

export interface CampaignReport {
  readonly id: CampaignId
  readonly status: CampaignStatus
  readonly startScore: number
  readonly finalEvolveScore: number
  readonly finalHeldOutScore: number
  readonly roundsRun: number
  readonly attemptsAccepted: number
  readonly totalUsage: TrialUsage
  readonly winner: MaterializedRevision | undefined
  readonly trials: readonly TrialId[]
}
```

### 6.2 Round

```
r0  baseline        trial(split.evolve, empty revision)                    -> startScore
for r in 1..rounds:
    digest        = failureDigest(previous trial, maxEvidenceChars)
    memory        = improvementMemory.render({ mode, includeObservations, maxChars })
    candidates    = proposer(digest, memory)          // subagent, outputSchema
    screened      = candidates.map(screen).filter(ok) // frozen guard, dedupe, budget
    results       = screened.map(c => trial(split.evolve, c))
    decision      = selector(screened, results, memory)   // subagent, may reject all
    record        = decision.accepted ? recordAccepted(decision) : none
final               trial(split.heldOut, winner|null)                       -> finalHeldOutScore
```

`recordAccepted` performs `recordPrediction` before the trial in the real flow. The order in the loop above is written for clarity; the implementation must record the prediction **before** running the trial, because the prediction is what makes the observation derived rather than self-reported. Plan 3 Task 6 pins this with a test that the store rejects an outcome for an attempt with no prediction.

### 6.3 Proposer and selector

Both are `ctx.subagents.startActivation({ delivery: 'caller', ... })` children with `outputSchema`, so the result is validated by the harness rather than parsed from prose. A fresh child per call, no continuation, because a proposer that remembers its own last proposal is not the same as one that reads the record.

```ts
/** Either an existing problem from the rendered memory, or a new root-cause hypothesis. */
export type ProblemRef =
  | { readonly existing: ProblemId }
  | { readonly new: { readonly name: string; readonly componentRowIds: readonly string[] } }

export interface Proposal {
  readonly problem: ProblemRef
  readonly rationale: string
  readonly prediction: readonly TaskId[]
  readonly overlay: CandidateOverlay
}
```

Proposer output schema:

```ts
const PROPOSAL_SCHEMA = {
  type: 'object',
  required: ['problem', 'rationale', 'prediction', 'ops'],
  additionalProperties: false,
  properties: {
    problem: {
      oneOf: [
        { type: 'object', required: ['existing'], additionalProperties: false, properties: { existing: { type: 'string' } } },
        { type: 'object', required: ['new'], additionalProperties: false, properties: { new: { type: 'object', required: ['name', 'componentRowIds'], additionalProperties: false, properties: { name: { type: 'string' }, componentRowIds: { type: 'array', items: { type: 'string' } } } } } },
      ],
    },
    rationale: { type: 'string' },
    prediction: { type: 'array', items: { type: 'string' } },
    ops: { type: 'array', items: { type: 'object' } },
  },
} as const
```

Selector output schema:

```ts
const SELECTION_SCHEMA = {
  type: 'object',
  required: ['chosen'],
  additionalProperties: false,
  properties: {
    chosen: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    reason: { type: 'string' },
  },
} as const
```

`chosen: null` means reject every candidate and keep the current composition. That must be a legal outcome, because the paper's no-accept round is a real state and a loop with no way to decline will always accept something.

### 6.4 Pareto selection

Raw score is not the selection rule. A revision is **admissible** when `score >= bestScore` and `usage.totalTokens <= 2 * startTokens`, compared against the running baseline. Among admissible revisions the selector picks by score, then by lower token usage. The factor is a Config field `costTolerance`, never a constant, because it is a deployment cost preference.

The paper reports no cost at all. For a tool shared with every DSH user, a two-point gain that triples the bill is a regression, and the loop has to be able to say so.

## 7. Session event vocabulary

All log-only: no `surfaceOp`, no `@messageProjection`, nothing here changes existing message content.

| Event | Payload | Written by |
|---|---|---|
| `harness-trial/started` | `{ trialId, revisionId, suiteId, which, taskIds }` | `harness-trial` |
| `harness-trial/task` | `{ trialId, taskId, passed, exitCode, verifierExitCode, durationMs, usage }` | `harness-trial` |
| `harness-trial/completed` | `{ trialId, score, totalUsage, durationMs }` | `harness-trial` |
| `improvement/problem-opened` | `{ problemId, name, componentRowIds }` | `improvement-memory` |
| `improvement/attempt-predicted` | `{ attemptId, problemId, revisionId, taskIds, round }` | `improvement-memory` |
| `improvement/outcome-derived` | `{ attemptId, fixed, missed, passed, total, score, trialId }` | `improvement-memory` |
| `improvement/attempt-accepted` | `{ attemptId, problemId, round }` | `improvement-memory` |
| `improvement/memory-rendered` | `{ campaignId, round, purpose, digest, problemIds, chars, childSessionId }` | `self-improvement` |
| `self-improvement/campaign-started` | `{ campaignId, suiteId, profile, memoryMode, predictionPolicy, budgets }` | `self-improvement` |
| `self-improvement/round-completed` | `{ campaignId, round, proposed, screened, chosen, score, usage }` | `self-improvement` |
| `self-improvement/campaign-completed` | `{ campaignId, startScore, finalEvolveScore, finalHeldOutScore, roundsRun }` | `self-improvement` |

`improvement/memory-rendered` carries the child session id, not the rendered text. The text is already in that child's own log as its first `user/message`, so the record is reconstructable without duplicating a large prompt in two places. This satisfies model-visible-implies-logged without inventing a second home for the same fact.

**Ownership.** `harness-trial` declares the three `harness-trial/*` members, `improvement-memory` declares all five `improvement/*` members including `memory-rendered` (which the driver appends), and `self-improvement` declares the three `self-improvement/*` members. The declaring package owns the `SessionEventMap` augmentation; a package that only appends one takes a type-only import of the declaring package. Discovered-at-the-call-site augmentation is how an event type ends up missing from `KNOWN_SESSION_EVENT_TYPES`.

**Appending.** A method that appends takes `session: Session` in its request; the caller supplies `exec.agent.session` or `agent.session`. No service derives an initiator implicitly, because a service called from a subagent, a tool, and a driver must log to the session that asked.

Adding these events requires: merge into `SessionEventMap`, `pnpm run gen-persistence-catalog`, `pnpm run persistence-changes --record ... --prose ...`, and both SDK projections. `SESSION_FORMAT_VERSION` is **not** bumped: every event is a new discriminator, and an unknown discriminator without `ignorable` already refuses reconstruction, so an old reader refuses rather than misinterprets. That is the documented rule at `packages/core/session/src/types.ts:68-89`.

## 8. Storage domains

**`harness_trial`, version 1, layout `per-record`.**

| Table | Key | Value |
|---|---|---|
| `trials` | `TrialId` | the full `TrialResult` |
| `revisions` | `RevisionId` | `{ yaml, ops, summary, createdAt }` |

`per-record` because a suite run produces one document per trial and the table grows without a rewrite.

**`improvement_memory`, version 1, layout `single`.**

| Table | Key | Value |
|---|---|---|
| `problems` | `ProblemId` | `Problem` |
| `attempts` | `AttemptId` | `Attempt` |
| `aliases` | `string` | `{ into: ProblemId, at: number }` |

`single` because a campaign reads most of the record on every round; one document load beats three hundred record reads. The record is small (bounded by problems times attempts), so this is the right trade and the plan tests the read path at a size where it would show.

Both domains are declared in their owning package with `defineDomain`, opened in `[Service.init]`, and closed through `ctx.effect`. No value-migration runner exists, so both start at version 1 and a future incompatible change owes an explicit upgrade path rather than a silent re-read.

## 9. Configuration catalogue

Every field below is a deployment-varying choice and therefore Config, not a constant. The few genuinely fixed values are named in §10.

**`harness-suite`**: no fields. A suite path is a call argument, not deployment configuration.

**`harness-trial`**

| Field | Type | Default | Why configurable |
|---|---|---|---|
| `dshBin` | `string \| undefined` | resolved from the running installation | Installed and source launches differ |
| `profile` | `string` | `'headless'` | A deployment may trial another profile |
| `concurrency` | `number` | `1` | Cost and host capacity differ |
| `taskTimeoutMs` | `number` | `900000` | Task suites differ by orders of magnitude |
| `graceMs` | `number` | `5000` | Host-dependent termination budget |
| `maxEvidenceChars` | `number` | `4000` | Prompt budget is deployment-specific |
| `maxChildOutputBytes` | `number` | `1000000` | Host memory differs; the cap applies to each collected stream |
| `rolloutsPerTask` | `number` | `5` | Variance control: a task's score is its mean pass rate over rollouts, and the paper uses five. Lowering it trades cost for noise, so it is a deployment choice and not a constant |
| `sandboxMode` | `'read-only' \| 'workspace-write' \| 'danger-full-access'` | `'workspace-write'` | Verifier confinement level, capped at the host mode |

**`improvement-memory`**: `maxRenderChars` (`number`, default `12000`), `recentDays` (`number`, default `30`).

**`self-improvement`**: `subagentProvider` (`string`, default `'spawn'`), `maxCandidates` (`number`, default `5`), `rounds` (`number`, default `10`), `costTolerance` (`number`, default `2`), `maxTotalTokens` (`number`, default `20000000`), `maxMemoryChars` (`number`, default `12000`), `heldOutRatio` (`number`, default `0.5`), `predictionPolicy` (`'required' | 'optional'`, default `'required'`), `memoryMode` (`'off' | 'problems' | 'full'`, default `'full'`).

The defaults mirror the paper's experimental setup where the paper fixed one (ten rounds, five candidates, roughly equal split) and choose the conservative value where it fixed nothing (one trial at a time, a cost tolerance rather than none).

## 10. Security invariants

These are not configurable. A future change that makes one of them a setting is a security regression, not a feature.

1. **Frozen rows.** The invariant set is `agent-loop`, `system-prompt`, `tools`, `sandbox`, `sandbox-policy`, `permission`, `approval`, `session`, `session-persistence-jsonl`, `storage`, `storage-json`, `storage-domain`, `harness-trial`, `improvement-memory`, `self-improvement`. No candidate may `config`, `disable`, `enable`, or `insert`-over one. `materializeRevision` throws `HARNESS_CANDIDATE_FROZEN` before any file is written, so a rejected candidate never reaches a child process. Every id in the set must resolve in `resolvedEntries()`; an unresolvable id fails `harness-trial` at load with `HARNESS_FROZEN_ROW_UNRESOLVED`, because a frozen list that names a row the composition does not have protects nothing. The set is fixed. A deployment may not add to it or remove from it, and all of it is in this document precisely so a reader can check the ids against the shipped composition.

2. **Transport last.** The scratch-root overlay is a separate file applied after the revision overlay. Verified: the later `--patch` wins. A candidate therefore cannot redirect the child's sessions or storage, even by patching those rows itself, because they are frozen at layer 1 as well. Two independent mechanisms for one property, which is the point.

3. **Held-out never enters the record.** `recordOutcome` rejects a `TrialResult` whose `which` is `'heldOut'` (`HARNESS_OUTCOME_HELDOUT`). The held-out score exists only in the final report and in the `harness-trial` domain, which the memory renderer does not read. The proposer cannot see it because it is not in any prompt, and cannot store a claim about it because the store refuses.

4. **World verdict.** A task passes only on the verifier's exit code. The child's text is evidence, never a verdict.

5. **Applied only on request.** A campaign produces `MaterializedRevision.yaml`. Nothing writes it into the user's profile. Promotion is the existing Plugin Manager or config editor path, with the review a human already gets for any composition change.

## 11. Determinism rules

- Task ids sort by UTF-8 code units; the split uses `sha256` and no RNG, locale, or directory order.
- `RevisionId` is the content hash of the emitted YAML, so equal content is equal.
- `TrialResult.tasks` follows split order.
- Every threshold in §5.3 is a number with a fixed formula, so two installs rank identically.
- Trials are sequential by default; `concurrency: 1` keeps cost accounting comparable across runs, which is the property the paper lacked.

What is *not* deterministic, and must be said in the package README: the model's behaviour. A trial score is a sample. The plans never assert an exact score in a keyless test; they assert the mechanism.

## 12. Failure modes

| Condition | Behaviour |
|---|---|
| Suite file invalid | `HarnessError` `HARNESS_SUITE_INVALID`, load fails, names file and field |
| Suite too small to split | `HARNESS_SUITE_UNSPLITTABLE` at load |
| Candidate touches a frozen row | `HARNESS_CANDIDATE_FROZEN`, nothing written |
| Candidate names an absent row | `HARNESS_CANDIDATE_UNKNOWN_ROW`, nothing written |
| Child fails to start | task result `passed: false`, `exitCode: null`, evidence carries the spawn diagnostic; the trial continues |
| Child exceeds its timeout | terminate through the handle, task fails, `exitCode: null`, evidence records the timeout |
| Verifier missing | task fails with `HARNESS_VERIFIER_MISSING` in evidence; never treated as a pass |
| Second outcome for one attempt | `HARNESS_OUTCOME_DUPLICATE` |
| Unknown problem id | `HARNESS_PROBLEM_UNKNOWN` |
| A frozen row id absent from the composition | `HARNESS_FROZEN_ROW_UNRESOLVED` |
| Unknown attempt id | `HARNESS_ATTEMPT_UNKNOWN` |
| Prediction names a task absent from the trial | `HARNESS_PREDICTION_UNRESOLVED` |
| Held-out outcome offered to the store | `HARNESS_OUTCOME_HELDOUT` |
| Token budget exhausted | campaign stops after the current round, reports `budget-limited`, keeps the winner found so far |
| Selector chooses nothing | round records no attempt, composition unchanged; legal and common |

Every one of these is loud. None falls back to a default score or a skipped task.

## 13. Decision log

**Why a child process and not an in-process mount.** In-process mounting would let a candidate break the host, would share the session store, and would need the loop and registries torn down per trial. A child `dsh` is the shipped application path, needs no new isolation primitive, and gives a real `SessionHeader` per task. The cost is process startup per task, which is small against a model call.

**Why `--patch` and not a second profile.** A second profile needs an install, a lockfile, and network. An overlay needs one file and is applied to the profile the user already has, so the candidate space is exactly the plugins they already run. That is also what makes a candidate shippable: the winning overlay is directly usable as a profile patch.

**Why full row configs rather than deltas.** Verified: `config` is replaced wholesale. A delta would silently drop earlier-layer values, which would make every candidate look like a regression on every field the author did not repeat.

**Why predictions are the only model-written field.** Everything else the paper records can be measured. Keeping the model's authorship to the one field that must exist before measurement is both smaller and more honest, and it makes `predictionPolicy` a genuine ablation switch.

**Why the store is installation-level.** The paper's own limitation section says memory is per campaign. The capability is supposed to be continual, across many campaigns and many models; a per-run file cannot be. The cost is ranking, which §5.3 pays.

**Why selection is Pareto.** DSH pays for every candidate trial. A loop that maximises score with no cost term will keep proposing expensive edits, which is the wrong objective for a tool that ships to every user.

**Why `packages/experimental/`.** Per `packages/experimental/README.md#status`, this is a complete public capability under evaluation with no product-support commitment. It may change or be withdrawn. All released-data, security, documentation, and testing obligations still apply, which is why every event, domain, and README contract is specified here rather than deferred.
