import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { splitSuite } from '../src/split.ts'
import type { SuiteId, SuiteSplit, TaskId } from '../src/types.ts'
import {
  createHarnessSuiteTestContext,
  disposeHarnessSuiteFixtures,
} from './support.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const MINI = join(FIXTURES, 'mini-suite')
const ONE_TASK = join(FIXTURES, 'one-task-suite')

afterEach(disposeHarnessSuiteFixtures)

/** Run one failing selection and return its error. */
function thrown(call: () => unknown): HarnessError {
  try {
    call()
  } catch (error) {
    if (error instanceof HarnessError) return error
    throw error
  }
  throw new Error('expected the call to throw a HarnessError')
}

describe('ctx.harnessSuite', () => {
  it('selects declared tasks on both sides of a split', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const suite = await ctx.harnessSuite.load(MINI)
    const split = ctx.harnessSuite.split(suite, { heldOutRatio: 0.5, salt: 's' })
    expect(split.evolve).toHaveLength(1)
    expect(split.heldOut).toHaveLength(1)
    expect(ctx.harnessSuite.select(split, 'evolve').map(task => task.id)).toEqual(split.evolve)
    expect(ctx.harnessSuite.select(split, 'heldOut').map(task => task.id)).toEqual(split.heldOut)
  })

  it('resolves an explicit declared id', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const suite = await ctx.harnessSuite.load(MINI)
    const split = ctx.harnessSuite.split(suite, { heldOutRatio: 0.5, salt: 's' })
    const [evolveId] = split.evolve
    expect(ctx.harnessSuite.select(split, 'evolve', [evolveId!]).map(task => task.id)).toEqual([evolveId])
    expect(ctx.harnessSuite.select(split, 'evolve', [])).toEqual([])
  })

  it('rejects an id the split does not declare', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const suite = await ctx.harnessSuite.load(MINI)
    const split = ctx.harnessSuite.split(suite, { heldOutRatio: 0.5, salt: 's' })
    const error = thrown(() => ctx.harnessSuite.select(split, 'evolve', [brandString<TaskId>('nope')]))
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('nope')
  })

  it('rejects a split id absent from the loaded suite', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const suite = await ctx.harnessSuite.load(MINI)
    const stale: SuiteSplit = {
      suiteId: suite.id,
      evolve: [brandString<TaskId>('ghost')],
      heldOut: [],
    }
    const error = thrown(() => ctx.harnessSuite.select(stale, 'evolve'))
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('ghost')
  })

  it('rejects a split whose suite was never loaded', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const split: SuiteSplit = {
      suiteId: brandString<SuiteId>('unloaded'),
      evolve: [],
      heldOut: [],
    }
    const error = thrown(() => ctx.harnessSuite.select(split, 'evolve'))
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('not loaded')
  })

  it('delegates the split algorithm unchanged', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const suite = await ctx.harnessSuite.load(MINI)
    const request = { heldOutRatio: 0.5, salt: 'campaign-a' }
    expect(ctx.harnessSuite.split(suite, request)).toEqual(splitSuite({ suite, ...request }))
  })

  it('caches one suite per canonical root', async () => {
    const ctx = await createHarnessSuiteTestContext()
    const first = await ctx.harnessSuite.load(MINI)
    const second = await ctx.harnessSuite.load(MINI)
    expect(second).toBe(first)
  })

  it('does not cache a rejected load', async () => {
    const ctx = await createHarnessSuiteTestContext()
    await expect(ctx.harnessSuite.load(ONE_TASK)).rejects.toMatchObject({ code: 'HARNESS_SUITE_UNSPLITTABLE' })
    await expect(ctx.harnessSuite.load(ONE_TASK)).rejects.toMatchObject({ code: 'HARNESS_SUITE_UNSPLITTABLE' })
  })

  it('removes the service on fiber disposal', async () => {
    const ctx = await createHarnessSuiteTestContext()
    expect(ctx.get('harnessSuite')).toBeDefined()
    await ctx.fiber.dispose()
    expect(ctx.get('harnessSuite')).toBeUndefined()
  })
})
