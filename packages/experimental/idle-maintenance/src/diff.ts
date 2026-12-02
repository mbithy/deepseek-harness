/**
 * Change detection between two passes: which promotion-gated patterns are new,
 * and which ones started failing.
 * @module @deepseek-ai/dsh-idle-maintenance/diff
 */

import type { GatedPatternRow } from './types.ts'

/**
 * Failure fraction at or above which a pattern's failure becomes reportable.
 *
 * A repetition that fails a quarter of the time is not a procedure worth
 * capturing, which is the promotion gate's outcome rule
 * (`plans/2026-11-27-crsi/skill-induction.md` §4). A pass reports a pattern when
 * its fraction rises across this line, not on every fraction change, so an
 * ordinary fluctuation stays quiet.
 */
export const FAILURE_RATE_ALERT = 0.25

/** What one pass found new or newly failing in a digest. */
export interface DigestChanges {
  /** Gated rows absent from the previous digest. */
  readonly newPatterns: readonly GatedPatternRow[]
  /** Known rows whose failure fraction rose across {@link FAILURE_RATE_ALERT}. */
  readonly failureCrossings: readonly GatedPatternRow[]
}

/**
 * Compare the current gated rows with the previous digest.
 *
 * A row is new when its pattern id was absent from the previous digest, and a
 * crossing when its failure fraction reaches {@link FAILURE_RATE_ALERT} while
 * the previous fraction was absent or below it. A row that disappeared is not a
 * change: the digest is a bounded projection, so a drop can mean the pattern
 * fell below the promotion gate or out of the row bound.
 *
 * @param previous - rows the last successful pass stored.
 * @param current - rows the child reported for this pass.
 * @returns the new rows and the crossing rows, each in current order.
 */
export function diffGatedPatterns(
  previous: readonly GatedPatternRow[],
  current: readonly GatedPatternRow[],
): DigestChanges {
  const known = new Map(previous.map(row => [row.id, row]))
  const newPatterns: GatedPatternRow[] = []
  const failureCrossings: GatedPatternRow[] = []
  for (const row of current) {
    const before = known.get(row.id)
    if (before === undefined) {
      newPatterns.push(row)
      continue
    }
    const crossed = row.failureRate !== null
      && row.failureRate >= FAILURE_RATE_ALERT
      && (before.failureRate === null || before.failureRate < FAILURE_RATE_ALERT)
    if (crossed) failureCrossings.push(row)
  }
  return { newPatterns, failureCrossings }
}
