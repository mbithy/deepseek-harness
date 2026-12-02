/**
 * Behavior suite for one tuning run: the arm per ladder value, the Pareto
 * selection over outcome and context together, the notice that is emitted only
 * for a differing winner, and the budget that stops the ladder.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { bootTuner, disposeTuner, SUITE_PATH, tunerNotices } from './support.ts'
import type { BootedTuner, ScriptedRun } from './support.ts'

let booted: BootedTuner | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await disposeTuner(booted)
  booted = undefined
})

/** One scripted arm of 1,000 tokens with the given outcome and context. */
function run(score: number, contextBytes: number): ScriptedRun {
  return { score, totalTokens: 1_000, contextBytes, requests: 10 }
}

/** Build one tuning request against the fixture row. */
function tuneRequest(current: BootedTuner, candidates: readonly JsonValue[], maxTokens = 10_000) {
  return {
    rowId: 'tool-fs',
    configPath: 'readMaxBytes',
    candidates,
    suitePath: SUITE_PATH,
    profile: 'headless',
    budget: { maxTokens },
    agent: current.agent,
  }
}

describe('a completed tuning run', () => {
  it('selects the middle ladder value that wins on context at an equal score', async () => {
    booted = await bootTuner([run(1, 40_000), run(1, 30_000), run(1, 12_000)])
    const report = await booted.ctx.settingsTuner.tune(tuneRequest(booted, [4_096, 24_576, 51_200]))

    expect(report.status).toBe('tuned')
    expect(report.current).toBe(51_200)
    expect(report.arms.map(entry => entry.value)).toEqual([51_200, 4_096, 24_576])
    expect(report.arms.map(entry => entry.isCurrent)).toEqual([true, false, false])
    expect(report.arms.map(entry => entry.admissible)).toEqual([true, true, true])
    expect(report.winner?.value).toBe(24_576)
    expect(report.proposal?.value).toBe(24_576)
    expect(report.proposal?.overlayYaml).toContain('readMaxBytes: 24576')
    expect(report.notice).toBe('emitted')
    expect(report.spentTokens).toBe(3_000)
    expect(report.maxTokens).toBe(10_000)
    // The current value was measured once even though the ladder repeats it.
    expect(booted.trial.requests).toHaveLength(3)
  })

  it('keeps every sibling field of the tuned row in every arm', async () => {
    booted = await bootTuner([run(1, 40_000), run(1, 30_000), run(1, 12_000)])
    await booted.ctx.settingsTuner.tune(tuneRequest(booted, [4_096, 24_576, 51_200]))

    const measured: JsonValue[] = []
    for (const request of booted.trial.requests) {
      expect(request.revision.ops).toHaveLength(1)
      const [op] = request.revision.ops
      if (op === undefined || op.kind !== 'config') throw new Error('an arm is one config operation')
      expect(op.rowId).toBe('tool-fs')
      expect(op.config['readMaxLines']).toBe(2_000)
      expect(op.config['includeLineNumbers']).toBe(true)
      measured.push(op.config['readMaxBytes'] ?? null)
    }
    expect(measured).toEqual([51_200, 4_096, 24_576])
  })

  it('rejects a value that lowers context by lowering the score', async () => {
    booted = await bootTuner([run(1, 40_000), run(0.5, 10_000)])
    const report = await booted.ctx.settingsTuner.tune(tuneRequest(booted, [4_096]))

    expect(report.status).toBe('tuned')
    expect(report.arms[1]?.admissible).toBe(false)
    expect(report.winner?.isCurrent).toBe(true)
    expect(report.proposal).toBeUndefined()
    expect(report.notice).toBe('not-needed')
    expect(tunerNotices(booted.agent)).toHaveLength(0)
  })

  it('emits nothing at all when the winner equals the current value', async () => {
    booted = await bootTuner([run(1, 40_000)])
    const report = await booted.ctx.settingsTuner.tune(tuneRequest(booted, [51_200]))

    expect(report.status).toBe('tuned')
    expect(report.arms).toHaveLength(1)
    expect(report.winner?.isCurrent).toBe(true)
    expect(report.proposal).toBeUndefined()
    expect(report.notice).toBe('not-needed')
    expect(tunerNotices(booted.agent)).toHaveLength(0)
    // The ladder repeated the current value, so it was not measured twice.
    expect(booted.trial.requests).toHaveLength(1)
  })

  it('emits exactly one notice naming both values and both measured deltas', async () => {
    booted = await bootTuner([run(1, 40_000), run(1, 12_000)])
    const report = await booted.ctx.settingsTuner.tune(tuneRequest(booted, [24_576]))

    expect(report.notice).toBe('emitted')
    const notices = tunerNotices(booted.agent)
    expect(notices).toHaveLength(1)
    const notice = notices[0]
    if (notice === undefined) throw new Error('the run reported a notice but the agent holds none')
    expect(notice.text).toContain('row: tool-fs')
    expect(notice.text).toContain('field: readMaxBytes')
    expect(notice.text).toContain('current: 51200')
    expect(notice.text).toContain('proposed: 24576')
    expect(notice.text).toContain('trial_score: 1 -> 1 (0)')
    expect(notice.text).toContain('context_bytes_per_request: 40000 -> 12000 (-28000)')
    expect(notice.text).toContain('Nothing has been applied')
    expect(notice.summary).toContain('settings tuner: tool-fs.readMaxBytes 51200 -> 24576')
    expect(report.proposal?.reason).toContain('Chose readMaxBytes=24576')
  })
})

describe('the token budget', () => {
  it('stops the ladder and reports it instead of finishing silently', async () => {
    booted = await bootTuner([run(1, 40_000), run(1, 30_000)])
    const report = await booted.ctx.settingsTuner.tune(tuneRequest(booted, [4_096, 24_576, 8_192], 1_500))

    expect(report.status).toBe('budget-limited')
    expect(report.arms).toHaveLength(2)
    expect(report.spentTokens).toBe(2_000)
    expect(report.maxTokens).toBe(1_500)
    expect(report.winner).toBeUndefined()
    expect(report.proposal).toBeUndefined()
    expect(report.notice).toBe('not-needed')
    expect(tunerNotices(booted.agent)).toHaveLength(0)
    expect(booted.trial.requests).toHaveLength(2)
  })

  it('refuses a budget that is not a positive integer', async () => {
    booted = await bootTuner([])
    await expect(booted.ctx.settingsTuner.tune(tuneRequest(booted, [4_096], 0)))
      .rejects.toMatchObject({ code: 'SETTINGS_TUNER_INVALID_ARGUMENT' })
  })
})

describe('refusals', () => {
  it('names a row the composition does not resolve', async () => {
    booted = await bootTuner([])
    await expect(booted.ctx.settingsTuner.tune({ ...tuneRequest(booted, [4_096]), rowId: 'not-a-row' }))
      .rejects.toMatchObject({ code: 'SETTINGS_TUNER_UNKNOWN_ROW' })
  })

  it('names a field the row config does not carry', async () => {
    booted = await bootTuner([])
    await expect(booted.ctx.settingsTuner.tune({ ...tuneRequest(booted, [4_096]), configPath: 'notAField' }))
      .rejects.toMatchObject({ code: 'SETTINGS_TUNER_UNKNOWN_FIELD' })
  })

  it('refuses an empty ladder', async () => {
    booted = await bootTuner([])
    await expect(booted.ctx.settingsTuner.tune(tuneRequest(booted, [])))
      .rejects.toMatchObject({ code: 'SETTINGS_TUNER_INVALID_ARGUMENT' })
  })
})

describe('cancellation', () => {
  it("forwards the caller's signal to every arm's trial", async () => {
    booted = await bootTuner([run(1, 40_000), run(1, 12_000)])
    const controller = new AbortController()

    await booted.ctx.settingsTuner.tune({ ...tuneRequest(booted, [24_576]), signal: controller.signal })

    expect(booted.trial.requests.map(request => request.signal))
      .toEqual([controller.signal, controller.signal])
  })
})

describe('the change notice delivery', () => {
  it('reports a failed delivery and keeps the measured proposal', async () => {
    booted = await bootTuner([run(1, 40_000), run(1, 12_000)])
    const warnings: string[] = []
    booted.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof booted.ctx.logger.warn
    vi.spyOn(booted.agent, 'inject').mockImplementation(() => {
      throw new Error('inbox closed')
    })

    const report = await booted.ctx.settingsTuner.tune(tuneRequest(booted, [24_576]))

    // A delivery failure costs the notice, not the measurement the caller paid for.
    expect(report.notice).toBe('failed')
    expect(report.winner?.value).toBe(24_576)
    expect(report.proposal?.value).toBe(24_576)
    expect(tunerNotices(booted.agent)).toHaveLength(0)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('could not deliver the notice')
    expect(warnings[0]).toContain('inbox closed')
  })

  it('keeps the text of a delivery failure that is not an Error', async () => {
    booted = await bootTuner([run(1, 40_000), run(1, 12_000)])
    const warnings: string[] = []
    booted.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof booted.ctx.logger.warn
    vi.spyOn(booted.agent, 'inject').mockImplementation(() => {
      throw 'settings inbox closed'
    })

    const report = await booted.ctx.settingsTuner.tune(tuneRequest(booted, [24_576]))

    expect(report.notice).toBe('failed')
    expect(warnings[0]?.endsWith('settings inbox closed')).toBe(true)
  })
})
