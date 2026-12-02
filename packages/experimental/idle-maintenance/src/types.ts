/**
 * Public types of the idle-maintenance pass: the persisted watermark and pass
 * records, the child scan protocol, and the change the pass reports.
 * @module @deepseek-ai/dsh-idle-maintenance/types
 */

import type { PatternClass } from '@deepseek-ai/dsh-repetition-miner/types'

export type { PatternClass }

/** Outcome of one maintenance pass. */
export type PassOutcome = 'skipped' | 'unchanged' | 'reported' | 'failed'

/** Why a skipped pass stopped before it spawned a scan. */
export type PassSkipReason = 'agent-unknown' | 'agent-busy' | 'no-new-events' | 'below-min-new-events'

/**
 * One promotion-gated pattern as the child reports it and the pass stores it.
 *
 * The row is a digest projection of the miner's pattern record: identity,
 * display text, the counts the digest compares, and the failure fraction the
 * pass watches. `key` is the miner's readable identity — a request shape under
 * the `user-request` source, a step sequence under `tool-sequence`. The miner's
 * full record — steps, evidence, rule, timestamps — stays in its own
 * `repetition_miner` domain and is never copied here.
 */
export interface GatedPatternRow {
  /** Stable pattern id derived by the miner from the step sequence or request shape. */
  readonly id: string
  /** Artifact class the miner selected. */
  readonly class: PatternClass
  /** The miner's readable identity, bounded for the stored digest and the notice. */
  readonly key: string
  /** Occurrence count at the end of the child scan. */
  readonly occurrences: number
  /** Distinct Session count at the end of the child scan. */
  readonly sessions: number
  /** The miner's estimated payoff, carried so a reader can rank stored rows. */
  readonly score: number
  /** `failedOccurrences / attributedOccurrences`, or `null` when nothing was attributable. */
  readonly failureRate: number | null
}

/** Counters of the mining run the child performed. */
export interface ScanRunRecord {
  /** Run start in Unix epoch milliseconds. */
  readonly startedAt: number
  /** Run end in Unix epoch milliseconds. */
  readonly finishedAt: number
  /** Sessions the child read. */
  readonly sessionsScanned: number
  /** Events the child mined. */
  readonly eventsScanned: number
  /** Patterns the run created. */
  readonly newPatterns: number
  /** Existing patterns the run added occurrences to. */
  readonly updatedPatterns: number
  /** Patterns the run evicted to stay at the miner's table cap. */
  readonly prunedPatterns: number
}

/**
 * The bounded JSON summary the scan child writes to its stdout.
 *
 * This is the child/parent protocol: a deployment that replaces the built-in
 * child with `scanArgv` must emit this value. A summary that does not validate
 * is a failed pass, so an incompatible child cannot silently advance the
 * watermark.
 */
export interface ScanSummary {
  /** The mining run the child performed. */
  readonly run: ScanRunRecord
  /** Stored Sessions the child could not read. */
  readonly refused: number
  /** Promotion-gated patterns, highest score first, bounded by the child. */
  readonly gated: {
    /** The gated rows, capped by the child's row limit. */
    readonly rows: readonly GatedPatternRow[]
    /** Whether the miner held more gated patterns than `rows` carries. */
    readonly truncated: boolean
  }
}

/**
 * One Session's stored material at the last successful pass.
 *
 * The change token always exists, so a Session that grew is detected on any
 * backend. The exact event count exists only on a backend that can report it
 * cheaply; without it a pass can see that material changed but not how much,
 * which is why the material floor applies only where a count is available.
 */
export interface WatermarkSession {
  /** Event count the backend reported, or `null` when it reports none. */
  readonly eventCount: number | null
  /** The backend's opaque change token. */
  readonly revision: string
}

/**
 * The persisted pass watermark: the stored material of every Session the last
 * successful scan covered. A pass compares the current persistence listing
 * against this record and stops before any expensive work when the corpus holds
 * no new material.
 */
export interface WatermarkRecord {
  /** Stored material per Session id at the last successful scan. */
  readonly sessions: Readonly<Record<string, WatermarkSession>>
  /** When that watermark was recorded, in Unix epoch milliseconds. */
  readonly scannedAt: number
}

/**
 * The digest the next pass compares against: the gated patterns the last
 * successful scan left behind. It is a projection of the miner's table, not a
 * copy of it.
 */
export interface DigestRecord {
  /** Pass that produced this digest. */
  readonly passId: string
  /** Pass end in Unix epoch milliseconds. */
  readonly finishedAt: number
  /** Whether the miner held more gated patterns than {@link DigestRecord.rows}. */
  readonly truncated: boolean
  /** Promotion-gated rows, highest score first. */
  readonly rows: readonly GatedPatternRow[]
}

/** One pass record, kept in the bounded history. */
export interface PassRecord {
  /** Stable pass id, also its key in the `passes` table. */
  readonly id: string
  /** Pass start in Unix epoch milliseconds. */
  readonly startedAt: number
  /** Pass end in Unix epoch milliseconds. */
  readonly finishedAt: number
  /** What the pass did. */
  readonly outcome: PassOutcome
  /** Why a `skipped` pass did no work; absent for every other outcome. */
  readonly skipReason?: PassSkipReason | undefined
  /** Events found past the watermark when the pass reached change detection. */
  readonly newEvents?: number | undefined
  /** Whether a Session changed without an exact event count, so the floor could not be applied. */
  readonly unmeasuredMaterial?: boolean | undefined
  /** The child run, when a scan completed. */
  readonly scan?: ScanRunRecord | undefined
  /** Stored Sessions the child could not read, when a scan completed. */
  readonly refused?: number | undefined
  /** Gated patterns this pass had not seen: a new pattern above the promotion gate. */
  readonly newPatterns?: number | undefined
  /** Known patterns whose failure fraction crossed the alert threshold. */
  readonly failureCrossings?: number | undefined
  /** Whether the change notice reached the owning agent's next step. */
  readonly notified?: boolean | undefined
  /** Failure text when the outcome is `failed`, bounded to one line's worth. */
  readonly failure?: string | undefined
}
