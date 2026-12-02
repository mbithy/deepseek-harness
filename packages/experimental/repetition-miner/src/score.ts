/**
 * Ranking of one pattern by estimated payoff rather than raw frequency.
 *
 * Frequency ranks whatever a user does most, which is usually the harness's own
 * loops and shell boilerplate. Payoff ranks the pattern worth capturing: how
 * often it recurs, how widely it spread, how much procedure one occurrence
 * carries, and whether it fails. The formula is
 * `occurrences^0.5 * spread * stepWeight * (1 + failureRate)`, with a note
 * scaled by {@link NOTE_SCORE_FACTOR}.
 *
 * - The square root keeps a very frequent single-Session habit below a
 *   moderate one repeated across Sessions.
 * - `spread` is the distinct Session count: one long Session is a loop, many
 *   Sessions are a habit.
 * - `stepWeight` credits the procedure a longer window captures. For a request
 *   cluster it credits the longest listed handling, because the cluster's
 *   procedure is the handling it carries.
 * - `(1 + failureRate)` treats a failing shape as evidence the repetition is not
 *   working, which is exactly the judgement pattern worth capturing; a pattern
 *   with no attributable outcome counts as no observed failure.
 * - A note is scaled down because a single call or an unstable handling is
 *   recorded to be ignored. A script and a tool keep the full weight: both are
 *   cheap artifacts, unlike a skill whose description costs catalog bytes.
 * @module @deepseek-ai/dsh-repetition-miner/score
 */

import type { PatternClass } from './types.ts'

/** Weight applied to a `note`; a single repeated call is not a procedure. */
export const NOTE_SCORE_FACTOR = 0.25

/** Longest step count that still adds weight; a longer window is already a procedure. */
const MAX_WEIGHTED_STEPS = 5

/** Everything the score needs from one pattern. */
export interface ScoreInput {
  /** Artifact class selected by the step composition. */
  readonly class: PatternClass
  /** Step count. */
  readonly steps: number
  /** Occurrence count. */
  readonly occurrences: number
  /** Distinct Session count. */
  readonly sessions: number
  /** Failure fraction, or undefined when no occurrence had a recorded outcome. */
  readonly failureRate: number | undefined
}

/**
 * Weight one window's step count.
 *
 * @param steps - step count.
 * @returns `1 + 0.5 * min(steps - 1, 4)`, so 1 step weighs 1 and 5 or more steps weigh 3.
 */
export function stepWeight(steps: number): number {
  return 1 + 0.5 * Math.min(Math.max(steps, 1) - 1, MAX_WEIGHTED_STEPS - 1)
}

/**
 * Rank one pattern by estimated payoff.
 *
 * @param input - the pattern's class, step count, occurrences, spread, and failure rate.
 * @returns the score; higher is a better candidate for promotion.
 */
export function patternScore(input: ScoreInput): number {
  const failure = input.failureRate ?? 0
  const classFactor = input.class === 'note' ? NOTE_SCORE_FACTOR : 1
  return Math.sqrt(input.occurrences)
    * input.sessions
    * stepWeight(input.steps)
    * (1 + failure)
    * classFactor
}
