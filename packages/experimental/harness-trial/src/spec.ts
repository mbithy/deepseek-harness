/**
 * The `harness_trial` storage domain: one record per trial and one per
 * materialised revision. `per-record` layout because a suite run produces one
 * large document per trial and the table grows without a rewrite.
 * @module @deepseek-ai/dsh-harness-trial/spec
 */

import { z } from 'zod'
import type { ZodType } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { RevisionId, RevisionRecord, TaskId, TrialId, TrialResult, TrialUsage } from './types.ts'

/** A JSON value, as the durable boundary admits it. */
const jsonValue: ZodType<JsonValue> = z.lazy(() => z.union([
  z.null(),
  z.boolean(),
  z.number(),
  z.string(),
  z.array(jsonValue),
  z.record(z.string(), jsonValue),
]))

/** One row operation, validated by its discriminator at the durable boundary. */
const overlayRowOp = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('config'), rowId: z.string(), config: z.record(z.string(), jsonValue) }),
  z.object({ kind: z.literal('disable'), rowId: z.string() }),
  z.object({ kind: z.literal('enable'), rowId: z.string() }),
  z.object({
    kind: z.literal('insert'),
    entry: z.object({
      id: z.string(),
      name: z.string(),
      config: z.record(z.string(), jsonValue).optional(),
    }),
  }),
])

/** Token accounting stored with every task and with the whole trial. */
const trialUsage: ZodType<TrialUsage> = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  totalTokens: z.number(),
})

/** Anonymous trial id; branding has no runtime representation. */
const trialId = z.string().transform(value => value as TrialId)

/** Hex content hash of one emitted revision. */
const revisionId = z.string().transform(value => value as RevisionId)

/** One stored task result. */
const trialTaskResult = z.object({
  taskId: z.string().transform(value => value as TaskId),
  passed: z.boolean(),
  exitCode: z.number().nullable(),
  verifierExitCode: z.number().nullable(),
  evidence: z.string(),
  usage: trialUsage,
  durationMs: z.number(),
  sessionId: z.string().optional(),
  rollouts: z.number(),
  passRate: z.number(),
})

/** One stored trial result. */
const trialResult: ZodType<TrialResult> = z.object({
  id: trialId,
  revisionId,
  suiteId: z.string().transform(value => value as TrialResult['suiteId']),
  which: z.union([z.literal('evolve'), z.literal('heldOut')]),
  tasks: z.array(trialTaskResult),
  score: z.number(),
  totalUsage: trialUsage,
  durationMs: z.number(),
  startedAt: z.number(),
  completedAt: z.number(),
})

/** One stored revision record. */
const revisionRecord: ZodType<RevisionRecord> = z.object({
  yaml: z.string(),
  ops: z.array(overlayRowOp),
  summary: z.string(),
  createdAt: z.number(),
})

/**
 * The trial domain spec. Trials are keyed by `TrialId` and revisions by their
 * content hash, so identical overlays deduplicate naturally.
 */
export const harnessTrialDomain = defineDomain({
  name: 'harness_trial',
  version: 1,
  layout: 'per-record',
  tables: {
    trials: domainTable<TrialId, TrialResult>(trialResult),
    revisions: domainTable<RevisionId, RevisionRecord>(revisionRecord),
  },
})
