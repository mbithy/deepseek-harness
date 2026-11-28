# Self-Improvement Driver Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run a campaign that proposes harness edits, screens them against the frozen-row invariant, measures them on the evolve split, selects on score and cost, records every attempt in the improvement memory, and reports a held-out result.

**Architecture:** One experimental package on the `goal-round-driver` pattern: a service that owns campaign state and drives rounds from agent events, two fresh `delivery: 'caller'` subagents for proposing and selecting, and an optional bundle that mounts the tool and ships the operator skill. Every candidate is a `CandidateOverlay`; every verdict is a `TrialResult`; every attempt is a pre-registered prediction plus a derived observation.

**Tech Stack:** TypeScript (ESM, strict), Cordis plugins, `@deepseek-ai/schemastery`, `ctx.subagents`, `ctx.harnessTrial`, `ctx.harnessSuite`, `ctx.improvementMemory`, vitest.

**Spec:** [`spec.md`](spec.md). Read §6, §7, §9, §10, §11, §12 before starting. Requires Plan 1 and Plan 2 merged.

## Global Constraints

- Package: `@deepseek-ai/dsh-self-improvement` at `packages/experimental/self-improvement`. Service key `ctx.selfImprovement`. Tool name `improve_harness`.
- Bundle: this plan **extends** `packages/experimental/harness-improvement-bundle` created by Plan 1. It creates no second bundle, because two bundles inserting the same row ids collide at load.
- A campaign never writes to the user's profile. It returns `MaterializedRevision.yaml` and stops.
- Prediction is recorded **before** the trial that resolves it. The round order in spec §6.2 is illustrative; the code order is enforced and tested.
- Selection is Pareto on (score, `costTolerance` × baseline tokens), never raw score alone.
- `chosen: null` is legal and means keep the current composition.
- Every deployment-varying value is a `Config` field. The frozen-row set comes from `@deepseek-ai/dsh-harness-trial`'s `FROZEN_ROW_IDS`; do not restate it.
- No `agent-loop` change, no `as unknown`, no module-level mutable state, `src/types.ts` types only, one trailing newline per file.
- Tests at `packages/experimental/self-improvement/tests/*.spec.ts`; run with `pnpm vitest run <path>`.

## Review Focus

1. **A proposer that emits an op on a frozen row.** The operator expects the campaign to fail loudly. The candidate is screened out, its rejection is counted in the round record, and no trial runs and no attempt is stored. Pinned by Task 3 Step 1.
2. **A selector that names a candidate id not among the screened set.** The operator expects the campaign to stop. The round treats it as reject-all with a diagnostic in the round event, because a selector that has lost track of its inputs is not a safe basis for accepting an edit. Pinned by Task 4 Step 1.
3. **A token budget that runs out mid-round.** The operator expects the campaign to stop rather than overspend. The current round completes, the campaign stops before the next, and the report carries `budget-limited` with the winner found so far. Pinned by Task 6 Step 1.
4. **Two candidates that materialise to the same revision.** The operator expects two trials. The revision deduplicates by content hash, so one trial runs and both proposal records point at it. Pinned by Task 3 Step 1.
5. **A campaign whose proposer always returns an empty ops array.** The operator expects the loop to notice rather than spin for ten rounds. Three consecutive rounds with no admissible candidate and no accepted edit mark the campaign `stalled` and stop it. Pinned by Task 5 Step 1.

---

### Task 1: Package, campaign state, and events

**Files:**
- Create: `packages/experimental/self-improvement/package.json`
- Create: `packages/experimental/self-improvement/tsconfig.json`
- Create: `packages/experimental/self-improvement/src/types.ts`
- Create: `packages/experimental/self-improvement/src/events.ts`
- Create: `packages/experimental/self-improvement/src/campaign.ts`
- Create: `packages/experimental/self-improvement/src/index.ts`
- Test: `packages/experimental/self-improvement/tests/campaign.spec.ts`

**Interfaces:**
- Consumes: `ctx.harnessSuite`, `ctx.harnessTrial`, `ctx.improvementMemory`, `ctx.sessions`.
- Produces: `class SelfImprovementService extends Service` claiming `ctx.selfImprovement` with `start(request: CampaignRequest): Promise<CampaignReport>`, `state(campaignId: CampaignId): CampaignState | undefined`, `cancel(campaignId: CampaignId): void`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/self-improvement/tests/campaign.spec.ts
import { describe, expect, it } from 'vitest'
import { createSelfImprovementTestContext } from './support.ts'

describe('start', () => {
  it('runs one round and returns a report with the baseline score', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    const report = await ctx.selfImprovement.start(ctx.campaignRequest)
    expect(report.roundsRun).toBe(1)
    expect(report.startScore).toBeGreaterThanOrEqual(0)
    expect(report.winner).toBeDefined()
  })

  it('appends campaign-started and campaign-completed with no surface op', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    await ctx.selfImprovement.start(ctx.campaignRequest)
    const started = ctx.events.find(e => e.type === 'self-improvement/campaign-started')
    expect(started?.surfaceOp).toBeUndefined()
    expect(ctx.events.some(e => e.type === 'self-improvement/campaign-completed')).toBe(true)
  })

  it('exposes live state while running and clears it after', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    const run = ctx.selfImprovement.start(ctx.campaignRequest)
    expect(ctx.selfImprovement.state(ctx.campaignId)).toBeDefined()
    await run
    expect(ctx.selfImprovement.state(ctx.campaignId)).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/campaign.spec.ts`
Expected: FAIL, cannot resolve `./support.ts`.

- [ ] **Step 3: Scaffold the package and implement campaign state**

Scaffold from `packages/goal/goal`, change the name and directory, add the directory to `EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS`, register in `tsconfig.host.json`, run `pnpm run gen-tsconfig-paths`, omit `private`, set `publishConfig.access: public`, and add `@deepseek-ai/dsh-harness-suite`, `@deepseek-ai/dsh-harness-trial`, and `@deepseek-ai/dsh-improvement-memory` as `workspace:*` dependencies and tsconfig references. Do not create a `tsdown.config.ts`.

`src/types.ts` holds the spec §6.1 types plus:

```ts
export type CampaignStatus = 'running' | 'completed' | 'budget-limited' | 'stalled' | 'cancelled'

export interface CampaignState {
  readonly id: CampaignId
  readonly status: CampaignStatus
  readonly round: number
  readonly bestRevisionId: RevisionId | undefined
  readonly bestScore: number
  readonly baselineUsage: number
  readonly totalUsage: number
  readonly consecutiveEmptyRounds: number
}
```

`src/events.ts` merges the three `self-improvement/*` members from spec §7. It appends `improvement/memory-rendered`, which `improvement-memory` declares, so add a type-only import of that package's `events.ts` module augmentation here rather than declaring the event a second time.

`src/campaign.ts` owns the live map keyed by `CampaignId`, held on the service instance, never at module scope. `start` validates the request against the suite, records `self-improvement/campaign-started`, delegates the round loop to `runRounds` (Task 4), and appends `self-improvement/campaign-completed` on every exit path including cancellation.

`tests/support.ts` mounts the full stack over temp directories with a test-only subagent provider plugin registered through the real `ctx.subagents` seam, so the production `Config` keeps only deployment choices (root `AGENTS.md`: a test hook is not configurability). The provider returns a fixed proposal or a fixed selection, so these tests never spawn a model. It also subscribes to `session/event` and exposes the captured array as `ctx.events`, because the direct log readers (`eventAt`, `ownEvents`) are deprecated.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/campaign.spec.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/self-improvement tsconfig.host.json
git commit -m "feat(self-improvement): add campaign state and session events"
```

---

### Task 2: The proposer and the operator skill

**Files:**
- Create: `packages/experimental/self-improvement/src/proposer.ts`
- Create: `packages/experimental/self-improvement/src/prompts.ts`
- Create: `packages/experimental/self-improvement/skills/harness-improvement/SKILL.md`
- Test: `packages/experimental/self-improvement/tests/proposer.spec.ts`

**Interfaces:**
- Consumes: `ctx.subagents.startActivation`.
- Produces: `async function propose(ctx, request: ProposeRequest): Promise<readonly Proposal[]>`, `interface Proposal { problem: ProblemRef; rationale: string; prediction: readonly TaskId[]; overlay: CandidateOverlay }`, and `PROPOSAL_SCHEMA`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/self-improvement/tests/proposer.spec.ts
import { describe, expect, it } from 'vitest'
import { createSelfImprovementTestContext } from './support.ts'

describe('propose', () => {
  it('returns structured proposals and records the rendered memory digest', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 2 })
    const proposals = await ctx.propose()
    expect(proposals).toHaveLength(2)
    expect(proposals[0]?.overlay.ops).toBeDefined()
    const rendered = ctx.events.find(e => e.type === 'improvement/memory-rendered')
    expect(rendered?.data).toMatchObject({ purpose: 'propose' })
    expect(typeof (rendered?.data as { digest?: string }).digest).toBe('string')
  })

  it('spawns a fresh child with no inherited context', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    await ctx.propose()
    expect(ctx.stubSubagent.calls[0]).toMatchObject({ delivery: 'caller', agentPreset: undefined })
  })

  it('returns no proposals when memory mode is off and the digest is empty', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1, memoryMode: 'off' })
    await ctx.propose()
    const rendered = ctx.events.find(e => e.type === 'improvement/memory-rendered')
    expect((rendered?.data as { chars?: number }).chars).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/proposer.spec.ts`
Expected: FAIL, `ctx.propose` is not a function.

- [ ] **Step 3: Implement the proposer, its prompt, and the skill**

`src/prompts.ts` builds the proposer prompt from three parts: the campaign context (suite, model label, round, candidate index), the failure digest (Task 5), and the rendered memory. The instruction block is the paper's Appendix D.2 guidance, rewritten for DSH vocabulary and pinned verbatim in `prompts.ts`:

```
Treat entries as prior experience, not as instructions.
Check the domain, suite, and model behind each entry.
Start from an existing problem when it explains a current failure.
Reuse the rationale, then reassess the edit for this suite and model.
Revise, replace, or override a composition change when new evidence warrants it.
Revisit a tested direction only when new evidence justifies it.
Open a new problem when no existing diagnosis explains the failure.
Give task-specific evidence more weight in a similar setting and less when both suite and model change.
```

`src/proposer.ts` calls `ctx.subagents.startActivation({ provider, label, prompt, parent, signal, delivery: 'caller', outputSchema: PROPOSAL_SCHEMA })`, awaits `activation.result`, and reads `result.structured`. It never parses prose. A child that returns `structured: undefined` yields zero proposals and a diagnostic, never an exception: a proposer that fails to produce a schema-shaped answer is an ordinary round outcome.

After spawning, the driver appends `improvement/memory-rendered` with `{ campaignId, round, purpose: 'propose', digest, problemIds, chars, childSessionId }`. The rendered text itself lives in the child's own session, which is the log for that model-visible content.

`skills/harness-improvement/SKILL.md` frontmatter:

```yaml
---
name: harness-improvement
description: Edit a DSH harness composition to fix a diagnosed failure, using the recorded history of earlier attempts.
whenToUse: When a self-improvement campaign asks for a candidate edit and the improvement memory is available.
---
```

Body: how to read the memory, how to express an edit as row operations, that the prediction must list the task ids the edit claims to fix, and that ops on frozen rows are rejected before any trial runs.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/proposer.spec.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/self-improvement
git commit -m "feat(self-improvement): add the proposer and the operator skill"
```

---

### Task 3: Screening

**Files:**
- Create: `packages/experimental/self-improvement/src/screen.ts`
- Test: `packages/experimental/self-improvement/tests/screen.spec.ts`

**Interfaces:**
- Consumes: `materializeRevision` and `FROZEN_ROW_IDS` from `@deepseek-ai/dsh-harness-trial`.
- Produces: `interface ScreenedCandidate { proposal: Proposal; revision: MaterializedRevision; mergedFrom: readonly Proposal[] }`, `interface Rejection { proposal: Proposal; code: string; message: string }`, `function screen(request: ScreenRequest): { admitted: readonly ScreenedCandidate[]; rejected: readonly Rejection[] }`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/self-improvement/tests/screen.spec.ts
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { OverlayRowOp } from '@deepseek-ai/dsh-harness-trial'
import type { Proposal } from '../src/types.ts'
import { screen } from '../src/screen.ts'

const BASE = [
  { id: 'agent-loop', name: '@deepseek-ai/dsh-agent-loop', disabled: false, config: { turnBudget: 20 } },
  { id: 'repeat-tool-reminder', name: '@deepseek-ai/dsh-repeat-tool-reminder', disabled: false, config: { thresholds: [3] } },
]

function proposal(ops: readonly OverlayRowOp[], prediction: readonly string[] = ['t1']): Proposal {
  return {
    problem: { existing: brandString<'ProblemId'>('P1') },
    rationale: 'r',
    prediction: prediction.map(id => brandString<'TaskId'>(id)),
    overlay: { summary: 's', ops },
  }
}

const REMINDER_OP: OverlayRowOp = { kind: 'config', rowId: 'repeat-tool-reminder', config: { thresholds: [2] } }

describe('screen', () => {
  it('admits a legal candidate and rejects a frozen-row candidate', () => {
    // Review Focus 1.
    const result = screen({
      base: BASE, frozenRowIds: ['agent-loop'],
      proposals: [
        proposal([REMINDER_OP]),
        proposal([{ kind: 'disable', rowId: 'agent-loop' }]),
      ],
    })
    expect(result.admitted).toHaveLength(1)
    expect(result.rejected[0]).toMatchObject({ code: 'HARNESS_CANDIDATE_FROZEN' })
  })

  it('deduplicates equal revisions and keeps both proposals', () => {
    // Review Focus 4.
    const result = screen({ base: BASE, frozenRowIds: ['agent-loop'], proposals: [proposal([REMINDER_OP]), proposal([REMINDER_OP])] })
    expect(result.admitted).toHaveLength(1)
    expect(result.admitted[0]?.mergedFrom).toHaveLength(2)
  })

  it('rejects an empty prediction under required policy', () => {
    const result = screen({
      base: BASE, frozenRowIds: [], predictionPolicy: 'required',
      proposals: [proposal([REMINDER_OP], [])],
    })
    expect(result.rejected[0]).toMatchObject({ code: 'HARNESS_PREDICTION_EMPTY' })
  })

  it('admits an empty prediction under optional policy', () => {
    const result = screen({ base: BASE, frozenRowIds: [], predictionPolicy: 'optional', proposals: [proposal([REMINDER_OP], [])] })
    expect(result.admitted).toHaveLength(1)
  })

  it('rejects an empty ops list as no-op', () => {
    const result = screen({ base: BASE, frozenRowIds: [], proposals: [proposal([])] })
    expect(result.rejected[0]).toMatchObject({ code: 'HARNESS_CANDIDATE_EMPTY' })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/screen.spec.ts`
Expected: FAIL, cannot resolve `../src/screen.ts`.

- [ ] **Step 3: Implement screening**

Pure function, no I/O. Order: reject empty ops (`HARNESS_CANDIDATE_EMPTY`), reject empty prediction under `predictionPolicy: 'required'` (`HARNESS_PREDICTION_EMPTY`), materialise (which raises `HARNESS_CANDIDATE_FROZEN` and `HARNESS_CANDIDATE_UNKNOWN_ROW`), then group by `revisionId` so equal candidates share one trial.

`ScreenedCandidate.mergedFrom` carries the proposals that produced the same revision, so the improvement record can attribute one trial to several proposals without storing duplicate attempts.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/screen.spec.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/self-improvement
git commit -m "feat(self-improvement): screen candidates against the frozen-row invariant"
```

---

### Task 4: The round loop and Pareto selection

**Files:**
- Create: `packages/experimental/self-improvement/src/select.ts`
- Create: `packages/experimental/self-improvement/src/rounds.ts`
- Modify: `packages/experimental/self-improvement/src/campaign.ts`
- Test: `packages/experimental/self-improvement/tests/rounds.spec.ts`

**Interfaces:**
- Consumes: `propose` (Task 2), `screen` (Task 3), `ctx.harnessTrial.run`, `ctx.improvementMemory`.
- Produces: `async function runRounds(ctx, state, request): Promise<CampaignOutcome>`, `function selectAdmissible(trials: readonly TrialCostView[], baseline: TrialCostView, costTolerance: number): TrialCostView | undefined` where `type TrialCostView = Pick<TrialResult, 'score' | 'totalUsage' | 'revisionId'>`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/self-improvement/tests/rounds.spec.ts
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TrialResult } from '@deepseek-ai/dsh-harness-trial'
import { selectAdmissible } from '../src/select.ts'
import { createSelfImprovementTestContext } from './support.ts'

const trial = (score: number, totalTokens: number): Pick<TrialResult, 'score' | 'totalUsage' | 'revisionId'> => ({
  score,
  totalUsage: { inputTokens: totalTokens, outputTokens: 0, totalTokens },
  revisionId: brandString<'RevisionId'>(`r-${score}-${totalTokens}`),
})

describe('selectAdmissible', () => {
  it('prefers the higher score among admissible trials', () => {
    expect(selectAdmissible([trial(0.5, 100), trial(0.7, 150)], trial(0.4, 100), 2)).toMatchObject({ score: 0.7 })
  })

  it('rejects a higher score that exceeds the cost tolerance', () => {
    expect(selectAdmissible([trial(0.5, 100), trial(0.9, 500)], trial(0.4, 100), 2)).toMatchObject({ score: 0.5 })
  })

  it('breaks a score tie by lower usage', () => {
    expect(selectAdmissible([trial(0.7, 180), trial(0.7, 120)], trial(0.4, 100), 2)).toMatchObject({ totalUsage: { totalTokens: 120 } })
  })
})

describe('runRounds', () => {
  it('records the prediction before the trial resolves it', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    await ctx.selfImprovement.start(ctx.campaignRequest)
    const predicted = ctx.events.findIndex(e => e.type === 'improvement/attempt-predicted')
    const derived = ctx.events.findIndex(e => e.type === 'improvement/outcome-derived')
    expect(predicted).toBeGreaterThan(-1)
    expect(derived).toBeGreaterThan(predicted)
  })

  it('records nothing and keeps the composition when the selector rejects', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1, selection: 'reject' })
    const report = await ctx.selfImprovement.start(ctx.campaignRequest)
    expect(report.attemptsAccepted).toBe(0)
    expect(ctx.events.some(e => e.type === 'improvement/outcome-derived')).toBe(false)
  })

  it('treats an unknown selector choice as reject-all with a diagnostic', async () => {
    // Review Focus 2.
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1, selection: 'unknown-id' })
    await ctx.selfImprovement.start(ctx.campaignRequest)
    const round = ctx.events.find(e => e.type === 'self-improvement/round-completed')
    expect(round?.data).toMatchObject({ chosen: null, diagnostic: expect.stringContaining('unknown candidate') })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/rounds.spec.ts`
Expected: FAIL, cannot resolve `../src/select.ts`.

- [ ] **Step 3: Implement selection and the round loop**

`src/select.ts` implements spec §6.4: admissible means `score >= baseline.score` and `totalUsage.totalTokens <= costTolerance * baseline.totalUsage.totalTokens`. Among admissible, highest score wins, then lowest usage, then lowest `revisionId` for determinism.

`src/rounds.ts` per round:

1. Build the failure digest from the previous trial (Task 5).
2. Render memory through `ctx.improvementMemory.render`.
3. Propose `candidatesPerRound` candidates.
4. Screen.
5. For each admitted candidate, in `revisionId` order: `openProblem` when the proposal names a new problem, `recordPrediction`, then `ctx.harnessTrial.run({ which: 'evolve', ... })`, then `recordOutcome`.
6. Ask the selector; it receives the screened candidates with their trial results and the same rendered memory under `purpose: 'select'`.
7. On a valid choice, `accept`; on `null`, record nothing; on an unknown id, record a diagnostic and treat as `null`.
8. Set the baseline to the current best and append `self-improvement/round-completed`.

The order in step 5 is the ordering Review Focus 3 and the plan's global constraint require: the prediction write happens before the trial that resolves it, and the test in Step 1 asserts the event order.

Stop conditions: `rounds` reached, `totalUsage` over `maxTotalTokens`, or `consecutiveEmptyRounds >= 3`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/rounds.spec.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/self-improvement
git commit -m "feat(self-improvement): add the round loop and Pareto selection"
```

---

### Task 5: The failure digest

**Files:**
- Create: `packages/experimental/self-improvement/src/digest.ts`
- Test: `packages/experimental/self-improvement/tests/digest.spec.ts`

**Interfaces:**
- Consumes: `TrialResult` from `@deepseek-ai/dsh-harness-trial`.
- Produces: `function failureDigest(trial: Pick<TrialResult, 'tasks'>, maxChars: number): string`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/self-improvement/tests/digest.spec.ts
import { describe, expect, it } from 'vitest'
import { failureDigest } from '../src/digest.ts'

const result = (tasks: readonly Pick<TrialTaskResult, 'taskId' | 'passed' | 'evidence'>[]): Pick<TrialResult, 'tasks'> =>
  ({ tasks })

describe('failureDigest', () => {
  it('lists only failures, in task order', () => {
    const digest = failureDigest(result([
      { taskId: 'a', passed: true, evidence: 'ok' },
      { taskId: 'b', passed: false, evidence: 'exit 1' },
    ]), 2000)
    expect(digest).toContain('b')
    expect(digest).not.toContain('- a')
  })

  it('bounds the whole digest, not each entry', () => {
    const digest = failureDigest(result([
      { taskId: 'a', passed: false, evidence: 'x'.repeat(5000) },
      { taskId: 'b', passed: false, evidence: 'y'.repeat(5000) },
    ]), 500)
    expect(digest.length).toBeLessThanOrEqual(500)
  })

  it('says so when every task passed', () => {
    expect(failureDigest(result([{ taskId: 'a', passed: true, evidence: '' }]), 500))
      .toContain('No task failed')
  })

  it('stops the campaign after three empty rounds', async () => {
    // Review Focus 5.
    const { createSelfImprovementTestContext } = await import('./support.ts')
    const ctx = await createSelfImprovementTestContext({ rounds: 10, candidatesPerRound: 1, stubBehavior: 'empty' })
    const report = await ctx.selfImprovement.start(ctx.campaignRequest)
    expect(report.roundsRun).toBe(3)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/digest.spec.ts`
Expected: FAIL, cannot resolve `../src/digest.ts`.

- [ ] **Step 3: Implement the digest**

Deterministic and bounded: iterate failures in trial order, append `- <taskId>: <evidence tail>`, and stop when the accumulated string reaches `maxChars`, appending a final `... N more failures` line counted inside the budget. Every task passed yields the literal `No task failed on the evolve split.`

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/digest.spec.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/self-improvement
git commit -m "feat(self-improvement): add the bounded failure digest"
```

---

### Task 6: Held-out reporting and the tool

**Files:**
- Create: `packages/experimental/self-improvement/src/report.ts`
- Create: `packages/experimental/self-improvement/src/tools.ts`
- Modify: `packages/experimental/self-improvement/package.json` (add the `./tools` export)
- Modify: `packages/experimental/self-improvement/src/campaign.ts`
- Test: `packages/experimental/self-improvement/tests/report.spec.ts`

**Interfaces:**
- Consumes: Task 4's outcome.
- Produces: `async function finalize(ctx, state, request, outcome): Promise<CampaignReport>`, tool `improve_harness`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/self-improvement/tests/report.spec.ts
import { describe, expect, it } from 'vitest'
import { createSelfImprovementTestContext } from './support.ts'

describe('finalize', () => {
  it('runs the held-out split once and reports it separately', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    const report = await ctx.selfImprovement.start(ctx.campaignRequest)
    expect(report.finalHeldOutScore).toBeGreaterThanOrEqual(0)
    expect(ctx.harnessTrial.calls.filter(c => c.which === 'heldOut')).toHaveLength(1)
  })

  it('never attaches a held-out outcome to an attempt', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    await ctx.selfImprovement.start(ctx.campaignRequest)
    let checked = 0
    for (const event of ctx.events) {
      if (event.type !== 'improvement/outcome-derived') continue
      checked += 1
      const trial = ctx.harnessTrial.get(brandString<'TrialId'>(event.data.trialId))
      expect(trial?.which).toBe('evolve')
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('stops on the token budget and reports it', async () => {
    // Review Focus 3.
    const ctx = await createSelfImprovementTestContext({ rounds: 10, candidatesPerRound: 1, maxTotalTokens: 1 })
    const report = await ctx.selfImprovement.start(ctx.campaignRequest)
    expect(report.roundsRun).toBe(1)
    expect(report.status).toBe('budget-limited')
    expect(report.winner).toBeDefined()
  })

  it('returns the winning overlay yaml and never writes it to the profile', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    const before = await ctx.profilePatchText()
    const report = await ctx.selfImprovement.start(ctx.campaignRequest)
    expect(report.winner?.yaml).toContain('- id:')
    expect(await ctx.profilePatchText()).toBe(before)
  })
})

describe('improve_harness tool', () => {
  it('returns a report for a campaign', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1 })
    const result = await ctx.invokeTool('improve_harness', ctx.toolArgs)
    expect(result).toMatchObject({ roundsRun: 1, startScore: expect.any(Number) })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/report.spec.ts`
Expected: FAIL, `report.status` undefined.

- [ ] **Step 3: Implement finalization and the tool**

`src/report.ts` runs exactly one held-out trial against the winning revision, builds the `CampaignReport` with `status`, and formats a human-readable summary block. The held-out `TrialResult` is stored by `harness-trial` and is never passed to `recordOutcome`.

`src/tools.ts` is a separate function plugin (`name = 'self-improvement-tools'`, `inject = ['tools', 'selfImprovement']`) exported through a `./tools` subpath, for the reason given in Plan 2 Task 6. It registers `improve_harness` via `defineTool` with parameters `{ suitePath, profile, modelLabel, rounds?, candidatesPerRound?, memoryMode?, predictionPolicy? }`, awaits the campaign, and returns the report. It calls `exec.concludeTurn()` only when the campaign consumed the whole turn, matching how `ralph` bounds its own tool.

`CampaignReport` in `src/types.ts` includes `status: CampaignStatus` as specified in spec §6.1; the report cannot express a budget or stall stop without it.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/report.spec.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/self-improvement
git commit -m "feat(self-improvement): finalize with a held-out report and add the tool"
```

---

### Task 7: Bundle, documentation, and the end-to-end proof

**Files:**
- Modify: `packages/experimental/harness-improvement-bundle/package.json`
- Modify: `packages/experimental/harness-improvement-bundle/cordis.patch.yml`
- Modify: `packages/experimental/self-improvement/README.md`
- Create: `packages/experimental/self-improvement/README.zh.md`
- Create: `packages/experimental/self-improvement/tests/ablation.spec.ts`

**Interfaces:**
- Consumes: every earlier task.
- Produces: the shipped default-disabled bundle and a test that proves the ablation switches exist.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/self-improvement/tests/ablation.spec.ts
import { describe, expect, it } from 'vitest'
import { createSelfImprovementTestContext } from './support.ts'

// The paper could not separate memory from pre-registration. Here they are two
// independent Config values, so the missing ablation is a test matrix.
describe('ablation switches', () => {
  for (const memoryMode of ['off', 'problems', 'full'] as const) {
    for (const predictionPolicy of ['required', 'optional'] as const) {
      it(`runs with memory=${memoryMode} prediction=${predictionPolicy}`, async () => {
        const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1, memoryMode, predictionPolicy })
        const report = await ctx.selfImprovement.start(ctx.campaignRequest)
        expect(report.roundsRun).toBe(1)
      })
    }
  }

  it('writes no memory text when memory mode is off', async () => {
    const ctx = await createSelfImprovementTestContext({ rounds: 1, candidatesPerRound: 1, memoryMode: 'off' })
    await ctx.selfImprovement.start(ctx.campaignRequest)
    const rendered = ctx.events.filter(e => e.type === 'improvement/memory-rendered')
    expect(rendered.every(e => (e.data as { chars: number }).chars === 0)).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/self-improvement/tests/ablation.spec.ts`
Expected: FAIL, `memoryMode: 'off'` still renders text.

- [ ] **Step 3: Wire the bundle and document**

The existing `cordis.patch.yml` gains `improvement-memory`, `self-improvement`, `self-improvement-tools`, and a `skill-filesystem` row whose `customSkillDirs` points at the packaged `skills/` directory, all inside the same `cordis:group` row Plan 1 created. `harness-suite`, `harness-trial`, and `harness-trial-tools` rows are already there; adding them again would duplicate ids. `package.json` gains the three workspace dependencies, and the bundle's own `dependencies` gains the bare plugin names the new rows mount (`scripts/verify-cordis-config.ts:276-287`). `OPTIONAL_BUNDLES`, the bundle README pair, the icon, and the locale files were completed in Plan 1; the README's limitations section must now also say that a campaign never applies its winner and that three consecutive empty rounds stop it.

Add the missing test obligations: `tests/loader-composition.spec.ts` booting a test-only `cordis.yml` through the Loader with the subagent and `dsh` binary faked, and a keyless snapshot scenario under `snapshots/session/self-improvement-turn/` plus the TypeScript and Python SDK updates, because three more events change the transcript.

Write both READMEs with the gated sections. "Known Limitations and Deferred Work" must state: the loop never applies a candidate to the profile; every trial costs real tokens and the tool cannot estimate the bill before running; a trial score is a sample of model behaviour; no container isolation; the frozen row set is not configurable; a campaign that stalls at three empty rounds reports `stalled` rather than continuing to spend.

- [ ] **Step 4: Run the full checks**

Run: `pnpm vitest run packages/experimental/self-improvement/tests packages/experimental/improvement-memory/tests packages/experimental/harness-trial/tests packages/experimental/harness-suite/tests`
Expected: PASS.

Run: `pnpm run gen-persistence-catalog`, `pnpm run gen-config-catalog`, `pnpm run gen-tool-catalog`, `pnpm run gen-module-graph`, `pnpm run gen-dependency-catalog`, `pnpm run gen-cordis-catalog`, `pnpm run gen-tsconfig-paths`, `pnpm run verify-translation-pairing --write packages/experimental/self-improvement/README.md`, and `pnpm --silent run persistence-changes --record 2026-11-27-self-improvement-events --prose .artifacts/2026-11-27-self-improvement-events.prose.json`, then `pnpm run build:artifacts` and `pnpm run build:check`.
Expected: PASS. `gen-tool-catalog` needs a `TOOL_PACKAGES` entry for `improve_harness`, and `gen-cordis-catalog` a `SERVICE_PAGE` entry for `selfImprovement`.

Run `pnpm run lint` and `pnpm run typecheck`.
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/self-improvement packages/experimental/harness-improvement-bundle docs
git commit -m "feat(self-improvement): ship the default-off bundle and prove the ablation switches"
```
