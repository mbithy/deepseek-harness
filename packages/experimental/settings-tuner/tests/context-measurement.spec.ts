/**
 * Behavior suite for the context half of a measurement: the tuner folds the child
 * Sessions its trial reported through the context report, and refuses an arm it
 * cannot fold instead of estimating a context.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ResolvedEntry, TrialId, TrialRequest, TrialResult } from '@deepseek-ai/dsh-harness-trial'
import type { TuneReport } from '../src/index.ts'
import { bootTunerWith, disposeTuner, ENTRIES, SUITE_PATH } from './support.ts'
import type { BootedTuner, ContextReportStub, StubProfile, TrialServiceStub } from './support.ts'

let booted: BootedTuner<TrialServiceStub> | undefined

afterEach(async () => {
  await disposeTuner(booted)
  booted = undefined
})

/**
 * A trial service that reports one task per named child Session, so a spec
 * decides which Sessions an arm claims.
 */
class ReportedSessionsTrial implements TrialServiceStub {
  /**
   * @param sessions - child Session ids the arm reports, one per task.
   */
  constructor(private readonly sessions: readonly (string | undefined)[]) {}

  /** {@inheritDoc TrialServiceStub.resolvedEntries} */
  resolvedEntries(): Promise<readonly ResolvedEntry[]> {
    return Promise.resolve(ENTRIES)
  }

  /** {@inheritDoc TrialServiceStub.defaultProfile} */
  defaultProfile(): string {
    return 'headless'
  }

  /**
   * Serve one arm whose tasks report the configured child Sessions.
   * @param request - the trial request the tuner issued.
   * @returns the trial result the tuner measures.
   */
  run(request: TrialRequest): Promise<TrialResult> {
    const [taskId] = request.split.evolve
    if (taskId === undefined) throw new Error('the fixture suite split to an empty evolve side')
    const usage = { inputTokens: 1_000, outputTokens: 0, totalTokens: 1_000 }
    const tasks = this.sessions.map(sessionId => ({
      taskId,
      passed: true,
      exitCode: 0,
      verifierExitCode: 0,
      evidence: '',
      usage,
      durationMs: 1,
      sessionId,
      rollouts: 1,
      passRate: 1,
    }))
    return Promise.resolve({
      id: brandString<TrialId>('trial-reported'),
      revisionId: request.revision.revisionId,
      suiteId: request.suite.id,
      which: request.which,
      tasks,
      score: 1,
      totalUsage: usage,
      durationMs: 1,
      startedAt: 1_000,
      completedAt: 1_001,
    })
  }
}

/**
 * Build the corpus stub a spec needs.
 * @param sessions - the Session profiles the corpus reports.
 * @returns the stub service value.
 */
function corpusOf(...sessions: StubProfile[]): ContextReportStub {
  return { corpus: () => Promise.resolve({ sessions }) }
}

/**
 * Boot the tuner over the given trial service and corpus and tune the fixture row.
 * @param trial - the trial service the composition provides.
 * @param corpus - the corpus the run folds its child Sessions through.
 * @returns the rejection or the report the run produced.
 */
async function tuneOneArm(
  trial: TrialServiceStub,
  corpus: ContextReportStub,
): Promise<TuneReport> {
  booted = await bootTunerWith(trial, corpus)
  return booted.ctx.settingsTuner.tune({
    rowId: 'tool-fs',
    configPath: 'readMaxBytes',
    candidates: [51_200],
    suitePath: SUITE_PATH,
    profile: 'headless',
    budget: { maxTokens: 10_000 },
    agent: booted.agent,
  })
}

describe('an arm whose child Sessions cannot be folded', () => {
  it('refuses an arm whose trial reported no child Session', async () => {
    const tuning = tuneOneArm(new ReportedSessionsTrial([undefined]), corpusOf())
    await expect(tuning).rejects.toMatchObject({ code: 'SETTINGS_TUNER_SESSION_MISSING' })
    await expect(tuning).rejects.toThrow('reported no child Session')
  })

  it('refuses a child Session the persisted corpus does not report', async () => {
    const tuning = tuneOneArm(new ReportedSessionsTrial(['child-session-a']), corpusOf())
    await expect(tuning).rejects.toMatchObject({ code: 'SETTINGS_TUNER_SESSION_MISSING' })
    await expect(tuning).rejects.toThrow('child-session-a')
  })

  it('refuses a child Session that recorded no request', async () => {
    const tuning = tuneOneArm(
      new ReportedSessionsTrial(['child-session-a']),
      corpusOf({ sessionId: 'child-session-a', requests: 0, contextBytes: 1_000 }),
    )
    await expect(tuning).rejects.toMatchObject({ code: 'SETTINGS_TUNER_SESSION_MISSING' })
    await expect(tuning).rejects.toThrow('recorded no request')
  })
})

describe('an arm the corpus can fold', () => {
  it('measures the request-weighted mean over every child Session it reported', async () => {
    const report = await tuneOneArm(
      new ReportedSessionsTrial(['child-session-a', 'child-session-b']),
      corpusOf(
        { sessionId: 'child-session-a', requests: 2, contextBytes: 1_000 },
        { sessionId: 'child-session-b', requests: 8, contextBytes: 2_000 },
      ),
    )

    // (1_000 * 2 + 2_000 * 8) / 10: busy Sessions weigh more than quiet ones.
    expect(report.arms[0]?.contextBytesPerRequest).toBe(1_800)
    expect(report.arms[0]?.contextRequests).toBe(10)
  })
})
