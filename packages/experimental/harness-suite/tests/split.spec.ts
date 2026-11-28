import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { splitSuite } from '../src/split.ts'
import type { HarnessSuite, SuiteId, TaskId } from '../src/types.ts'

/** Build a suite from task ids in the given declaration order. */
function suite(ids: readonly string[], suiteId = 'probe'): HarnessSuite {
  return {
    id: brandString<SuiteId>(suiteId),
    root: '/probe',
    description: undefined,
    tasks: ids.map(id => ({
      id: brandString<TaskId>(id),
      title: id,
      instruction: `do ${id}`,
      verify: { argv: ['node', 'verify.mjs'] },
      timeoutMs: 1000,
      env: {},
      fixtureDir: undefined,
    })),
  }
}

/** Run one failing split and return its error. */
function thrown(call: () => unknown): HarnessError {
  try {
    call()
  } catch (error) {
    if (error instanceof HarnessError) return error
    throw error
  }
  throw new Error('expected the call to throw a HarnessError')
}

describe('splitSuite', () => {
  it('is stable for one task set and one salt', () => {
    const first = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: 'campaign-a' })
    const second = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: 'campaign-a' })
    expect(first).toEqual(second)
    expect(first).toEqual({
      suiteId: brandString<SuiteId>('probe'),
      heldOut: [brandString<TaskId>('b'), brandString<TaskId>('c')],
      evolve: [brandString<TaskId>('d'), brandString<TaskId>('a')],
    })
  })

  it('does not depend on task declaration order', () => {
    const forward = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: 'campaign-a' })
    const reversed = splitSuite({ suite: suite(['d', 'c', 'b', 'a']), heldOutRatio: 0.5, salt: 'campaign-a' })
    expect(reversed).toEqual(forward)
    expect(reversed.heldOut).toEqual([brandString<TaskId>('b'), brandString<TaskId>('c')])
    expect(reversed.evolve).toEqual([brandString<TaskId>('d'), brandString<TaskId>('a')])
  })

  it('pins the split of a second salt to the documented algorithm', () => {
    const one = splitSuite({ suite: suite(['a', 'b', 'c', 'd', 'e', 'f']), heldOutRatio: 0.5, salt: 'salt-one' })
    const two = splitSuite({ suite: suite(['a', 'b', 'c', 'd', 'e', 'f']), heldOutRatio: 0.5, salt: 'salt-two' })
    expect(one.heldOut).toEqual([brandString<TaskId>('a'), brandString<TaskId>('f'), brandString<TaskId>('e')])
    expect(one.evolve).toEqual([brandString<TaskId>('b'), brandString<TaskId>('c'), brandString<TaskId>('d')])
    expect(two.heldOut).toEqual([brandString<TaskId>('e'), brandString<TaskId>('a'), brandString<TaskId>('f')])
    expect(two.evolve).toEqual([brandString<TaskId>('d'), brandString<TaskId>('b'), brandString<TaskId>('c')])
  })

  it('keeps at least one task on each side', () => {
    const split = splitSuite({ suite: suite(['a', 'b']), heldOutRatio: 0.5, salt: 'campaign-a' })
    expect(split.heldOut).toHaveLength(1)
    expect(split.evolve).toHaveLength(1)
    const narrow = splitSuite({ suite: suite(['a', 'b']), heldOutRatio: 0.01, salt: 'campaign-a' })
    expect(narrow.heldOut).toHaveLength(1)
    const wide = splitSuite({ suite: suite(['a', 'b']), heldOutRatio: 0.99, salt: 'campaign-a' })
    expect(wide.evolve).toHaveLength(1)
  })

  it('can move a held-out boundary when the suite gains a task', () => {
    const before = splitSuite({ suite: suite(['a', 'b', 'c', 'd']), heldOutRatio: 0.5, salt: 'campaign-a' })
    const after = splitSuite({ suite: suite(['a', 'b', 'c', 'd', 'e']), heldOutRatio: 0.5, salt: 'campaign-a' })
    expect(before.heldOut).toEqual([brandString<TaskId>('b'), brandString<TaskId>('c')])
    expect(before.evolve).toEqual([brandString<TaskId>('d'), brandString<TaskId>('a')])
    expect(after.heldOut).toEqual([brandString<TaskId>('b'), brandString<TaskId>('c'), brandString<TaskId>('d')])
    expect(after.evolve).toEqual([brandString<TaskId>('a'), brandString<TaskId>('e')])
    expect(after.heldOut.filter(id => !before.heldOut.includes(id))).toEqual([brandString<TaskId>('d')])
  })

  it('rejects a suite with fewer than two tasks', () => {
    expect(thrown(() => splitSuite({ suite: suite(['a']), heldOutRatio: 0.5, salt: 'campaign-a' })))
      .toMatchObject({ code: 'HARNESS_SUITE_UNSPLITTABLE' })
    expect(thrown(() => splitSuite({ suite: suite([]), heldOutRatio: 0.5, salt: 'campaign-a' })))
      .toMatchObject({ code: 'HARNESS_SUITE_UNSPLITTABLE' })
  })

  it('rejects a held-out ratio outside the open unit interval', () => {
    const narrow = thrown(() => splitSuite({ suite: suite(['a', 'b']), heldOutRatio: 0, salt: 'campaign-a' }))
    expect(narrow.code).toBe('HARNESS_SUITE_INVALID')
    expect(narrow.message).toContain('heldOutRatio')
    const wide = thrown(() => splitSuite({ suite: suite(['a', 'b']), heldOutRatio: 1, salt: 'campaign-a' }))
    expect(wide.code).toBe('HARNESS_SUITE_INVALID')
    expect(wide.message).toContain('heldOutRatio')
  })
})
