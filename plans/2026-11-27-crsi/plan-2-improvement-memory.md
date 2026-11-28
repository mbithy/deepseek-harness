# Improvement Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give DSH a durable, installation-level record of harness problems and the attempts made against them, where the optimiser writes only the pre-registered prediction and everything observed is derived.

**Architecture:** One experimental package with a `improvement_memory` storage domain, four log-only session events, an optional client projection, and a bounded relevance-ranked renderer that produces the text a proposer or selector prompt receives. The store refuses an observed outcome for an attempt whose prediction was never recorded, which is what makes the paper's unverified self-report impossible here.

**Tech Stack:** TypeScript (ESM, strict), Cordis plugins, `@deepseek-ai/schemastery` for `Config`, `zod` for domain records, vitest.

**Spec:** [`spec.md`](spec.md). Read §5, §7, §8, §10, §11, §12 before starting.

## Global Constraints

- Package: `@deepseek-ai/dsh-improvement-memory` at `packages/experimental/improvement-memory`. Service key `ctx.improvementMemory`. Tool name `improvement_memory`.
- Storage domain name `improvement_memory`, version `1`, layout `single`, tables `problems`, `attempts`, `aliases`.
- The `ObservedOutcome` is always derived. No code path accepts `fixed`, `missed`, `passed`, `total`, or `score` from a caller.
- `recordOutcome` refuses a `which: 'heldOut'` view (`HARNESS_OUTCOME_HELDOUT`), an attempt with no prediction (`HARNESS_OUTCOME_UNPREDICTED`), a second outcome for one attempt (`HARNESS_OUTCOME_DUPLICATE`), and a prediction naming a task absent from the view (`HARNESS_PREDICTION_UNRESOLVED`).
- Every deployment-varying value is a `Config` field. Ranking weights in spec §5.3 are a fixed formula, not config, because two installs must rank identically.
- No `agent-loop` change, no `as unknown`, no module-level mutable state, `src/types.ts` types only, one trailing newline per file.
- Session events are log-only: no `surfaceOp`, no `@messageProjection`. `SESSION_FORMAT_VERSION` stays 4.
- Tests at `packages/experimental/improvement-memory/tests/*.spec.ts`; run with `pnpm vitest run <path>`.

## Review Focus

1. **A second trial outcome offered for one attempt.** The operator expects the newer result to replace the older. The store refuses it with `HARNESS_OUTCOME_DUPLICATE`, because replacing an observation would let a loop hide a regression by retrying. Pinned by Task 3 Step 1.
2. **A held-out trial view passed to `recordOutcome`.** The operator expects it to be stored like any other. The store refuses with `HARNESS_OUTCOME_HELDOUT`, which is spec §10 invariant 3. Pinned by Task 3 Step 1.
3. **`mode: 'problems'` with an attempt that has outcomes.** The operator expects the outcomes to be visible. The mode renders problem names only, with no attempt block at all. Pinned by Task 5 Step 1.
4. **One problem whose rendered text alone exceeds `maxChars`.** The operator expects it to be dropped like any other over-budget entry. Dropping the only relevant entry makes the memory useless, so the renderer emits that problem's header line and stops. Pinned by Task 5 Step 1.
5. **Two problem names differing only by trailing whitespace.** The operator expects them to merge. The store deduplicates on exact `name` and requires an explicit `mergeProblems` call, so these stay distinct and both are rendered. Pinned by Task 1 Step 1.

---

### Task 1: Create the package, the domain, and problem opening

**Files:**
- Create: `packages/experimental/improvement-memory/package.json`
- Create: `packages/experimental/improvement-memory/tsconfig.json`
- Create: `packages/experimental/improvement-memory/src/types.ts`
- Create: `packages/experimental/improvement-memory/src/spec.ts`
- Create: `packages/experimental/improvement-memory/src/service.ts`
- Create: `packages/experimental/improvement-memory/src/index.ts`
- Test: `packages/experimental/improvement-memory/tests/problems.spec.ts`

**Interfaces:**
- Consumes: `@deepseek-ai/dsh-storage-domain` (`ctx.storageDomain`), `@deepseek-ai/dsh-session-projections`.
- Produces: `class ImprovementMemoryService extends Service` claiming `ctx.improvementMemory` with `openProblem(request: OpenProblemRequest): Promise<Problem>`, `mergeProblems(into: ProblemId, from: readonly ProblemId[], alias: string): Promise<Problem>`, `problem(id: ProblemId): Problem | undefined`, `attempt(id: AttemptId): Attempt | undefined`, `resolveAlias(alias: string): ProblemId | undefined`, `attempts(problemId: ProblemId): readonly Attempt[]`, and `render(request: RenderRequest): RenderedMemory`. Declare the `Config` interface here with exactly `maxRenderChars: number` (default `12000`) and `recentDays: number` (default `30`), each with a schemastery schema and a comment stating why it varies by deployment.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/improvement-memory/tests/problems.spec.ts
import { describe, expect, it } from 'vitest'
import { createImprovementMemoryTestContext } from './support.ts'

describe('openProblem', () => {
  it('opens two problems with distinct ids', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const a = await ctx.improvementMemory.openProblem({ name: 'premature completion', componentRowIds: ['agent-loop'], campaignId: undefined })
    const b = await ctx.improvementMemory.openProblem({ name: 'unparsed tool call', componentRowIds: ['agent-loop'], campaignId: undefined })
    expect(a.id).not.toBe(b.id)
    expect(ctx.improvementMemory.problem(a.id)?.attemptIds).toEqual([])
  })

  it('keeps names differing only by trailing whitespace distinct', async () => {
    // Review Focus 5: dedupe is exact; merging is an explicit call.
    const ctx = await createImprovementMemoryTestContext()
    const a = await ctx.improvementMemory.openProblem({ name: 'premature completion', componentRowIds: [], campaignId: undefined })
    const b = await ctx.improvementMemory.openProblem({ name: 'premature completion ', componentRowIds: [], campaignId: undefined })
    expect(a.id).not.toBe(b.id)
  })

  it('persists across a reopen of the domain', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const opened = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    await ctx.restart()
    expect(ctx.improvementMemory.problem(opened.id)?.name).toBe('p')
  })
})

describe('mergeProblems', () => {
  it('moves attempts and records an alias', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const keep = await ctx.improvementMemory.openProblem({ name: 'keep', componentRowIds: [], campaignId: undefined })
    const fold = await ctx.improvementMemory.openProblem({ name: 'fold', componentRowIds: [], campaignId: undefined })
    const merged = await ctx.improvementMemory.mergeProblems(keep.id, [fold.id], 'fold')
    expect(ctx.improvementMemory.problem(fold.id)).toBeUndefined()
    expect(ctx.improvementMemory.resolveAlias('fold')).toBe(keep.id)
    expect(merged.id).toBe(keep.id)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/problems.spec.ts`
Expected: FAIL, cannot resolve `./support.ts`.

- [ ] **Step 3: Scaffold the package and implement problem storage**

Scaffold from `packages/goal/goal` (package.json, tsconfig) with the name and directory changed, add the directory to `EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS`, register the package in `tsconfig.host.json`, and run `pnpm run gen-tsconfig-paths`. Omit `private` and set `publishConfig.access: public`. Do not create a `tsdown.config.ts`.

`src/types.ts` holds the spec §5.1 types only. Add one more there:

```ts
export interface AliasRecord { readonly into: ProblemId; readonly at: number }
```

`src/spec.ts`:

```ts
export const improvementMemorySpec = defineDomain({
  name: 'improvement_memory',
  version: 1,
  layout: 'single',
  tables: {
    problems: domainTable<ProblemId, Problem>(zodProblem),
    attempts: domainTable<AttemptId, Attempt>(zodAttempt),
    aliases: domainTable<string, AliasRecord>(zodAlias),
  },
})
```

`src/service.ts` opens the domain in `[Service.init]`, holds the three table handles privately, and closes through `ctx.effect`. `openProblem` mints `ProblemId` with `brandString`, writes the record, and appends `improvement/problem-opened` to the requesting agent's session. `mergeProblems` moves attempt ids, rewrites each attempt's `problemId`, writes the alias, deletes the folded problem.

`src/index.ts` default-exports the service class and merges `interface Context { improvementMemory: ImprovementMemoryService }`.

`tests/support.ts` mounts a bare Cordis context with a temp-directory `storage` + `storage-json` + `storage-domain` stack and a `session` service, exposes `restart()` to dispose and remount the plugin over the same directory, and subscribes to `session/event` to expose the captured array as `ctx.events` because the direct log readers (`eventAt`, `ownEvents`) are deprecated.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/problems.spec.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/improvement-memory tsconfig.host.json
git commit -m "feat(improvement-memory): add the store and problem records"
```

---

### Task 2: Pre-registration

**Files:**
- Create: `packages/experimental/improvement-memory/src/events.ts`
- Create: `packages/experimental/improvement-memory/src/predict.ts`
- Modify: `packages/experimental/improvement-memory/src/service.ts`
- Test: `packages/experimental/improvement-memory/tests/predict.spec.ts`

**Interfaces:**
- Consumes: `openProblem` (Task 1).
- Produces: `recordPrediction(request: RecordPredictionRequest): Promise<Attempt>`, and the `improvement/problem-opened` plus `improvement/attempt-predicted` events.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/improvement-memory/tests/predict.spec.ts
import { describe, expect, it } from 'vitest'
import { createImprovementMemoryTestContext } from './support.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

describe('recordPrediction', () => {
  it('stores an attempt with an empty observation', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const problem = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    const attempt = await ctx.improvementMemory.recordPrediction({
      problemId: problem.id,
      rationale: 'the gate needs a feasibility check',
      overlay: { summary: 'add a check', ops: [] },
      revisionId: brandString<'RevisionId'>('r1'),
      prediction: [brandString<'TaskId'>('t1')],
      provenance: { campaignId: undefined, round: 2, suiteId: brandString<'SuiteId'>('s'), modelLabel: 'm', profile: 'headless' },
    })
    expect(attempt.observed).toBeUndefined()
    expect(ctx.improvementMemory.attempt(attempt.id)?.prediction.taskIds).toHaveLength(1)
  })

  it('links the attempt to its problem', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const problem = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    const attempt = await ctx.improvementMemory.recordPrediction(ctx.predictionFor(problem.id))
    expect(ctx.improvementMemory.problem(problem.id)?.attemptIds).toContain(attempt.id)
  })

  it('appends attempt-predicted with the task ids and no surface op', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const problem = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    await ctx.improvementMemory.recordPrediction(ctx.predictionFor(problem.id))
    const event = ctx.events.find(e => e.type === 'improvement/attempt-predicted')
    expect(event?.surfaceOp).toBeUndefined()
    expect(event?.data).toMatchObject({ taskIds: ['t1'], round: 0 })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/predict.spec.ts`
Expected: FAIL, `recordPrediction` is not a function.

- [ ] **Step 3: Implement the events and the prediction write**

`src/events.ts` merges **all five** `improvement/*` members from spec §7 into `SessionEventMap`, each with JSDoc saying it is log-only and durable: `problem-opened`, `attempt-predicted`, `outcome-derived`, `attempt-accepted`, and `memory-rendered`. This package owns the augmentation for all five even though only the first four are appended here; the driver appends `memory-rendered` and imports this module type-only, because an event type discovered at a call site is how one ends up missing from `KNOWN_SESSION_EVENT_TYPES`.

`src/predict.ts` mints the `AttemptId`, stamps `recordedAt` from the clock, writes the record, appends `improvement/attempt-predicted` **after** the record write succeeds (publish at the commit point), and returns the attempt. It refuses an unknown `problemId` with `HARNESS_PROBLEM_UNKNOWN`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/predict.spec.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/improvement-memory
git commit -m "feat(improvement-memory): record pre-registered predictions"
```

---

### Task 3: Derived observations and their refusals

**Files:**
- Create: `packages/experimental/improvement-memory/src/observe.ts`
- Modify: `packages/experimental/improvement-memory/src/service.ts`
- Test: `packages/experimental/improvement-memory/tests/observe.spec.ts`

**Interfaces:**
- Consumes: `recordPrediction` (Task 2), `TrialOutcomeView` (spec §5.2).
- Produces: `recordOutcome(request: RecordOutcomeRequest): Promise<Attempt>`, and the `improvement/outcome-derived` event.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/improvement-memory/tests/observe.spec.ts
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createImprovementMemoryTestContext } from './support.ts'

const view = (over: Partial<{ which: 'evolve' | 'heldOut'; passed: boolean[] }> = {}) => ({
  trialId: 'trial-1',
  which: over.which ?? ('evolve' as const),
  tasks: (over.passed ?? [true, false]).map((passed, index) => ({ taskId: brandString<'TaskId'>(`t${index + 1}`), passed })),
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
})

describe('recordOutcome', () => {
  it('derives fixed and missed from the view', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const problem = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    const attempt = await ctx.improvementMemory.recordPrediction(ctx.predictionFor(problem.id, ['t1', 't2']))
    const observed = await ctx.improvementMemory.recordOutcome({ attemptId: attempt.id, view: view() })
    expect(observed.observed).toMatchObject({ fixed: ['t1'], missed: ['t2'], passed: 1, total: 2, score: 0.5 })
  })

  it('refuses a held-out view', async () => {
    // Review Focus 2.
    const ctx = await createImprovementMemoryTestContext()
    const problem = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    const attempt = await ctx.improvementMemory.recordPrediction(ctx.predictionFor(problem.id))
    await expect(ctx.improvementMemory.recordOutcome({ attemptId: attempt.id, view: view({ which: 'heldOut' }) }))
      .rejects.toThrow(/HARNESS_OUTCOME_HELDOUT/)
  })

  it('refuses a second outcome for one attempt', async () => {
    // Review Focus 1.
    const ctx = await createImprovementMemoryTestContext()
    const problem = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    const attempt = await ctx.improvementMemory.recordPrediction(ctx.predictionFor(problem.id))
    await ctx.improvementMemory.recordOutcome({ attemptId: attempt.id, view: view() })
    await expect(ctx.improvementMemory.recordOutcome({ attemptId: attempt.id, view: view() }))
      .rejects.toThrow(/HARNESS_OUTCOME_DUPLICATE/)
  })

  it('refuses a prediction naming a task absent from the view', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const problem = await ctx.improvementMemory.openProblem({ name: 'p', componentRowIds: [], campaignId: undefined })
    const attempt = await ctx.improvementMemory.recordPrediction(ctx.predictionFor(problem.id, ['t1', 'absent']))
    await expect(ctx.improvementMemory.recordOutcome({ attemptId: attempt.id, view: view() }))
      .rejects.toThrow(/HARNESS_PREDICTION_UNRESOLVED/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/observe.spec.ts`
Expected: FAIL, `recordOutcome` is not a function.

- [ ] **Step 3: Implement derivation**

`src/observe.ts` contains one exported pure function and one write path:

```ts
export function deriveOutcome(
  prediction: Prediction,
  view: TrialOutcomeView,
): ObservedOutcome
```

It throws `HarnessError` `HARNESS_OUTCOME_HELDOUT` when `view.which === 'heldOut'`, and `HARNESS_PREDICTION_UNRESOLVED` listing every predicted id with no matching task. `fixed`, `missed`, `passed`, `total`, `score`, and `usage` all come from the view.

`recordOutcome` refuses an attempt that already has `observed` (`HARNESS_OUTCOME_DUPLICATE`) or has no prediction (`HARNESS_OUTCOME_UNPREDICTED`), then writes and appends `improvement/outcome-derived`. `HARNESS_OUTCOME_UNPREDICTED` is unreachable through the service because `Attempt` always carries a prediction, so it is a defence for a record loaded from a future or hand-edited domain. Cover it with a direct store-level test rather than through the public API.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/observe.spec.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/improvement-memory
git commit -m "feat(improvement-memory): derive observations from a trial view"
```

---

### Task 4: Acceptance, supersession, and resolution

**Files:**
- Modify: `packages/experimental/improvement-memory/src/service.ts`
- Create: `packages/experimental/improvement-memory/tests/lifecycle.spec.ts`

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces: `accept(attemptId: AttemptId, round: number): Promise<Attempt>`, `supersede(from: AttemptId, by: AttemptId): Promise<Attempt>`, and the `improvement/attempt-accepted` event.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/improvement-memory/tests/lifecycle.spec.ts
import { describe, expect, it } from 'vitest'
import { createImprovementMemoryTestContext } from './support.ts'

describe('lifecycle', () => {
  it('accepts an attempt and keeps its observation', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const { attempt } = await ctx.predictedAndObserved()
    const accepted = await ctx.improvementMemory.accept(attempt.id, 3)
    expect(accepted.accepted).toBe(true)
    expect(accepted.observed).toBeDefined()
    expect(ctx.events.find(e => e.type === 'improvement/attempt-accepted')?.data)
      .toMatchObject({ round: 3 })
  })

  it('keeps a superseded attempt and its unresolved prediction', async () => {
    // Spec §4 of the assessment: the paper's P8 record survives the harness changing under it.
    const ctx = await createImprovementMemoryTestContext()
    const first = await ctx.predictedAndObserved()
    const second = await ctx.predictedAndObserved()
    await ctx.improvementMemory.supersede(first.attempt.id, second.attempt.id)
    expect(ctx.improvementMemory.attempt(first.attempt.id)?.supersededBy).toBe(second.attempt.id)
    expect(ctx.improvementMemory.attempt(first.attempt.id)?.observed).toBeDefined()
  })

  it('resolves a problem with the attempt that fixed every predicted task', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const { attempt, problemId } = await ctx.predictedAndObserved({ passed: [true] })
    const resolved = await ctx.improvementMemory.accept(attempt.id, 1)
    expect(resolved.problemId).toBe(problemId)
    expect(ctx.improvementMemory.problem(problemId)?.resolvedBy).toBe(attempt.id)
  })

  it('does not resolve a problem whose predicted tasks include a miss', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const { attempt, problemId } = await ctx.predictedAndObserved({ passed: [true, false] })
    await ctx.improvementMemory.accept(attempt.id, 1)
    expect(ctx.improvementMemory.problem(problemId)?.resolvedBy).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/lifecycle.spec.ts`
Expected: FAIL, `accept` is not a function.

- [ ] **Step 3: Implement the lifecycle operations**

`accept` sets `accepted: true`, sets `problem.resolvedBy` when `observed.missed` is empty **and** the attempt has an observation, and appends `improvement/attempt-accepted`. `supersede` writes `supersededBy` on the earlier attempt and touches nothing else: the earlier attempt keeps its overlay, prediction, and observation. That is the deliberate departure from a mutable record.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/lifecycle.spec.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/improvement-memory
git commit -m "feat(improvement-memory): accept, supersede, and resolve"
```

---

### Task 5: Ranked, bounded rendering

**Files:**
- Create: `packages/experimental/improvement-memory/src/render.ts`
- Modify: `packages/experimental/improvement-memory/src/service.ts`
- Test: `packages/experimental/improvement-memory/tests/render.spec.ts`

**Interfaces:**
- Consumes: Tasks 1 to 4.
- Produces: `render(request: RenderRequest): RenderedMemory`, and the exported pure `problemRelevance(problem: Problem, attempts: readonly Attempt[], request: RenderRequest, now: number): number`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/improvement-memory/tests/render.spec.ts
import { describe, expect, it } from 'vitest'
import { createImprovementMemoryTestContext } from './support.ts'

describe('render', () => {
  it('renders nothing in mode off but still reports a digest', async () => {
    const ctx = await createImprovementMemoryTestContext()
    await ctx.predictedAndObserved()
    const rendered = ctx.improvementMemory.render(ctx.renderRequest({ mode: 'off' }))
    expect(rendered.text).toBe('')
    expect(rendered.digest).toHaveLength(64)
  })

  it('renders problem names without attempts in mode problems', async () => {
    // Review Focus 3.
    const ctx = await createImprovementMemoryTestContext()
    await ctx.predictedAndObserved()
    const rendered = ctx.improvementMemory.render(ctx.renderRequest({ mode: 'problems' }))
    expect(rendered.text).toContain('premature completion')
    expect(rendered.text).not.toContain('rationale')
  })

  it('ranks a same-row same-suite problem above an unrelated one', async () => {
    const ctx = await createImprovementMemoryTestContext()
    await ctx.predictedAndObserved({ name: 'related', componentRowIds: ['agent-loop'], suiteId: 's' })
    await ctx.predictedAndObserved({ name: 'unrelated', componentRowIds: ['web-fetch'], suiteId: 'other' })
    const rendered = ctx.improvementMemory.render(ctx.renderRequest({ mode: 'full', componentRowIds: ['agent-loop'], suiteId: 's' }))
    expect(rendered.text.indexOf('related')).toBeLessThan(rendered.text.indexOf('unrelated'))
    expect(rendered.problemIds[0]).toBe(ctx.ids.related)
  })

  it('emits only the header when the top problem alone exceeds the cap', async () => {
    // Review Focus 4.
    const ctx = await createImprovementMemoryTestContext()
    await ctx.predictedAndObserved({ attemptedLongRationale: true })
    const rendered = ctx.improvementMemory.render(ctx.renderRequest({ mode: 'full', maxChars: 80 }))
    expect(rendered.text.length).toBeLessThan(200)
    expect(rendered.text).toContain('premature completion')
    expect(rendered.omitted).toBeGreaterThan(0)
  })

  it('is independent of insertion order', async () => {
    const one = await createImprovementMemoryTestContext()
    await one.predictedAndObserved({ name: 'a', componentRowIds: ['x'], suiteId: 's' })
    await one.predictedAndObserved({ name: 'b', componentRowIds: ['x'], suiteId: 's' })
    const two = await createImprovementMemoryTestContext()
    await two.predictedAndObserved({ name: 'b', componentRowIds: ['x'], suiteId: 's' })
    await two.predictedAndObserved({ name: 'a', componentRowIds: ['x'], suiteId: 's' })
    expect(one.improvementMemory.render(one.renderRequest({ mode: 'full', componentRowIds: ['x'], suiteId: 's' })).problemIds)
      .toEqual(two.improvementMemory.render(two.renderRequest({ mode: 'full', componentRowIds: ['x'], suiteId: 's' })).problemIds)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/render.spec.ts`
Expected: FAIL, `render` is not a function.

- [ ] **Step 3: Implement ranking and rendering**

`src/render.ts` implements spec §5.3 exactly: weights 3/2/1/2 for component, suite, model, and unresolved prediction, plus `floor(1 / (1 + daysSinceLastAttempt))`. Sort by relevance descending then `id` ascending; both are needed for order independence.

Rendering shape:

```
## Harness problems (3 of 11 shown)

### P4 premature completion
- attempts: 2 (1 accepted)
- r2 on tb4-mini / deepseek-v4  rationale: ...
  predicted: a, b
  fixed: a   missed: b
  ops: config(agent-loop.turnBudget=12)
```

`mode: 'off'` returns `text: ''` with a digest over the empty selection, so a report can distinguish "no memory" from "not requested".

The cap is enforced on the whole assembled string, not per section: accumulate problems, and when adding the next would exceed `maxChars`, stop. When the first problem's full block exceeds `maxChars`, emit its header and bullet list only, set `omitted` to the remaining count, and stop. `chars` reports the final length.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/render.spec.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/improvement-memory
git commit -m "feat(improvement-memory): rank and bound the rendered record"
```

---

### Task 6: The tool, the projection, and the docs

**Files:**
- Create: `packages/experimental/improvement-memory/src/tools.ts`
- Modify: `packages/experimental/improvement-memory/package.json` (add the `./tools` export)
- Create: `packages/experimental/improvement-memory/src/projection.ts`
- Modify: `packages/experimental/improvement-memory/src/index.ts`
- Create: `packages/experimental/improvement-memory/tests/tool.spec.ts`
- Create: `packages/experimental/improvement-memory/README.md`
- Create: `packages/experimental/improvement-memory/README.zh.md`

**Interfaces:**
- Consumes: every earlier task.
- Produces: tool `improvement_memory` with operations `list | show | open | predict | accept`, and a client-visible projection key `improvementMemory`. The tool deliberately has **no** `record` operation: an observation is derived by the driver from a stored trial, and a model that could submit one would restore exactly the unverified self-report the design removes.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/improvement-memory/tests/tool.spec.ts
import { describe, expect, it } from 'vitest'
import { createImprovementMemoryTestContext } from './support.ts'

describe('improvement_memory tool', () => {
  it('opens a problem and lists it back', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const opened = await ctx.invokeTool('improvement_memory', { operation: 'open', name: 'gate needs evidence', componentRowIds: ['agent-loop'] })
    const listed = await ctx.invokeTool('improvement_memory', { operation: 'list' })
    expect(listed).toMatchObject({ problems: [{ id: opened.id, name: 'gate needs evidence' }] })
  })

  it('does not expose a record operation', async () => {
    const ctx = await createImprovementMemoryTestContext()
    const result = await ctx.invokeTool('improvement_memory', { operation: 'record' })
    expect(result).toMatchObject({ error: { code: 'INVALID_TOOL_ARGUMENTS' } })
  })

  it('exposes a client projection with one row per problem', async () => {
    const ctx = await createImprovementMemoryTestContext()
    await ctx.invokeTool('improvement_memory', { operation: 'open', name: 'p', componentRowIds: [] })
    const snapshot = ctx.projections.snapshot(ctx.session, ['improvementMemory'])
    expect(snapshot.values.improvementMemory).toMatchObject({ problems: [{ name: 'p' }] })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/improvement-memory/tests/tool.spec.ts`
Expected: FAIL, unknown tool `improvement_memory`.

- [ ] **Step 3: Implement the tool, the projection, and the READMEs**

`src/tools.ts` uses `defineTool`, one `operation` discriminator, and `additionalProperties: false` per operation via a `oneOf`. It is a separate function plugin (`name = 'improvement-memory-tools'`, `inject = ['tools', 'improvementMemory']`) exported through a `./tools` subpath, because a service package default-exports its class and mounting the same specifier twice would mount the service twice (`packages/AGENTS.md:5`, precedent at `packages/bundle/base/cordis.patch.yml:16-21`). It maps `HarnessError` codes to a structured `{ error: { code, message } }` value, because a refused prediction is an expected outcome for a calling optimiser.

`src/projection.ts` registers a `improvementMemory` client-visible projection folding the four `improvement/*` events into `{ problems: ProblemSummary[] }`. Follow `packages/todo/tool-todo/src/index.ts:118-135` for the shape and the `SessionProjectionMap` merge.

Both READMEs carry the gated sections. Model Experience must state: the tool is the only model-visible surface; the rendered memory is model-visible only through a proposer or selector prompt, which is logged in that child's session; no system-prompt section is contributed; KV-cache effect is none of its own.

- [ ] **Step 4: Run the checks**

Add two test obligations this task owns. `tests/loader-composition.spec.ts` boots a test-only `cordis.yml` through the Loader and the app (`packages/AGENTS.md:7`; model on `packages/experimental/forge-session/tests/loader-composition.spec.ts`). A keyless snapshot scenario under `snapshots/session/improvement-memory-turn/` plus the matching TypeScript and Python SDK projection updates, because five new events change the transcript (`docs/testing.md:55`).

Run: `pnpm vitest run packages/experimental/improvement-memory/tests`
Expected: PASS.

```powershell
pnpm run gen-persistence-catalog
pnpm run gen-config-catalog
pnpm run gen-tool-catalog
pnpm run gen-tsconfig-paths
pnpm run gen-module-graph
pnpm run gen-dependency-catalog
pnpm run gen-cordis-catalog
pnpm run verify-translation-pairing --write packages/experimental/improvement-memory/README.md
pnpm --silent run persistence-changes --record 2026-11-27-improvement-memory-events --prose .artifacts/2026-11-27-improvement-memory-events.prose.json
pnpm run build:artifacts
pnpm run build:check
```

The prose document passed to `--prose` is a file path, not inline JSON, and carries both `en` and `zh` objects with `summary`, `compatibility`, and `verification`. `gen-cordis-catalog` needs a `SERVICE_PAGE` entry for `improvementMemory` pointing at `docs/subsystems/harness-improvement.md`, the page Plan 1 created.

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/improvement-memory docs
git commit -m "feat(improvement-memory): add the model tool, projection, and documentation"
```
