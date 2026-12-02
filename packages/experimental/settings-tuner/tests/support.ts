/**
 * Test support for the settings tuner: a scripted trial service, a corpus stub
 * that reports only what the tuner reads, a real suite on disk, and a booted
 * composition with a real Agent whose inbox holds the change notice.
 */

import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestHarness, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import HarnessSuiteService from '@deepseek-ai/dsh-harness-suite'
import type {
  ResolvedEntry,
  TrialId,
  TrialRequest,
  TrialResult,
  TrialTaskResult,
} from '@deepseek-ai/dsh-harness-trial'
import { SessionId } from '@deepseek-ai/dsh-session'
import SettingsTunerService from '../src/index.ts'
import type { Config as TunerConfig } from '../src/index.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'

/** The two-task suite every spec loads; it lives under `tests/fixtures`. */
export const SUITE_PATH = join(import.meta.dirname, 'fixtures', 'suite')

/** One composition row set the tuner resolves as its base. */
export const ENTRIES: readonly ResolvedEntry[] = [
  {
    id: 'tool-fs',
    name: 'cordis:@deepseek-ai/dsh-tool-fs',
    config: { readMaxBytes: 51_200, readMaxLines: 2_000, includeLineNumbers: true },
    disabled: false,
  },
  { id: 'plan-mode', name: 'cordis:@deepseek-ai/dsh-plan-mode', config: {}, disabled: false },
]

/** One scripted arm: the outcome and the context a stub trial reports. */
export interface ScriptedRun {
  /** Mean per-task pass rate the arm's trial reports. */
  readonly score: number
  /** Provider tokens the arm's trial spent. */
  readonly totalTokens: number
  /** Mean message-text bytes per request of the arm's child Session. */
  readonly contextBytes: number
  /** Request observations the child Session recorded. */
  readonly requests: number
}

/** One profiled child Session the corpus stub reports. */
export interface StubProfile {
  /** Stored Session id. */
  readonly sessionId: string
  /** Request observations. */
  readonly requests: number
  /** Mean message-text bytes per request. */
  readonly contextBytes: number
}

/**
 * The `ctx.harnessTrial` surface the tuner and its tool read, so a spec can
 * script the arms and the child Sessions they report.
 */
export interface TrialServiceStub {
  /**
   * Resolved composition the tuner patches.
   * @returns the fixed entry list.
   */
  resolvedEntries(): Promise<readonly ResolvedEntry[]>
  /**
   * Profile the tuner's tool falls back to.
   * @returns the fixture profile name.
   */
  defaultProfile(): string
  /**
   * Serve one arm.
   * @param request - the trial request the tuner issued.
   * @returns the trial result the tuner measures.
   */
  run(request: TrialRequest): Promise<TrialResult>
}

/**
 * Scripted `ctx.harnessTrial`. The tuner is its only caller, so this stub
 * records every request and serves one scripted arm per run; nothing here
 * reaches a child process or a model.
 */
export class TrialStub implements TrialServiceStub {
  /** Every trial request the tuner issued, in run order. */
  readonly requests: TrialRequest[] = []

  /** Arms served in order; a missing entry is a defect in the spec. */
  readonly script: ScriptedRun[]

  private readonly profiles: StubProfile[] = []

  /**
   * @param entries - resolved composition the tuner reads its base from.
   * @param script - one scripted arm per planned run.
   */
  constructor(
    private readonly entries: readonly ResolvedEntry[],
    script: readonly ScriptedRun[],
  ) {
    this.script = [...script]
  }

  /**
   * Resolved composition the tuner patches.
   * @returns the fixed entry list.
   */
  resolvedEntries(): Promise<readonly ResolvedEntry[]> {
    return Promise.resolve(this.entries)
  }

  /**
   * Profile the tuner's tool falls back to.
   * @returns the fixture profile name.
   */
  defaultProfile(): string {
    return 'headless'
  }

  /**
   * Every child Session profile the corpus stub must serve.
   * @returns one profile per served arm.
   */
  measuredProfiles(): readonly StubProfile[] {
    return this.profiles
  }

  /**
   * Serve one scripted arm and report one child Session for it.
   * @param request - the trial request the tuner issued.
   * @returns the trial result the tuner measures.
   */
  run(request: TrialRequest): Promise<TrialResult> {
    this.requests.push(request)
    const step = this.script.shift()
    if (step === undefined) {
      throw new Error(`settings-tuner trial stub: no scripted arm left for run ${String(this.requests.length)}`)
    }
    const sessionId = `child-session-${String(this.requests.length)}`
    this.profiles.push({ sessionId, requests: step.requests, contextBytes: step.contextBytes })
    const usage = { inputTokens: step.totalTokens, outputTokens: 0, totalTokens: step.totalTokens }
    const tasks: TrialTaskResult[] = request.split.evolve.map(taskId => ({
      taskId,
      passed: step.score === 1,
      exitCode: 0,
      verifierExitCode: 0,
      evidence: '',
      usage,
      durationMs: 1,
      sessionId,
      rollouts: 1,
      passRate: step.score,
    }))
    return Promise.resolve({
      id: brandString<TrialId>(`trial-${String(this.requests.length)}`),
      revisionId: request.revision.revisionId,
      suiteId: request.suite.id,
      which: request.which,
      tasks,
      score: step.score,
      totalUsage: usage,
      durationMs: 1,
      startedAt: 1_000,
      completedAt: 1_001,
    })
  }
}

/** A booted tuner composition and the fixtures its specs need. */
export interface BootedTuner<TTrial extends TrialServiceStub = TrialStub> {
  /** Booted context. */
  readonly ctx: Context
  /** The scripted trial service the composition provided. */
  readonly trial: TTrial
  /** Real Agent that owns a run and receives its notice. */
  readonly agent: Agent
  /** Temporary root the caller removes on teardown. */
  readonly root: string
}

/** The corpus report stub, built from the trial stub's measured Sessions. */
export interface ContextReportStub {
  /**
   * Report the Sessions the trial stub measured.
   * @returns the corpus report the tuner reads Session profiles from.
   */
  corpus: () => Promise<{ sessions: readonly StubProfile[] }>
}

/**
 * Build the corpus stub the tuner's context arm reads.
 * @param trial - the trial stub whose measured Sessions it reports.
 * @returns the stub service value.
 */
export function contextReportStub(trial: TrialStub): ContextReportStub {
  return { corpus: () => Promise.resolve({ sessions: trial.measuredProfiles() }) }
}

/**
 * Boot the agent spine, a real suite loader, the scripted trial service, and the
 * tuner, then create the agent one run reports to.
 * @param script - one scripted arm per planned run.
 * @param config - tuner configuration merged over the fixture split values.
 * @returns the booted composition; the caller disposes it and removes `root`.
 */
export async function bootTuner(
  script: readonly ScriptedRun[],
  config: Partial<TunerConfig> = {},
): Promise<BootedTuner> {
  const trial = new TrialStub(ENTRIES, script)
  return bootTunerWith(trial, contextReportStub(trial), config)
}

/**
 * Boot the same composition over a spec-supplied trial service and corpus, so a
 * spec can report child Sessions the tuner cannot fold.
 * @param trial - the trial service the composition provides.
 * @param corpus - the corpus report the composition provides.
 * @param config - tuner configuration merged over the fixture split values.
 * @returns the booted composition; the caller disposes it and removes `root`.
 */
export async function bootTunerWith<TTrial extends TrialServiceStub>(
  trial: TTrial,
  corpus: ContextReportStub,
  config: Partial<TunerConfig> = {},
): Promise<BootedTuner<TTrial>> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-settings-tuner-')))
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(HarnessSuiteService)
  ctx.provide('harnessTrial', trial)
  ctx.provide('contextReport', corpus)
  await ctx.plugin(SettingsTunerService, { heldOutRatio: 0.5, salt: 'settings-tuner-test', ...config })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(['hang']))
  const agent = await harness.create(SessionId('tuner-owner'), { provider: 'mock', model: 'mock' })
  return { ctx, trial, agent, root }
}

/**
 * Dispose one booted composition and remove its temporary root.
 * @param booted - the composition to tear down.
 */
export async function disposeTuner(booted: BootedTuner<TrialServiceStub> | undefined): Promise<void> {
  if (booted === undefined) return
  await booted.ctx.fiber.dispose()
  await rm(booted.root, { recursive: true, force: true })
}

/**
 * The change notices an agent holds for its next step.
 * @param agent - agent whose inbox to read.
 * @returns each notice's text and its one-line summary.
 */
export function tunerNotices(agent: Agent): { text: string; summary: string }[] {
  const found: { text: string; summary: string }[] = []
  for (const message of agent.inbox.nextStep) {
    if (message.source.kind !== 'settings-tuner') continue
    found.push({
      text: message.content.map(block => (block.type === 'text' ? block.text : '')).join(''),
      summary: message.source.form === 'notice' ? message.source.summary : '',
    })
  }
  return found
}
