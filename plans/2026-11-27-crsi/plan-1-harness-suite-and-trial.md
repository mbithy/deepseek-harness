# Measured Harness Trials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a DSH user define a task suite, express a candidate harness composition as a patch overlay, run the candidate against that suite in an isolated child process, and get a verified score with its token cost.

**Architecture:** Two experimental packages. `harness-suite` loads a directory of tasks and computes a deterministic evolve/held-out split. `harness-trial` merges a candidate's row operations into full row configs, emits one YAML overlay plus a scratch-root transport overlay, spawns `dsh --profile headless --json --patch <revision> --patch <transport>` per task through the subprocess seam, then decides each task by running its verifier in the workspace. Results are stored in a `harness_trial` storage domain and logged as session events.

**Tech Stack:** TypeScript (ESM, strict), Cordis plugins, `@deepseek-ai/schemastery` for `Config`, `zod` for domain record schemas, `node:crypto`, `node:fs/promises`, vitest.

**Spec:** [`spec.md`](spec.md). Read §3, §4, §7, §8, §9, §10, §11, §12 before starting.

## Global Constraints

- Every package lives under `packages/experimental/` and ships behind a default-disabled optional bundle.
- Package names: `@deepseek-ai/dsh-harness-suite`, `@deepseek-ai/dsh-harness-trial`, `@deepseek-ai/dsh-harness-improvement-bundle`. The unprefixed form is mandatory (packages/experimental/AGENTS.md:6); `pnpm run constraints` rejects a new `dsh-experimental-` prefix.
- Every new directory is added to `EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS` in `scripts/experimental-package-policy.ts`. Omit `private` and set `publishConfig.access: public` unless the directory is listed in `PRIVATE_EXPERIMENTAL_PACKAGE_DIRECTORIES`.
- Templates: a service package from `packages/goal/goal`, a bundle from `packages/experimental/cua-bundle`. There is no per-package `tsdown.config.ts`; the root config globs `packages/**`.
- Service keys: `ctx.harnessSuite`, `ctx.harnessTrial`.
- No `agent-loop` change. No new `SESSION_FORMAT_VERSION` bump. No `as unknown` cast. No module-level mutable state; shared state hangs on a service.
- Every deployment-varying value is a `Config` field with a schemastery schema. The values in spec §10 are security invariants and are **not** configurable.
- Files end with exactly one trailing newline. `src/types.ts` holds types only.
- Tests live in `<package>/tests/*.spec.ts` and run under `pnpm vitest run <path>`.
- `SESSION_FORMAT_VERSION` stays 4. Adding the spec §7 events needs `pnpm run gen-persistence-catalog`, a `pnpm run persistence-changes --record` acknowledgement, and both SDK projection updates.
- Package README and JSDoc update in the same commit as behaviour.

## Review Focus

1. **A `verify.argv` entry containing shell syntax** (`"node verify.mjs && echo ok"`). The operator expects the pipeline to run. The runner executes `argv` without shell interpretation, so a single string with `&&` fails to spawn or fails to run the second command. The suite loader must reject an `argv` whose first element contains whitespace or a shell metacharacter, with `HARNESS_SUITE_INVALID`. Pinned by Task 2 Step 1.
2. **A candidate that supplies only the config field it wants to change.** The operator expects the other fields to keep their resolved values. A patch replaces `config` wholesale, so a partial config drops them. `mergeConfig` must preserve every base key. Pinned by Task 4 Step 1.
3. **A verifier that prints `PASS` and exits 1.** The operator expects a fail. The verdict is the exit code only, never the text. Pinned by Task 6 Step 1.
4. **A suite that gains a task between two campaigns with the same salt.** The operator expects previously held-out tasks to stay held out. The split is a function of the current task set, so it can move. The README states this and the test asserts the documented behaviour rather than an accidental one. Pinned by Task 1 Step 1.
5. **A child that tries to write into the user's session tree.** The operator expects the trial to be contained in its scratch directory. The transport overlay applied after the revision redirects both roots. Pinned by Task 7 Step 1.

---

### Task 1: Create `harness-suite` and the deterministic split

**Files:**
- Create: `packages/experimental/harness-suite/package.json`
- Create: `packages/experimental/harness-suite/tsconfig.json`
- Create: `packages/experimental/harness-suite/src/types.ts`
- Create: `packages/experimental/harness-suite/src/split.ts`
- Create: `packages/experimental/harness-suite/src/index.ts`
- Test: `packages/experimental/harness-suite/tests/split.spec.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `type TaskId = Branded<'TaskId'>`, `type SuiteId = Branded<'SuiteId'>`, `interface HarnessSuite`, `interface SuiteSplit`, `interface SplitRequest`, `function splitSuite(request: SplitRequest): SuiteSplit`, `const name = 'harness-suite'`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-suite/tests/split.spec.ts
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { splitSuite } from '../src/split.ts'
import type { HarnessSuite, TaskId } from '../src/types.ts'

function suite(ids: readonly string[]): HarnessSuite {
  return {
    id: brandString<'SuiteId'>('probe'),
    root: '/probe',
    description: undefined,
    tasks: ids.map(id => ({
      id: brandString<'TaskId'>(id),
      title: id,
      instruction: `do ${id}`,
      verify: { argv: ['node', 'verify.mjs'] },
      timeoutMs: 1000,
      env: {},
      fixtureDir: undefined,
    })),
  }
}

const SALT = 'campaign-a'

describe('splitSuite', () => {
  it('is stable for one task set and one salt', () => {
    const first = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: SALT })
    const second = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: SALT })
    expect(first).toEqual(second)
  })

  it('does not depend on task declaration order', () => {
    const forward = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: SALT })
    const reversed = splitSuite({ suite: suite(['d', 'c', 'b', 'a']), heldOutRatio: 0.5, salt: SALT })
    expect(forward).toEqual(reversed)
  })

  it('separates a different salt', () => {
    const a = splitSuite({ suite: suite(['a', 'b', 'c', 'd', 'e', 'f']), heldOutRatio: 0.5, salt: 'a' })
    const b = splitSuite({ suite: suite(['a', 'b', 'c', 'd', 'e', 'f']), heldOutRatio: 0.5, salt: 'b' })
    expect(a.heldOut).not.toEqual(b.heldOut)
  })

  it('keeps at least one task on each side', () => {
    const one = splitSuite({ suite: suite(['a', 'b']), heldOutRatio: 0.5, salt: SALT })
    expect(one.heldOut).toHaveLength(1)
    expect(one.evolve).toHaveLength(1)
  })

  it('can move a held-out task when the suite gains a task', () => {
    // Documented consequence of splitting the current task set: the split is not a
    // durable assignment. The README states this. Assert the behaviour, do not hide it.
    const before = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: SALT })
    const after = splitSuite({ suite: suite(['a', 'b', 'c', 'd', 'e']), heldOutRatio: 0.5, salt: SALT })
    expect(after.evolve.length + after.heldOut.length).toBe(5)
    expect(after.heldOut.length).toBe(3) // Math.round(5 * 0.5), min 1, max n-1
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-suite/tests/split.spec.ts`
Expected: FAIL, cannot resolve `../src/split.ts`.

- [ ] **Step 3: Scaffold the package and implement `splitSuite`**

Copy `package.json` and `tsconfig.json` from `packages/goal/goal`, change `name`, `description`, and `repository.directory`, omit `private`, and set `publishConfig.access: public`. Add the directory to `EXPERIMENTAL_PACKAGE_NAME_EXCEPTIONS`, add the package to the `references` array of `tsconfig.host.json`, and run `pnpm run gen-tsconfig-paths`. Do not create a `tsdown.config.ts`.

`src/types.ts` holds exactly the types from spec §3.2 and no runtime code. `src/split.ts`:

```ts
import { createHash } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { HarnessSuite, SuiteSplit, SplitRequest, TaskId } from './types.ts'

/** Hex digest ordering key: platform- and locale-independent. */
function orderKey(salt: string, id: string): string {
  return createHash('sha256').update(`${salt}\u0000${id}`, 'utf8').digest('hex')
}

export function splitSuite(request: SplitRequest): SuiteSplit { /* spec §3.3 steps 1-5 */ }
```

`splitSuite` throws `HarnessError` code `HARNESS_SUITE_UNSPLITTABLE` when `request.suite.tasks.length < 2`, and `HARNESS_SUITE_INVALID` when `heldOutRatio` is not in `(0, 1)`.

`src/index.ts` exports `name = 'harness-suite'`, `inject = []`, and re-exports the types and `splitSuite`. A plugin with no service and no registration is legal; Task 3 adds the service.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-suite/tests/split.spec.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-suite tsconfig.host.json
git commit -m "feat(harness-suite): add package and deterministic suite split"
```

---

### Task 2: Load and validate a suite from disk

**Files:**
- Create: `packages/experimental/harness-suite/src/load.ts`
- Create: `packages/experimental/harness-suite/src/schema.ts`
- Create: `packages/experimental/harness-suite/tests/load.spec.ts`
- Create: `packages/experimental/harness-suite/tests/support.ts`
- Create: `packages/experimental/harness-suite/tests/fixtures/mini-suite/suite.yaml`
- Create: `packages/experimental/harness-suite/tests/fixtures/mini-suite/tasks/alpha/task.md`
- Create: `packages/experimental/harness-suite/tests/fixtures/mini-suite/tasks/alpha/task.yaml`
- Create: `packages/experimental/harness-suite/tests/fixtures/mini-suite/tasks/beta/task.md`
- Create: `packages/experimental/harness-suite/tests/fixtures/mini-suite/tasks/beta/task.yaml`

**Interfaces:**
- Consumes: `HarnessSuite`, `HarnessTask` from Task 1; `ctx.fs`.
- Produces: `async function loadSuite(fs: FileSystem, root: string): Promise<HarnessSuite>` where `FileSystem` is the abstract service from `@deepseek-ai/dsh-fs`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-suite/tests/support.ts
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'

/** A bare context whose only service is a local `ctx.fs`. */
export async function createFsTestContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, {})
  return ctx
}
```

```ts
// packages/experimental/harness-suite/tests/load.spec.ts
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { loadSuite } from '../src/load.ts'
import { createFsTestContext } from './support.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures')

describe('loadSuite', () => {
  it('loads tasks in code-unit id order with parsed verify argv', async () => {
    const ctx = await createFsTestContext()
    const suite = await loadSuite(ctx.fs, join(FIXTURES, 'mini-suite'))
    expect(suite.tasks.map(t => t.id)).toEqual(['alpha', 'beta'])
    expect(suite.tasks[0]?.verify.argv).toEqual(['node', 'verify.mjs'])
    expect(suite.tasks[0]?.instruction).toContain('alpha')
  })

  it('rejects a shell pipeline in verify.argv[0]', async () => {
    // Review Focus 1.
    const ctx = await createFsTestContext()
    await expect(loadSuite(ctx.fs, join(FIXTURES, 'shell-verify-suite')))
      .rejects.toThrow(/HARNESS_SUITE_INVALID[\s\S]*verify\.argv/)
  })

  it('rejects a suite with fewer than two tasks', async () => {
    const ctx = await createFsTestContext()
    await expect(loadSuite(ctx.fs, join(FIXTURES, 'one-task-suite')))
      .rejects.toThrow(/HARNESS_SUITE_UNSPLITTABLE/)
  })
})
```

Create the three fixture suites. `shell-verify-suite` has `verify: { argv: ["node verify.mjs && echo ok"] }`. `one-task-suite` has a single task.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-suite/tests/load.spec.ts`
Expected: FAIL, cannot resolve `../src/load.ts`.

- [ ] **Step 3: Implement loading and validation**

`src/schema.ts` holds the zod schemas for `suite.yaml` and `task.yaml` (spec §3.1), rejecting an unknown `version`. `src/load.ts` reads `suite.yaml`, enumerates `<root>/tasks/*/`, reads each `task.md` and `task.yaml`, sorts by id with `<`, and validates. Every failure throws `HarnessError` `HARNESS_SUITE_INVALID` naming the file and the field.

The `verify.argv[0]` shell check: reject when the first element matches `/[\s&|;<>()`"'$]/`. That is the specific guard Review Focus 1 asks for; put the reason in a code comment.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-suite/tests/load.spec.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-suite
git commit -m "feat(harness-suite): load and validate a task suite from disk"
```

---

### Task 3: Register `ctx.harnessSuite`

**Files:**
- Modify: `packages/experimental/harness-suite/src/index.ts`
- Create: `packages/experimental/harness-suite/tests/service.spec.ts`

**Interfaces:**
- Consumes: `splitSuite` (Task 1), `loadSuite` (Task 2).
- Produces: `class HarnessSuiteService extends Service` claiming `ctx.harnessSuite`, with `load(path: string): Promise<HarnessSuite>`, `split(suite: HarnessSuite, request: Omit<SplitRequest, 'suite'>): SuiteSplit`, `select(split: SuiteSplit, which: 'evolve' | 'heldOut', ids?: readonly TaskId[]): readonly HarnessTask[]`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-suite/tests/service.spec.ts
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { createHarnessSuiteTestContext } from './support.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures')

describe('ctx.harnessSuite', () => {
  it('selects declared tasks and rejects an undeclared id', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const suite = await ctx.harnessSuite.load(join(FIXTURES, 'mini-suite'))
    const split = ctx.harnessSuite.split(suite, { heldOutRatio: 0.5, salt: 's' })
    expect(ctx.harnessSuite.select(split, 'evolve')).toHaveLength(1)
    expect(() => ctx.harnessSuite.select(split, 'evolve', ['nope' as never]))
      .toThrow(/HARNESS_SUITE_INVALID/)
  })

  it('removes the service on fiber disposal', async () => {
    // Registry contributions prove disposal (packages/AGENTS.md).
    const ctx = await createHarnessSuiteTestContext()
    await ctx.fiber.dispose()
    expect(ctx.get('harnessSuite')).toBeUndefined()
  })
})
```

Extend `tests/support.ts` from Task 2 with `createHarnessSuiteTestContext()`, which returns the same context after mounting this package, and keep a handle to the plugin fiber so the disposal test can dispose it.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-suite/tests/service.spec.ts`
Expected: FAIL, `ctx.harnessSuite` undefined.

- [ ] **Step 3: Implement the service**

Convert `src/index.ts` to a service plugin: `export default class HarnessSuiteService extends Service` with `static inject = ['fs']`, `super(ctx, 'harnessSuite')`, and the three methods delegating to the loaders and `splitSuite`. Merge the Context declaration in `src/index.ts`:

```ts
declare module '@deepseek-ai/cordis' {
  interface Context { harnessSuite: HarnessSuiteService }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-suite/tests/service.spec.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-suite
git commit -m "feat(harness-suite): provide ctx.harnessSuite"
```

---

### Task 4: Create `harness-trial`, `mergeConfig`, and the frozen guard

**Files:**
- Create: `packages/experimental/harness-trial/package.json`
- Create: `packages/experimental/harness-trial/tsconfig.json`
- Create: `packages/experimental/harness-trial/src/types.ts`
- Create: `packages/experimental/harness-trial/src/overlay.ts`
- Create: `packages/experimental/harness-trial/src/index.ts`
- Test: `packages/experimental/harness-trial/tests/overlay.spec.ts`

**Interfaces:**
- Consumes: `CandidateOverlay`, `OverlayRowOp`, `ResolvedEntry`, `RevisionId` from spec §4.1.
- Produces: `function mergeConfig(base, delta): Record<string, JsonValue>`, `function materializeRevision(request: MaterializeRequest): MaterializedRevision`, `const FROZEN_ROW_IDS: readonly string[]`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-trial/tests/overlay.spec.ts
import { describe, expect, it } from 'vitest'
import { FROZEN_ROW_IDS, materializeRevision, mergeConfig } from '../src/overlay.ts'

const BASE = [
  { id: 'repeat-tool-reminder', name: '@deepseek-ai/dsh-repeat-tool-reminder', disabled: false,
    config: { thresholds: [3, 5, 8], argumentsPreviewChars: 500 } },
  { id: 'plan-mode', name: '@deepseek-ai/dsh-plan-mode', disabled: false, config: {} },
]

describe('mergeConfig', () => {
  it('keeps base keys the delta does not mention', () => {
    // Review Focus 2: a patch replaces config wholesale, so a partial config would drop these.
    expect(mergeConfig({ a: 1, b: 2 }, { b: 3 })).toEqual({ a: 1, b: 3 })
  })

  it('deletes a key named with null', () => {
    expect(mergeConfig({ a: 1, b: 2 }, { b: null })).toEqual({ a: 1 })
  })
})

describe('materializeRevision', () => {
  it('merges a config op against the resolved base', () => {
    const revision = materializeRevision({
      base: BASE,
      frozenRowIds: FROZEN_ROW_IDS,
      overlay: { summary: 'loosen reminder', ops: [
        { kind: 'config', rowId: 'repeat-tool-reminder', config: { thresholds: [2] } },
      ] },
    })
    expect(revision.yaml).toContain('argumentsPreviewChars: 500')
  })

  it('refuses to touch a frozen row', () => {
    expect(() => materializeRevision({
      base: BASE,
      frozenRowIds: FROZEN_ROW_IDS,
      overlay: { summary: 'x', ops: [{ kind: 'disable', rowId: 'sandbox' }] },
    })).toThrow(/HARNESS_CANDIDATE_FROZEN/)
  })

  it('refuses an unknown row', () => {
    expect(() => materializeRevision({
      base: BASE,
      frozenRowIds: FROZEN_ROW_IDS,
      overlay: { summary: 'x', ops: [{ kind: 'disable', rowId: 'not-a-row' }] },
    })).toThrow(/HARNESS_CANDIDATE_UNKNOWN_ROW/)
  })

  it('gives equal overlays equal ids', () => {
    const one = materializeRevision({ base: BASE, frozenRowIds: FROZEN_ROW_IDS, overlay: { summary: 's', ops: [] } })
    const two = materializeRevision({ base: BASE, frozenRowIds: FROZEN_ROW_IDS, overlay: { summary: 's', ops: [] } })
    expect(one.revisionId).toBe(two.revisionId)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/overlay.spec.ts`
Expected: FAIL, cannot resolve `../src/overlay.ts`.

- [ ] **Step 3: Implement `overlay.ts`**

Scaffold the package as in Task 1, add it to `tsconfig.host.json`, and implement:

- `FROZEN_ROW_IDS` as the exact list in spec §10 invariant 1, with a comment naming it a security invariant.
- `mergeConfig` with one-level merge and `null` deletion.
- `materializeRevision` that validates every op against `frozenRowIds` and `base` before emitting anything, builds the patch array in the order `config`/`enable`/`disable`/`insert` appear, serialises with `yaml.dump` from the repo's existing yaml dependency, and hashes the result with `createHash('sha256')`.
- `emitRevisionYaml(ops, base)` exported for Task 5 to reuse.

`src/types.ts` holds the spec §4.1 and §4.4 types only. `src/index.ts` exports `name = 'harness-trial'`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/overlay.spec.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-trial tsconfig.host.json
git commit -m "feat(harness-trial): materialize candidate overlays with a frozen-row guard"
```

---

### Task 5: Emit the transport overlay last

**Files:**
- Create: `packages/experimental/harness-trial/src/transport.ts`
- Create: `packages/experimental/harness-trial/tests/transport.spec.ts`

**Interfaces:**
- Consumes: `MaterializedRevision` (Task 4).
- Produces: `function emitTransportYaml(trialDir: string): string`, `function trialArgv(request: TrialArgvRequest): string[]`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-trial/tests/transport.spec.ts
import { describe, expect, it } from 'vitest'
import { emitTransportYaml, trialArgv } from '../src/transport.ts'

describe('transport', () => {
  it('redirects both scratch roots', () => {
    const yaml = emitTransportYaml('C:/trials/t1')
    expect(yaml).toContain('id: session-persistence-jsonl')
    expect(yaml).toContain('id: storage-json')
    expect(yaml).toContain('C:/trials/t1/sessions')
    expect(yaml).toContain('C:/trials/t1/storages')
  })

  it('places the transport overlay after the revision overlay', () => {
    // Spec §10 invariant 2: the later --patch wins, which is what stops a candidate
    // from redirecting the child's roots.
    const argv = trialArgv({
      dshBin: '/bin/dsh', profile: 'headless', revisionPath: '/r/revision.yml',
      transportPath: '/r/transport.yml', instruction: 'do it',
    })
    const revisionAt = argv.indexOf('/r/revision.yml')
    const transportAt = argv.indexOf('/r/transport.yml')
    expect(revisionAt).toBeGreaterThan(-1)
    expect(transportAt).toBeGreaterThan(revisionAt)
    expect(argv.at(-1)).toBe('do it')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/transport.spec.ts`
Expected: FAIL, cannot resolve `../src/transport.ts`.

- [ ] **Step 3: Implement `transport.ts`**

`emitTransportYaml` writes the two rows from spec §4.3 using the resolved base config merged with the new `root`, so the child keeps any other configured field. `trialArgv` returns `[dshBin, '--profile', profile, '--json', '--patch', revisionPath, '--patch', transportPath, instruction]`. Put a comment on `trialArgv` stating that the ordering is the mechanism, not a formatting detail.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/transport.spec.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-trial
git commit -m "feat(harness-trial): emit the scratch-root transport overlay last"
```

---

### Task 6: Run one task in a child and decide it in the world

**Files:**
- Create: `packages/experimental/harness-trial/src/child.ts`
- Create: `packages/experimental/harness-trial/src/ndjson.ts`
- Create: `packages/experimental/harness-trial/tests/child.spec.ts`
- Create: `packages/experimental/harness-trial/tests/fixtures/fake-dsh.mjs`
- Create: `packages/experimental/harness-trial/tests/fixtures/tasks/pass/verify.mjs`
- Create: `packages/experimental/harness-trial/tests/fixtures/tasks/lying-verifier/verify.mjs`

**Interfaces:**
- Consumes: `trialArgv` (Task 5).
- Produces: `interface ChildRun { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }`, `async function runChild(ctx, request): Promise<ChildRun>`, `function parseUsage(ndjson: string): TrialUsage`, `interface VerifyOutcome { passed: boolean; exitCode: number | null; evidence: string }`, `async function verifyTask(ctx, request: VerifyRequest): Promise<VerifyOutcome>` where `VerifyRequest = { readonly task: Pick<HarnessTask, 'verify' | 'timeoutMs'>; readonly workspaceDir: string }`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-trial/tests/child.spec.ts
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { runChild, verifyTask } from '../src/child.ts'
import { createHarnessTrialTestContext } from './support.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures')

describe('runChild', () => {
  it('collects NDJSON and reports usage', async () => {
    const ctx = await createHarnessTrialTestContext()
    const run = await runChild(ctx, {
      argv: [process.execPath, join(FIXTURES, 'fake-dsh.mjs'), 'ok'],
      cwd: FIXTURES, timeoutMs: 10_000, graceMs: 2_000,
    })
    expect(run.exitCode).toBe(0)
    expect(run.stdout).toContain('"type":"status"')
  })

  it('reports a timeout without pretending success', async () => {
    const ctx = await createHarnessTrialTestContext()
    const run = await runChild(ctx, {
      argv: [process.execPath, join(FIXTURES, 'fake-dsh.mjs'), 'hang'],
      cwd: FIXTURES, timeoutMs: 500, graceMs: 500,
    })
    expect(run.timedOut).toBe(true)
  })
})

describe('verifyTask', () => {
  it('fails a verifier that prints PASS and exits 1', async () => {
    // Review Focus 3: the verdict is the exit code, never the text.
    const ctx = await createHarnessTrialTestContext()
    const outcome = await verifyTask(ctx, {
      task: { verify: { argv: [process.execPath, join(FIXTURES, 'tasks/lying-verifier/verify.mjs')] }, timeoutMs: 10_000 },
      workspaceDir: FIXTURES,
    })
    expect(outcome.passed).toBe(false)
    expect(outcome.exitCode).toBe(1)
  })

  it('passes a verifier that exits 0', async () => {
    const ctx = await createHarnessTrialTestContext()
    const outcome = await verifyTask(ctx, {
      task: { verify: { argv: [process.execPath, join(FIXTURES, 'tasks/pass/verify.mjs')] }, timeoutMs: 10_000 },
      workspaceDir: FIXTURES,
    })
    expect(outcome.passed).toBe(true)
  })
})
```

`fake-dsh.mjs` writes the NDJSON lines the real headless runner emits: a `session` line, a `text` line, and a `{"type":"status","phase":"step_end","usage":{...}}` line, then exits 0. It hangs forever on `hang`. `lying-verifier/verify.mjs` prints `PASS` and calls `process.exit(1)`.

The usage shape is not invented: `packages/bundle/headless/src/json-stream.ts` emits only `session`, `status`, `thinking`, `text`, `tool_call`, `tool_result`, `final`, and `error`, and token usage appears only on a `status` record with `phase: 'step_end'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/child.spec.ts`
Expected: FAIL, cannot resolve `../src/child.ts`.

- [ ] **Step 3: Implement child execution and verification**

`runChild` spawns through `ctx.subprocess.spawn` with `stdio: { stdin: 'ignore', stdout: { maxBytes }, stderr: { maxBytes } }` (`SubprocessCollect` requires the cap; a bare `'collect'` is not a valid disposition), races `handle.done` against a timer built from `timeoutMs`, calls `handle.terminate()` on expiry, and awaits `handle.waitForExit` before returning so nothing outlives the call. Read collected streams with `handle.collected.stdout?.readFrom(0)`, which returns `{ text, nextOffset, lossy, spillPath? }`.

`parseUsage` sums the `usage` field of every `status` record with `phase: 'step_end'`, tolerates a malformed trailing line from a killed child, and returns `undefined` when no usage record exists. A trial with no usage is a failed trial (`HARNESS_USAGE_MISSING`), not a zero-cost one: the cost term is the whole point of I5, and a silent zero would make every candidate look free.

`verifyTask` spawns `task.verify.argv` through `ctx.subprocess.spawn` with `cwd: workspaceDir`, a `SandboxExecutionPolicy` whose `workspaceRoot` is the workspace and whose mode is capped at the host mode, and a deadline from `task.timeoutMs`. `passed` is `outcome.exitCode === 0`. `evidence` is the bounded tail of combined collected output. A missing verifier yields `exitCode: null` and `HARNESS_VERIFIER_MISSING` in evidence, which is a fail.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/child.spec.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-trial
git commit -m "feat(harness-trial): run a child task and decide it by its verifier"
```

---

### Task 7: The trial service, its domain, and its events

**Files:**
- Create: `packages/experimental/harness-trial/src/spec.ts`
- Create: `packages/experimental/harness-trial/src/events.ts`
- Create: `packages/experimental/harness-trial/src/service.ts`
- Modify: `packages/experimental/harness-trial/src/index.ts`
- Create: `packages/experimental/harness-trial/tests/isolation.spec.ts`
- Create: `packages/experimental/harness-trial/tests/service.spec.ts`

**Interfaces:**
- Consumes: everything from Tasks 4 to 6.
- Produces: `class HarnessTrialService extends Service` claiming `ctx.harnessTrial` with `run(request: TrialRequest): Promise<TrialResult>`, `resolvedEntries(): Promise<readonly ResolvedEntry[]>`, `get(id: TrialId): TrialResult | undefined`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-trial/tests/isolation.spec.ts
import { describe, expect, it } from 'vitest'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHarnessTrialTestContext } from './support.ts'

describe('trial isolation', () => {
  it('writes under the scratch roots and leaves the home root alone', async () => {
    // Review Focus 5.
    const ctx = await createHarnessTrialTestContext()
    const homeBefore = await readdir(ctx.dshHomeSessionsDir).catch(() => [])
    const result = await ctx.harnessTrial.run(ctx.probeTrial)
    const homeAfter = await readdir(ctx.dshHomeSessionsDir).catch(() => [])
    expect(result.tasks).toHaveLength(1)
    expect(homeAfter).toEqual(homeBefore)
    expect(await readdir(join(ctx.probeTrialDir, 'sessions'))).not.toHaveLength(0)
  })
})
```

`tests/support.ts` builds both contexts, a one-task suite fixture, an empty revision, and a stub child whose argv is `[process.execPath, fake-dsh, 'write-and-exit']`, so the assertion is about argv composition and root selection rather than a model call.

Also add `tests/service.spec.ts` asserting: a completed trial appends `harness-trial/started`, one `harness-trial/task` per task, and `harness-trial/completed`; `get(id)` returns the stored result; and every appended event is log-only (`expect(event.surfaceOp).toBeUndefined()`).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/isolation.spec.ts`
Expected: FAIL, `ctx.harnessTrial` undefined.

- [ ] **Step 3: Implement the domain, the events, and the service**

`src/spec.ts` declares `defineDomain({ name: 'harness_trial', version: 1, layout: 'per-record', tables: { trials: domainTable(zodTrialResult), revisions: domainTable(zodRevisionRecord) } })`, following `packages/workspace/workspace/src/spec.ts:76-84`.

`src/events.ts` merges the three `harness-trial/*` members from spec §7 into `SessionEventMap` with JSDoc stating each is log-only.

`src/service.ts` opens the domain in `[Service.init]`, closes it through `ctx.effect`, creates a per-trial `mkdtemp` directory under a configured campaign root, writes `revision.yml` then `transport.yml`, builds a workspace per task by copying `fixture/`, runs the child, verifies, appends the three events to the requesting agent's session (the tool passes `exec.agent.session` through the request), and stores the `TrialResult`.

`resolvedEntries()` reads the live Loader's entry list and each entry's post-schema config **in this process**. It must not shell `--dump-config`: that output prints `!!js` expressions verbatim and applies no schema defaults, so a base taken from it would put literal `!!js` text into any candidate that completes a config. `mergeConfig` must additionally throw `HARNESS_CANDIDATE_UNRESOLVED` when a base value is a string that still looks like an unevaluated `!!js` expression, so a wrong source fails loudly instead of producing a garbage trial.

Emit `disable`/`enable` ops as a patch entry with `disabled: true`/`disabled: false` plus the row id. `PatchOptions` also accepts arbitrary keys, so a literal `disable: true` would be accepted and silently ignored; assert the emitted YAML text in the test rather than only the op list.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-trial/tests`
Expected: PASS, all specs in the package.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-trial
git commit -m "feat(harness-trial): add the trial service, results domain, and session events"
```

---

### Task 8: The `harness_trial` tool and the optional bundle

**Files:**
- Create: `packages/experimental/harness-trial/src/tools.ts`
- Modify: `packages/experimental/harness-trial/package.json` (add `exports["./tools"]`)
- Modify: `packages/experimental/harness-trial/src/index.ts`
- Create: `packages/experimental/harness-improvement-bundle/package.json`
- Create: `packages/experimental/harness-improvement-bundle/cordis.patch.yml`
- Create: `packages/experimental/harness-improvement-bundle/icon.svg`
- Create: `packages/experimental/harness-improvement-bundle/locale/en.json` (plus `zh`, `ja`, `es`, `fr`, `de`, `ru`, `pt`)
- Create: `packages/experimental/harness-improvement-bundle/README.md`
- Create: `packages/experimental/harness-improvement-bundle/README.zh.md`
- Create: `packages/experimental/harness-trial/tests/tool.spec.ts`
- Modify: `packages/util/official-bundles/src/bundles.ts`
- Modify: `packages/util/official-bundles/src/plugin-manager.ts`
- Modify: `apps/cli/package.json`

**Interfaces:**
- Consumes: `ctx.harnessTrial`, `ctx.harnessSuite`.
- Produces: tool `harness_trial` with parameters `{ suitePath: string, overlayOps: object[], profile?: string }` and a JSON output carrying `score`, `totalUsage`, and per-task results. The tool runs the **evolve split only**: `which` stays on the service, because a model-facing switch to the held-out split would defeat spec §10 invariant 3 while the store's refusal stayed green.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-trial/tests/tool.spec.ts
import { describe, expect, it } from 'vitest'
import { createHarnessTrialTestContext } from './support.ts'

describe('harness_trial tool', () => {
  it('runs a trial and returns score and cost', async () => {
    const ctx = await createHarnessTrialTestContext()
    const result = await ctx.invokeTool('harness_trial', {
      suitePath: ctx.probeSuitePath, overlayOps: [],
    })
    expect(result).toMatchObject({ score: 1, totalUsage: { totalTokens: expect.any(Number) } })
  })

  it('returns a refusal result for a frozen-row op instead of throwing', async () => {
    const ctx = await createHarnessTrialTestContext()
    const result = await ctx.invokeTool('harness_trial', {
      suitePath: ctx.probeSuitePath,
      overlayOps: [{ kind: 'disable', rowId: 'approval' }],
    })
    expect(result).toMatchObject({ error: { code: 'HARNESS_CANDIDATE_FROZEN' } })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/tool.spec.ts`
Expected: FAIL, unknown tool `harness_trial`.

- [ ] **Step 3: Implement the tool and the bundle**

`src/tool.ts` uses `defineTool` from `@deepseek-ai/dsh-tools`, declares `output: { schema: <json schema> }` and `presentResult`, and maps a `HarnessError` to a structured refusal value rather than a throw, because a rejected candidate is an expected outcome for the caller.

The tool cannot live in the service module. A service package default-exports its class, and a function plugin needs named exports; mounting the same specifier twice would mount the service twice (`packages/AGENTS.md:5`, and the `/tools` subpath precedent at `packages/bundle/base/cordis.patch.yml:16-21`). So `src/tools.ts` is a separate function plugin with `name = 'harness-trial-tools'`, `inject = ['tools', 'harnessTrial', 'harnessSuite']`, and an `apply` that registers the tool. Add `"./tools"` to the package `exports` map.

`cordis.patch.yml` inserts a `cordis:group` row named `optional-harness-improvement` containing `harness-suite`, `harness-trial`, the tools row, and later Plan 3's rows. Every bare plugin name must appear in the bundle's own `dependencies` (`scripts/verify-cordis-config.ts:276-287`).

The bundle also needs the manifest artifacts every `OPTIONAL_BUNDLES` entry requires: `dsh.bundle.patch` in `package.json`, `icon.svg` with designer approval per the official-artwork rule, `locale/{en,zh,ja,es,fr,de,ru,pt}.json` with `meta.title` and `meta.description`, a runtime dependency entry in `apps/cli/package.json`, a `MORE_BUNDLES` and `EXPERIMENTAL_BUNDLES` entry in `packages/util/official-bundles/src/plugin-manager.ts`, and a README pair carrying `## Model Experience` and `## Known Limitations and Deferred Work` (`scripts/verify-default-product-isolation.ts:89-103`, `scripts/optional-bundles.spec.ts:277-285`). Add `@deepseek-ai/dsh-harness-improvement-bundle` to `OPTIONAL_BUNDLES` in `packages/util/official-bundles/src/bundles.ts`; that list is what makes it default-off and visible in the Official group.

This is the **only** bundle the capability ships. Plan 3 extends this same package with the memory and driver rows rather than creating a second bundle, because two bundles inserting the same row ids would collide at load.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/tool.spec.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-trial packages/experimental/harness-improvement-bundle packages/util/official-bundles
git commit -m "feat(harness-trial): add the harness_trial tool and optional bundle"
```

---

### Task 9: Prove the real child path keylessly, then document

**Files:**
- Create: `packages/experimental/harness-trial/tests/replay.spec.ts`
- Create: `packages/experimental/harness-trial/tests/fixtures/replay-overlay.yml`
- Create: `packages/experimental/harness-trial/tests/fixtures/replay-session.jsonl`
- Create: `packages/experimental/harness-trial/README.md`
- Create: `packages/experimental/harness-trial/README.zh.md`
- Create: `packages/experimental/harness-suite/README.md`
- Create: `packages/experimental/harness-suite/README.zh.md`
- Modify: `docs/subsystems/README.md`, `docs/config-catalog.md` (generated), `docs/persistence-catalog.md` (generated)

**Interfaces:**
- Consumes: every earlier task.
- Produces: nothing new; this task converts an assumption into evidence.

- [ ] **Step 1: Write the failing test**

```ts
// packages/experimental/harness-trial/tests/replay.spec.ts
import { describe, expect, it } from 'vitest'
import { createHarnessTrialTestContext } from './support.ts'

// Proves the real `dsh` child path with recorded replay and no model key.
// Spec §9 lists this as the assumption this test removes.
describe('real child with llm-replay', () => {
  it('runs a task through the shipped headless profile and verifies the world', async () => {
    const ctx = await createHarnessTrialTestContext({ realChild: true })
    const result = await ctx.harnessTrial.run(ctx.probeTrial)
    expect(result.tasks[0]?.verifierExitCode).toBe(0)
    expect(result.score).toBe(1)
  })
})
```

The fixture overlay inserts an `llm-replay` row configured with `DSH_SNAPSHOT_FILE` pointing at `replay-session.jsonl`, modelled on `snapshots/session/text-turn/cordis.snapshot.yml`. The recorded script makes the agent write the file the verifier checks.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/experimental/harness-trial/tests/replay.spec.ts`
Expected: FAIL, the overlay has no `llm-replay` row yet.

- [ ] **Step 3: Build the replay fixture and write both READMEs**

Record the replay input by running the same task once with a key and `test:snapshot:record`, or author the JSONL with `recording: authored` in the style of `snapshots/session/bash-tool-turn/`.

Write both package READMEs with the gated sections: Summary, Use this package, Understand the implementation, Further Exploration, **Model Experience** (what the model sees, token effect, KV-cache effect), **Known Limitations and Deferred Work**. The limitations section must state: no container or VM isolation; a trial score is a sample of model behaviour, not a deterministic function; the split is over the current task set, so adding a task can move a held-out boundary; the frozen-row list is a security invariant and is not configurable.

Then regenerate every catalog the new packages affect and pair the documentation:

```powershell
pnpm run gen-persistence-catalog
pnpm run gen-config-catalog
pnpm run gen-tool-catalog
pnpm run gen-tsconfig-paths
pnpm run gen-module-graph
pnpm run gen-dependency-catalog
pnpm run gen-official-bundle-catalog
pnpm run gen-cordis-catalog
pnpm run verify-translation-pairing --write packages/experimental/harness-suite/README.md
pnpm run verify-translation-pairing --write packages/experimental/harness-trial/README.md
pnpm run verify-translation-pairing --write packages/experimental/harness-improvement-bundle/README.md
```

`verify-translation-pairing --write` creates the `README.i18n.yaml` record; a `*.md` plus `*.zh.md` without it is an incomplete pair and fails `doc-sync`. `gen-cordis-catalog` also requires a `SERVICE_PAGE` entry mapping `harnessSuite` and `harnessTrial` to a subsystems page, so add `docs/subsystems/harness-improvement.md` and its `.zh.md` pair with the same commands.

Every appended session event also needs the `persistence-changes` acknowledgement, with the prose supplied as a file rather than an inline string, and both languages:

```powershell
pnpm --silent run persistence-changes --record 2026-11-27-harness-trial-events --prose .artifacts/2026-11-27-harness-trial-events.prose.json
```

The prose document is `{ "en": { "summary", "compatibility", "verification" }, "zh": { … } }`.

Finally, two test obligations the repository requires for a package like this and that no earlier task covers:

- `tests/loader-composition.spec.ts` boots a test-only `cordis.yml` through the Loader and the app, faking only the `dsh` binary, as `packages/AGENTS.md` requires ("Hand-built `ctx.plugin(...)` suites are insufficient"). Model it on `packages/experimental/forge-session/tests/loader-composition.spec.ts`.
- a keyless recorded-session scenario under `snapshots/session/harness-trial-turn/` plus the matching TypeScript and Python SDK projection updates, because the three new events change the transcript (`docs/testing.md:55`, root `AGENTS.md` "Both SDKs project the loop"). Model the scenario on `snapshots/session/bash-tool-turn/`.

- [ ] **Step 4: Run the checks**

Run: `pnpm vitest run packages/experimental/harness-trial/tests packages/experimental/harness-suite/tests`
Expected: PASS.

Run: `pnpm run build:artifacts` then `pnpm run build:check`
Expected: PASS.

Run: `pnpm run doc-sync`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add packages/experimental/harness-trial packages/experimental/harness-suite docs
git commit -m "test(harness-trial): prove the real child path with replay and document both packages"
```
