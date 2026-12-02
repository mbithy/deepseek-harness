/**
 * The `candidate_store` storage domain: one lifecycle record per candidate, one
 * record per sweep run, and one record per recall event. `per-record` layout
 * because every lifecycle transition rewrites exactly one record and the tables
 * grow one candidate at a time.
 * @module @deepseek-ai/dsh-candidate-store/spec
 */

import { z } from 'zod'
import type { ZodType } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type {
  CandidateEnvironment,
  CandidateEvidence,
  CandidateMeasurement,
  CandidateRecord,
  CurrentEnvironment,
  EnvironmentDiff,
  RecallRecord,
  SweepRecord,
} from './types.ts'

/** The candidate classes of the artifact ladder. */
const candidateClass = z.enum(['skill', 'script', 'note'])

/** The lifecycle states a stored record can hold. */
const candidateState = z.enum(['proposed', 'measured', 'active', 'stale', 'archived', 'recalled'])

/** The two sources that allow promotion. */
const promotionReason = z.enum(['measured', 'human-approved'])

/** Tool versions recorded with a derivation or the current environment. */
const toolVersions = z.record(z.string(), z.string())

/** Evidence retained with a candidate. */
const candidateEvidence: ZodType<CandidateEvidence> = z.object({
  occurrences: z.number().int().nonnegative(),
  sessions: z.array(z.string()),
  commandShapes: z.array(z.string()),
  toolVersions: toolVersions.optional(),
  note: z.string().optional(),
})

/** The environment a candidate was derived and validated in. */
const candidateEnvironment: ZodType<CandidateEnvironment> = z.object({
  projectRoot: z.string(),
  commandShapes: z.array(z.string()),
  toolVersions,
})

/** The environment observed when a recall runs. */
const currentEnvironment: ZodType<CurrentEnvironment> = z.object({
  projectRoot: z.string().nullable(),
  commandShapes: z.array(z.string()),
  toolVersions,
})

/** A trial result attached as a measurement. */
const trialMeasurement = z.object({
  kind: z.literal('trial'),
  trialId: z.string(),
  suiteId: z.string(),
  revisionId: z.string(),
  baselineScore: z.number().gte(0).lte(1),
  candidateScore: z.number().gte(0).lte(1),
  measuredAt: z.number().int().nonnegative(),
})

/** A human approval attached as a measurement. */
const humanApproval = z.object({
  kind: z.literal('human-approval'),
  approvedBy: z.string(),
  note: z.string().optional(),
  approvedAt: z.number().int().nonnegative(),
})

/** The measurement union stored on a candidate. */
const candidateMeasurement: ZodType<CandidateMeasurement> = z.discriminatedUnion('kind', [
  trialMeasurement,
  humanApproval,
])

/** The stored candidate lifecycle record. */
export const candidateRecord: ZodType<CandidateRecord> = z.object({
  id: z.string(),
  patternId: z.string().optional(),
  klass: candidateClass,
  name: z.string(),
  description: z.string(),
  whenToUse: z.string().optional(),
  state: candidateState,
  projectRoot: z.string(),
  bodyPath: z.string(),
  evidence: candidateEvidence,
  environment: candidateEnvironment,
  measurement: candidateMeasurement.optional(),
  promoteReason: promotionReason.optional(),
  recallCount: z.number().int().nonnegative(),
  recalledFrom: z.string().optional(),
  // Optional so a version 1 record, which never carried it, still decodes.
  sequence: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  lastUsedAt: z.number().int().nonnegative(),
  measuredAt: z.number().int().nonnegative().optional(),
  activatedAt: z.number().int().nonnegative().optional(),
  staleAt: z.number().int().nonnegative().optional(),
  archivedAt: z.number().int().nonnegative().optional(),
  recalledAt: z.number().int().nonnegative().optional(),
})

/** One tool-version entry of an environment diff. */
const toolVersionDiff = z.object({
  name: z.string(),
  recorded: z.string().nullable(),
  current: z.string().nullable(),
})

/** The environment diff stored on a recall. */
const environmentDiff: ZodType<EnvironmentDiff> = z.object({
  projectRoot: z.object({ recorded: z.string(), current: z.string().nullable() }),
  commandShapes: z.object({ recorded: z.array(z.string()), current: z.array(z.string()) }),
  toolVersions: z.array(toolVersionDiff),
  changed: z.array(z.enum(['projectRoot', 'commandShapes', 'toolVersions'])),
})

/** One stored recall event. */
export const recallRecord: ZodType<RecallRecord> = z.object({
  id: z.string(),
  patternId: z.string(),
  recalledCandidateId: z.string(),
  candidateId: z.string(),
  recallCount: z.number().int().nonnegative(),
  recalledAt: z.number().int().nonnegative(),
  environment: currentEnvironment,
  diff: environmentDiff,
  brief: z.string(),
})

/** One stored sweep run. */
export const sweepRecord: ZodType<SweepRecord> = z.object({
  sweptAt: z.number().int().nonnegative(),
  markedStale: z.array(z.string()),
  archived: z.array(z.string()),
  deleted: z.array(z.string()),
  deleteEligible: z.array(z.string()),
  failures: z.array(z.object({
    candidateId: z.string(),
    operation: z.enum(['archive', 'delete']),
    reason: z.string(),
  })),
})

/**
 * The candidate-store domain spec. Every table holds independently replaceable
 * records keyed by their own identity, so a lifecycle transition rewrites one
 * document and leaves the others untouched.
 *
 * Version 2 adds the candidate's `sequence`; a version 1 record decodes through
 * the same schema with that field absent, so version 1 stays readable.
 */
export const candidateStoreDomain = defineDomain({
  name: 'candidate_store',
  version: 2,
  compatibleVersions: [1],
  layout: 'per-record',
  tables: {
    candidates: domainTable<string, CandidateRecord>(candidateRecord),
    sweeps: domainTable<string, SweepRecord>(sweepRecord),
    recalls: domainTable<string, RecallRecord>(recallRecord),
  },
})
