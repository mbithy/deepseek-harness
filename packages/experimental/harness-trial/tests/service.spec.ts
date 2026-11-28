/** The trial service: events, stored results, rollouts, and its failure modes. */

import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { assertFrozenRowsResolved, FROZEN_ROW_IDS, REQUIRED_FROZEN_ROW_IDS } from '../src/index.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  createHarnessTrialTestContext,
  createTempRoot,
  disposeHarnessTrialFixtures,
  runProbeTrial,
} from './support.ts'

afterEach(disposeHarnessTrialFixtures)

/** Capture one rejected call and return its coded failure. */
async function rejection(run: () => Promise<unknown>): Promise<HarnessError> {
  try {
    await run()
  } catch (error) {
    if (error instanceof HarnessError) return error
    throw error
  }
  throw new Error('expected the call to be refused')
}

/** Run one operation that must be refused and return its stable code. */
function refusalCode(run: () => void): string {
  try {
    run()
  } catch (error) {
    if (error instanceof HarnessError) return error.code
    throw error
  }
  throw new Error('expected the operation to be refused')
}

/** Trial event types in append order. */
function trialEventTypes(events: readonly SessionEvent[]): string[] {
  return events.flatMap(event => event.type.startsWith('harness-trial/') ? [event.type] : [])
}

describe('ctx.harnessTrial events', () => {
  it('appends started, one task record, and completed, all log-only', async () => {
    const context = await createHarnessTrialTestContext()
    const result = await runProbeTrial(context)
    expect(trialEventTypes(context.events)).toEqual([
      'harness-trial/started',
      'harness-trial/task',
      'harness-trial/completed',
    ])
    for (const event of context.events) {
      expect(event.surfaceOp).toBeUndefined()
    }
    const started = context.events.find(event => event.type === 'harness-trial/started')
    expect(started?.type === 'harness-trial/started' && started.data.taskIds).toEqual(result.tasks.map(task => task.taskId))
    expect(result.score).toBe(1)
  })

  it('stores the trial and replays it by id', async () => {
    const context = await createHarnessTrialTestContext()
    const result = await runProbeTrial(context)
    const stored = context.ctx.harnessTrial.get(result.id)
    expect(stored).toEqual(result)
    expect(stored?.tasks).toHaveLength(1)
    expect(stored?.totalUsage).toEqual({ inputTokens: 11, outputTokens: 7, totalTokens: 18 })
  })

  it('reports a sample, not a measurement, when every task runs once', async () => {
    const context = await createHarnessTrialTestContext()
    const result = await runProbeTrial(context)
    expect(result.tasks[0]?.rollouts).toBe(1)
    expect(result.tasks[0]?.passRate).toBe(1)
    expect(result.score).toBe(result.tasks[0]?.passRate)
  })
})

describe('ctx.harnessTrial rollouts', () => {
  it('scores a task by the mean pass rate over its rollouts', async () => {
    const counter = join(await createTempRoot(), 'counter.txt')
    await writeFile(counter, '0')
    const context = await createHarnessTrialTestContext({ fakeMode: 'counter', taskEnv: { FAKE_COUNTER: counter } })
    const result = await runProbeTrial(context, { rolloutsPerTask: 2 })
    const task = result.tasks[0]
    expect(task?.rollouts).toBe(2)
    expect(task?.passRate).toBe(0.5)
    expect(task?.passed).toBe(false)
    expect(result.score).toBe(0.5)
  })
})

describe('ctx.harnessTrial failure modes', () => {
  it('fails the trial when a successful child reports no usage', async () => {
    const context = await createHarnessTrialTestContext({ fakeMode: 'no-usage' })
    expect((await rejection(() => runProbeTrial(context))).code).toBe('HARNESS_USAGE_MISSING')
  })

  it('keeps a failed child as a failed task with its exit code and evidence', async () => {
    const context = await createHarnessTrialTestContext({ fakeMode: 'fail' })
    const result = await runProbeTrial(context)
    expect(result.tasks[0]?.passed).toBe(false)
    expect(result.tasks[0]?.exitCode).toBe(2)
    expect(result.score).toBe(0)
  })

  it('refuses to resolve the composition without a live Loader', async () => {
    const context = await createHarnessTrialTestContext()
    expect((await rejection(() => context.ctx.harnessTrial.resolvedEntries())).code)
      .toBe('HARNESS_CANDIDATE_UNRESOLVED')
  })

  it('refuses an already-aborted trial', async () => {
    const context = await createHarnessTrialTestContext()
    const controller = new AbortController()
    controller.abort()
    expect((await rejection(() => runProbeTrial(context, { signal: controller.signal }))).code)
      .toBe('HARNESS_TRIAL_ABORTED')
  })

  it('fails at load when a required frozen row does not resolve', () => {
    const entries = REQUIRED_FROZEN_ROW_IDS
      .filter(id => id !== 'approval')
      .map(id => ({ id, name: '@deepseek-ai/dsh-x', disabled: false, config: {} }))
    expect(refusalCode(() => { assertFrozenRowsResolved(entries) })).toBe('HARNESS_FROZEN_ROW_UNRESOLVED')
    expect(() => {
      assertFrozenRowsResolved(
        REQUIRED_FROZEN_ROW_IDS.map(id => ({ id, name: '@deepseek-ai/dsh-x', disabled: false, config: {} })),
      )
    }).not.toThrow()
  })

  it('refuses a rollout count that is not a positive integer', async () => {
    const context = await createHarnessTrialTestContext()
    expect((await rejection(() => runProbeTrial(context, { rolloutsPerTask: 0 }))).code).toBe('HARNESS_TRIAL_CONFIG')
  })

  it('names every required frozen row in the package set', () => {
    expect(FROZEN_ROW_IDS).toContain('permission')
    expect(FROZEN_ROW_IDS).toContain('approval')
    expect(REQUIRED_FROZEN_ROW_IDS).not.toContain('improvement-memory')
  })
})
