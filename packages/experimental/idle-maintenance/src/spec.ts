/**
 * The `idle_maintenance` storage domain: the pass watermark, the gated-pattern
 * digest the next pass compares against, and the bounded pass history. `single`
 * layout because the whole domain is one small document rewritten by each pass,
 * and because the digest is read whole and never addressed by a caller.
 * @module @deepseek-ai/dsh-idle-maintenance/spec
 */

import { z } from 'zod'
import type { ZodType } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { gatedPatternRowSchema } from './protocol.ts'
import type { DigestRecord, PassRecord, WatermarkRecord } from './types.ts'

/** Passes retained by the bounded history. */
export const PASS_HISTORY_LIMIT = 20

/** Key of the single watermark record. */
export const WATERMARK_KEY = 'current'

/** Key of the single digest record. */
export const DIGEST_KEY = 'current'

/** One Session's stored material at the last successful pass. */
const watermarkSession = z.object({
  eventCount: z.number().int().nonnegative().nullable(),
  revision: z.string(),
})

/** The stored pass watermark. */
export const watermarkRecord: ZodType<WatermarkRecord> = z.object({
  sessions: z.record(z.string(), watermarkSession),
  scannedAt: z.number().int().nonnegative(),
})

/** The stored gated-pattern digest. */
export const digestRecord: ZodType<DigestRecord> = z.object({
  passId: z.string(),
  finishedAt: z.number().int().nonnegative(),
  truncated: z.boolean(),
  rows: z.array(gatedPatternRowSchema),
})

/** The mining run counters a pass stores beside its outcome. */
const storedScanRun = z.object({
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
  sessionsScanned: z.number().int().nonnegative(),
  eventsScanned: z.number().int().nonnegative(),
  newPatterns: z.number().int().nonnegative(),
  updatedPatterns: z.number().int().nonnegative(),
  prunedPatterns: z.number().int().nonnegative(),
})

/** One stored pass record. */
export const passRecord: ZodType<PassRecord> = z.object({
  id: z.string(),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative(),
  outcome: z.enum(['skipped', 'unchanged', 'reported', 'failed']),
  skipReason: z.enum(['agent-unknown', 'agent-busy', 'no-new-events', 'below-min-new-events']).optional(),
  newEvents: z.number().int().nonnegative().optional(),
  unmeasuredMaterial: z.boolean().optional(),
  scan: storedScanRun.optional(),
  refused: z.number().int().nonnegative().optional(),
  newPatterns: z.number().int().nonnegative().optional(),
  failureCrossings: z.number().int().nonnegative().optional(),
  notified: z.boolean().optional(),
  failure: z.string().optional(),
})

/**
 * The idle-maintenance domain. Version 1; the records are derived pass state, so
 * a rejected record is disposable rather than authoritative.
 */
export const idleMaintenanceDomain = defineDomain({
  name: 'idle_maintenance',
  version: 1,
  layout: 'single',
  tables: {
    watermark: domainTable<string, WatermarkRecord>(watermarkRecord),
    digest: domainTable<string, DigestRecord>(digestRecord),
    passes: domainTable<string, PassRecord>(passRecord),
  },
})
