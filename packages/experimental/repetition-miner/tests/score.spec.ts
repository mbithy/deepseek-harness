/** The payoff score that ranks patterns instead of raw frequency. */

import { describe, expect, it } from 'vitest'
import { NOTE_SCORE_FACTOR, patternScore, stepWeight } from '../src/score.ts'
import type { ScoreInput } from '../src/score.ts'

/** One pattern with every score input defaulted, so each test changes only what it measures. */
function score(overrides: Partial<ScoreInput> = {}): number {
  return patternScore({
    class: 'script',
    steps: 3,
    occurrences: 10,
    sessions: 2,
    failureRate: 0,
    ...overrides,
  })
}

describe('patternScore', () => {
  it('ranks a moderate pattern spread across Sessions above a very frequent single-Session habit', () => {
    const habit = score({ occurrences: 200, sessions: 1 })
    const spread = score({ occurrences: 40, sessions: 6 })
    expect(spread).toBeGreaterThan(habit)
  })

  it('ranks the same pattern above itself with fewer steps, all else equal', () => {
    expect(score({ steps: 3 })).toBeGreaterThan(score({ steps: 1 }))
  })

  it('ranks a failing pattern above a never-failing one, all else equal, because failure is evidence', () => {
    expect(score({ failureRate: 0.2 })).toBeGreaterThan(score({ failureRate: 0 }))
  })

  it('treats a pattern with no attributable outcome as having no observed failure', () => {
    expect(score({ failureRate: undefined })).toBe(score({ failureRate: 0 }))
  })

  it('never lets a note outrank a script or a skill of equal occurrences and spread', () => {
    const worstNote = score({ class: 'note', steps: 1, failureRate: 1 })
    const bestScript = score({ class: 'script', steps: 2, failureRate: 0 })
    const bestSkill = score({ class: 'skill', steps: 2, failureRate: 0 })
    expect(worstNote).toBeLessThan(bestScript)
    expect(worstNote).toBeLessThan(bestSkill)
  })

  it('applies the documented formula', () => {
    // 16^0.5 * 3 sessions * stepWeight(3) * (1 + 0.25) = 4 * 3 * 2 * 1.25 = 30.
    expect(score({ occurrences: 16, sessions: 3, steps: 3, failureRate: 0.25 })).toBeCloseTo(30)
    const note = patternScore({ class: 'note', steps: 1, occurrences: 16, sessions: 3, failureRate: 0.25 })
    expect(note).toBeCloseTo(4 * 3 * 1 * 1.25 * NOTE_SCORE_FACTOR)
  })
})

describe('stepWeight', () => {
  it('weighs each step up to four extra steps', () => {
    expect(stepWeight(1)).toBe(1)
    expect(stepWeight(2)).toBe(1.5)
    expect(stepWeight(5)).toBe(3)
    expect(stepWeight(9)).toBe(3)
  })
})
