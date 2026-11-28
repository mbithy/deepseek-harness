/**
 * Test contexts, task suites, and temp roots for the harness-trial specs. Every
 * suite has two tasks: the loader rejects fewer than two and the split keeps at
 * least one task on each side.
 */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import HarnessSuiteService from '@deepseek-ai/dsh-harness-suite'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import HarnessTrialService from '../src/index.ts'
import { FROZEN_ROW_IDS, materializeRevision } from '../src/index.ts'
import type { Config, TrialRequest, TrialResult } from '../src/index.ts'

/** Fixture directory holding the stub child and the verifier scripts. */
export const FIXTURES = join(import.meta.dirname, 'fixtures')

/** Absolute path of the stub `dsh` child. */
export const FAKE_DSH = join(FIXTURES, 'fake-dsh.mjs')

const contexts: Context[] = []
const roots: string[] = []

/** What one support-created context carries besides its Cordis services. */
export interface HarnessTrialTestContext {
  /** The composed context. */
  readonly ctx: Context
  /** Root every trial directory is created under. */
  readonly trialRoot: string
  /** Directory a tampered revision points its rows at; nothing should land here. */
  readonly decoyRoot: string
  /** A two-task probe suite whose world verifier checks the child's file. */
  readonly suiteRoot: string
  /** Captured `session/event` records, in append order. */
  readonly events: readonly SessionEvent[]
  /** Create the Session the trial appends its events to. */
  readonly createSession: () => Session
}

/** Options for {@link createHarnessTrialTestContext}. */
export interface HarnessTrialTestOptions {
  /** Deployment config overrides; the test defaults are listed below. */
  readonly config?: Partial<Config>
  /** Stub-child behavior: `ok`, `counter`, `no-usage`, `fail`, or `hang`. */
  readonly fakeMode?: string
  /** Mount the agent-loop test harness so a tool test has a real Agent. */
  readonly agent?: boolean
  /** Task environment layered onto every task of the probe suite. */
  readonly taskEnv?: Readonly<Record<string, string>>
}

/**
 * Create one isolated root.
 * @returns the canonical new directory, removed by {@link disposeHarnessTrialFixtures}.
 */
export async function createTempRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-harness-trial-')))
  roots.push(root)
  return root
}

/**
 * Create the composed context the specs run against.
 * @param options - config overrides, stub-child mode, and optional agent harness.
 * @returns the context plus the roots, captured events, and session factory.
 */
export async function createHarnessTrialTestContext(
  options: HarnessTrialTestOptions = {},
): Promise<HarnessTrialTestContext> {
  const ctx = new Context()
  contexts.push(ctx)
  const trialRoot = await createTempRoot()
  const decoyRoot = await createTempRoot()
  const storageRoot = await createTempRoot()
  const events: SessionEvent[] = []
  ctx.on('session/event', (_session: Session, event: SessionEvent) => {
    events.push(event)
  })

  await ctx.plugin(LocalFileSystem, {})
  await ctx.plugin(LocalSubprocessRuntime)
  if (options.agent === true) await mountAgentLoopTestDependencies(ctx)
  else await ctx.plugin(SessionStore)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(storageRoot, 'store') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(HarnessSuiteService)
  await ctx.plugin(HarnessTrialService, {
    dshBin: process.execPath,
    dshArgs: [FAKE_DSH, options.fakeMode ?? 'ok'],
    profile: 'headless',
    concurrency: 1,
    taskTimeoutMs: 15_000,
    graceMs: 2_000,
    maxEvidenceChars: 2_000,
    maxChildOutputBytes: 200_000,
    rolloutsPerTask: 1,
    sandboxMode: 'danger-full-access',
    trialsRoot: trialRoot,
    ...options.config,
  })
  if (options.agent === true) await ctx.plugin(AgentLoop, { agents: [] })

  const suiteRoot = await createProbeSuite(options.taskEnv === undefined ? {} : { env: options.taskEnv })
  return {
    ctx,
    trialRoot,
    decoyRoot,
    suiteRoot,
    events,
    createSession: () => {
      const store = ctx.get('sessions')
      if (store === undefined) throw new Error('test context has no session store')
      return store.create(SessionId(`trial-test-${String(contexts.length)}-${String(events.length)}`))
    },
  }
}

/** Options for {@link createProbeSuite}. */
export interface ProbeSuiteOptions {
  /** Env entries every task declares. */
  readonly env?: Readonly<Record<string, string>>
  /** Task ids; defaults to `alpha` and `beta`. */
  readonly ids?: readonly [string, string]
}

/**
 * Write a two-task suite whose verifier decides whether the child wrote
 * `effect.txt`.
 * @param options - task ids and environment entries.
 * @returns the suite root.
 */
export async function createProbeSuite(options: ProbeSuiteOptions = {}): Promise<string> {
  const ids = options.ids ?? ['alpha', 'beta']
  const root = await createTempRoot()
  const env = options.env ?? {}
  const tree: Record<string, string> = {
    'suite.yaml': 'version: 1\nid: probe-suite\ndescription: Two containerless probe tasks\ndefaultTimeoutMs: 15000\n',
  }
  for (const id of ids) {
    tree[`tasks/${id}/task.md`] = `Write the expected marker for ${id}.\n`
    tree[`tasks/${id}/task.yaml`] = [
      'version: 1',
      `title: Probe ${id}`,
      'verify:',
      '  argv:',
      `    - ${JSON.stringify(process.execPath)}`,
      `    - ${JSON.stringify(join(FIXTURES, 'tasks', 'world-verifier', 'verify.mjs'))}`,
      'timeoutMs: 15000',
      ...Object.keys(env).length === 0 ? [] : ['env:', ...Object.entries(env).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`)],
      '',
    ].join('\n')
    tree[`tasks/${id}/fixture/input.txt`] = `${id}\n`
  }
  for (const [relative, content] of Object.entries(tree)) {
    const path = join(root, relative)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
  return root
}

/**
 * Materialise one trial against the probe suite's evolve side.
 * @param context - the support context.
 * @param overrides - request fields to replace.
 * @returns the stored trial result.
 */
export async function runProbeTrial(
  context: HarnessTrialTestContext,
  overrides: Partial<TrialRequest> = {},
): Promise<TrialResult> {
  const suite = await context.ctx.harnessSuite.load(context.suiteRoot)
  const split = context.ctx.harnessSuite.split(suite, { heldOutRatio: 0.5, salt: 'trial-test' })
  const session = overrides.session ?? context.createSession()
  const revision = materializeRevision({ overlay: { summary: 'empty', ops: [] }, base: [], frozenRowIds: FROZEN_ROW_IDS })
  return context.ctx.harnessTrial.run({
    suite,
    split,
    which: 'evolve',
    revision,
    profile: 'headless',
    rolloutsPerTask: 1,
    ...overrides,
    session,
  })
}

/** Dispose every context and remove every temporary root allocated by this module. */
export async function disposeHarnessTrialFixtures(): Promise<void> {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
}

export { mountAgentLoopTestHarness }
