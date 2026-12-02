/**
 * The child scan protocol: the promotion gate that selects the rows the child
 * reports, the bound applied to each pattern's display text, and the zod schema
 * that validates a child's stdout before the pass trusts it.
 * @module @deepseek-ai/dsh-idle-maintenance/protocol
 */

import { z } from 'zod'
import type { ZodType } from 'zod'
import type { GatedPatternRow, ScanSummary } from './types.ts'

/**
 * Occurrences a pattern needs before it may be reported.
 *
 * This is the promotion gate of the skill-induction design
 * (`plans/2026-11-27-crsi/skill-induction.md` §4): a sequence must recur at
 * least three times across at least two Sessions, so one long Session cannot
 * promote a habit. The gate is the plan's rule rather than a deployment choice,
 * so it is a fixed constant here; the miner's own occurrence floor is lower
 * because the miner records before it promotes.
 */
export const PROMOTION_MIN_OCCURRENCES = 3

/** Distinct Sessions a pattern needs before it may be reported; the plan's second gate field. */
export const PROMOTION_MIN_SESSIONS = 2

/**
 * Most gated rows one child summary carries.
 *
 * The digest compares pass-to-pass membership by pattern id, so the bound also
 * bounds what change detection can see: a corpus with more gated patterns than
 * this reports only its highest-scoring rows, and a row entering or leaving the
 * bound is compared as if it appeared or disappeared.
 */
export const GATED_ROW_LIMIT = 500

/** Longest stored and reported pattern text; the miner's own keys are unbounded. */
export const PATTERN_KEY_CHARS = 160

/**
 * Bound one pattern's display text to {@link PATTERN_KEY_CHARS}.
 * @param key - the miner's human-readable step sequence, of any length.
 * @returns the key, ellipsized when it exceeds the bound.
 */
export function boundPatternKey(key: string): string {
  return key.length <= PATTERN_KEY_CHARS ? key : `${key.slice(0, PATTERN_KEY_CHARS - 1)}…`
}

/** One promotion-gated row as stored in the digest and read back from a child. */
export const gatedPatternRowSchema: ZodType<GatedPatternRow> = z.object({
  id: z.string(),
  class: z.enum(['script', 'skill', 'note']),
  key: z.string(),
  occurrences: z.number().int().nonnegative(),
  sessions: z.number().int().nonnegative(),
  score: z.number().nonnegative(),
  failureRate: z.number().min(0).max(1).nullable(),
})

/** The mining run counters the child reports. */
const scanRunRecordSchema = z.object({
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
  sessionsScanned: z.number().int().nonnegative(),
  eventsScanned: z.number().int().nonnegative(),
  newPatterns: z.number().int().nonnegative(),
  updatedPatterns: z.number().int().nonnegative(),
  prunedPatterns: z.number().int().nonnegative(),
})

/**
 * The scan summary contract. A child whose stdout does not satisfy this schema
 * produced no usable summary, which the pass reports as a failure.
 */
export const scanSummarySchema: ZodType<ScanSummary> = z.object({
  run: scanRunRecordSchema,
  refused: z.number().int().nonnegative(),
  gated: z.object({
    rows: z.array(gatedPatternRowSchema).max(GATED_ROW_LIMIT),
    truncated: z.boolean(),
  }),
})
