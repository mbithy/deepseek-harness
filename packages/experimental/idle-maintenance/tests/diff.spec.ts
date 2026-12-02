/**
 * Change detection between two passes: which gated patterns are new, which ones
 * crossed the failure alert, and which stay quiet.
 */

import { describe, expect, it } from 'vitest'
import { diffGatedPatterns, FAILURE_RATE_ALERT } from '../src/diff.ts'
import { gatedRow } from './support.ts'

describe('gated-pattern diff', () => {
  it('reports a pattern the previous digest did not hold', () => {
    const changes = diffGatedPatterns([], [gatedRow()])
    expect(changes.newPatterns.map(row => row.id)).toEqual(['pattern-1'])
    expect(changes.failureCrossings).toEqual([])
  })

  it('reports a crossing from an absent failure fraction and from one below the alert', () => {
    const fromAbsent = diffGatedPatterns(
      [gatedRow({ id: 'pattern-absent', failureRate: null })],
      [gatedRow({ id: 'pattern-absent', failureRate: FAILURE_RATE_ALERT })],
    )
    expect(fromAbsent.failureCrossings.map(row => row.id)).toEqual(['pattern-absent'])

    const fromBelow = diffGatedPatterns(
      [gatedRow({ id: 'pattern-below', failureRate: 0.1 })],
      [gatedRow({ id: 'pattern-below', failureRate: 0.5 })],
    )
    expect(fromBelow.failureCrossings.map(row => row.id)).toEqual(['pattern-below'])
  })

  it('stays quiet for a pattern already above the alert or one that improved', () => {
    const alreadyFailing = diffGatedPatterns(
      [gatedRow({ id: 'pattern-failing', failureRate: 0.5 })],
      [gatedRow({ id: 'pattern-failing', failureRate: 0.6 })],
    )
    expect(alreadyFailing.failureCrossings).toEqual([])

    const improved = diffGatedPatterns(
      [gatedRow({ id: 'pattern-failing', failureRate: 0.5 })],
      [gatedRow({ id: 'pattern-failing', failureRate: 0.1 })],
    )
    expect(improved.failureCrossings).toEqual([])
  })

  it('ignores a pattern whose current failure fraction is absent', () => {
    const changes = diffGatedPatterns(
      [gatedRow({ id: 'pattern-quiet', failureRate: 0.5 })],
      [gatedRow({ id: 'pattern-quiet', failureRate: null })],
    )
    expect(changes).toEqual({ newPatterns: [], failureCrossings: [] })
  })

  it('does not report a pattern that fell out of the bounded digest', () => {
    expect(diffGatedPatterns([gatedRow()], [])).toEqual({ newPatterns: [], failureCrossings: [] })
  })
})
