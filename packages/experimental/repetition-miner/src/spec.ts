/**
 * The `repetition_miner` storage domain: one watermark per Session, one record
 * per accumulated tool-sequence pattern, one record per accumulated request
 * shape, one derived record per request cluster, and one record per completed
 * run. `per-record` layout because a record is rewritten whenever an occurrence
 * lands and the table grows without a whole-unit rewrite.
 * @module @deepseek-ai/dsh-repetition-miner/spec
 */

import { z } from 'zod'
import type { ZodType } from 'zod'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type {
  RequestPatternRecord,
  RequestShapeRecord,
  RunRecord,
  ToolSequencePatternRecord,
  WatermarkRecord,
} from './types.ts'

/** The sources a stored watermark or run record can name. */
const patternSource = z.enum(['user-request', 'tool-sequence'])

/** One normalised step of a pattern. */
const patternStep = z.object({
  name: z.string(),
  normalised: z.string(),
})

/** One occurrence reference the pattern keeps as evidence. */
const patternEvidence = z.object({
  sessionId: z.string().transform((value): SessionId => value as SessionId),
  seq: z.number().int().nonnegative(),
  turn: z.number().int().nonnegative(),
})

/** One normalised handling of a request shape. */
const requestSolution = z.object({
  id: z.string(),
  names: z.string(),
  steps: z.array(patternStep),
  occurrences: z.number().int().nonnegative(),
})

/**
 * The stored tool-sequence pattern. `failureRate` is optional because a pattern
 * whose occurrences all lack a recorded turn outcome has no attributable failure
 * fraction; the record then carries `attributedOccurrences: 0` so the absence is
 * visible rather than inferred. `source` is defaulted because a version 2 record
 * predates the field and was always a tool-sequence pattern.
 */
export const patternRecord: ZodType<ToolSequencePatternRecord> = z.object({
  source: z.literal('tool-sequence').default('tool-sequence'),
  id: z.string(),
  key: z.string(),
  class: z.enum(['script', 'tool', 'skill', 'note']),
  rule: z.enum(['all-shell', 'judgement-step', 'single-step']),
  ambiguity: z.literal('rules').optional(),
  steps: z.array(patternStep),
  occurrences: z.number().int().nonnegative(),
  score: z.number().nonnegative(),
  sessions: z.array(z.string().transform((value): SessionId => value as SessionId)),
  turns: z.number().int().nonnegative(),
  firstSeen: z.number().int().nonnegative(),
  lastSeen: z.number().int().nonnegative(),
  failedOccurrences: z.number().int().nonnegative(),
  attributedOccurrences: z.number().int().nonnegative(),
  failureRate: z.number().optional(),
  evidence: z.array(patternEvidence),
})

/** The stored accumulation of one request shape and its handlings. */
export const requestShapeRecord: ZodType<RequestShapeRecord> = z.object({
  source: z.literal('user-request'),
  id: z.string(),
  shape: z.string(),
  occurrences: z.number().int().positive(),
  sessions: z.array(z.string().transform((value): SessionId => value as SessionId)),
  firstSeen: z.number().int().nonnegative(),
  lastSeen: z.number().int().nonnegative(),
  failedOccurrences: z.number().int().nonnegative(),
  attributedOccurrences: z.number().int().nonnegative(),
  evidence: z.array(patternEvidence),
  handling: z.enum(['single', 'names', 'variable']),
  primary: requestSolution,
  alternatives: z.array(requestSolution),
})

/** The derived cluster of near-identical request shapes. */
export const requestPatternRecord: ZodType<RequestPatternRecord> = z.object({
  source: z.literal('user-request'),
  id: z.string(),
  key: z.string(),
  class: z.enum(['script', 'tool', 'skill', 'note']),
  rule: z.enum(['fixed-command', 'fixed-tool', 'stable-handling', 'variable-handling', 'no-handling']),
  occurrences: z.number().int().nonnegative(),
  score: z.number().nonnegative(),
  sessions: z.array(z.string().transform((value): SessionId => value as SessionId)),
  shapes: z.number().int().positive(),
  firstSeen: z.number().int().nonnegative(),
  lastSeen: z.number().int().nonnegative(),
  failedOccurrences: z.number().int().nonnegative(),
  attributedOccurrences: z.number().int().nonnegative(),
  failureRate: z.number().optional(),
  primary: requestSolution,
  alternatives: z.array(requestSolution),
  evidence: z.array(patternEvidence),
})

/** The stored watermark for one Session; `seq: -1` means nothing was mined yet. */
export const watermarkRecord: ZodType<WatermarkRecord> = z.object({
  seq: z.number().int().gte(-1),
  minedAt: z.number().int().nonnegative(),
  source: patternSource.optional(),
})

/**
 * One stored mining run. `source` is defaulted because a version 2 run record
 * predates the field and was always a tool-sequence run.
 */
export const runRecord: ZodType<RunRecord> = z.object({
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
  source: patternSource.default('tool-sequence'),
  sessionsScanned: z.number().int().nonnegative(),
  eventsScanned: z.number().int().nonnegative(),
  newPatterns: z.number().int().nonnegative(),
  updatedPatterns: z.number().int().nonnegative(),
  prunedPatterns: z.number().int().nonnegative(),
})

/**
 * The repetition-miner domain spec. Watermarks are keyed by Session id,
 * tool-sequence patterns by their stable derived id, request shapes and their
 * clusters by a derived id, and runs by a per-run id, so every table holds
 * independently replaceable records.
 *
 * Version 3 adds the `user-request` extraction: request shapes accumulate in
 * `requests`, their clusters derive into `clusters`, and watermarks and run
 * records name the source they were mined with. Version 2 records stay readable
 * (`compatibleVersions: [2]`): a version 2 pattern is a tool-sequence pattern,
 * a version 2 run is a tool-sequence run, and a version 2 watermark records a
 * tool-sequence position. Every version 2 record is disposable derived data, so
 * a `full` run re-derives it under the configured source.
 */
export const repetitionMinerDomain = defineDomain({
  name: 'repetition_miner',
  version: 3,
  layout: 'per-record',
  compatibleVersions: [2],
  tables: {
    watermarks: domainTable<string, WatermarkRecord>(watermarkRecord),
    patterns: domainTable<string, ToolSequencePatternRecord>(patternRecord),
    requests: domainTable<string, RequestShapeRecord>(requestShapeRecord),
    clusters: domainTable<string, RequestPatternRecord>(requestPatternRecord),
    runs: domainTable<string, RunRecord>(runRecord),
  },
})
