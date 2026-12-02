/**
 * Public types of the repetition miner: the source selector, the stored
 * tool-sequence pattern, request-shape and request-cluster records, the
 * watermark and run records, the service requests and results, and the
 * model-facing report value.
 * @module @deepseek-ai/dsh-repetition-miner/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

/**
 * What the miner treats as the repeated unit.
 *
 * `user-request` mines the human prompt and pairs it with the tool calls that
 * answered it; `tool-sequence` mines contiguous tool calls inside a turn.
 */
export type PatternSource = 'user-request' | 'tool-sequence'

/**
 * The artifact one pattern belongs to. `script` is a deterministic command
 * sequence, `tool` is a single repeated tool invocation, `skill` is a stable
 * handling whose content varies, and `note` records a request the miner cannot
 * turn into an artifact.
 */
export type PatternClass = 'script' | 'tool' | 'skill' | 'note'

/** The classification rule that produced a tool-sequence pattern's class. */
export type ToolSequenceRule = 'all-shell' | 'judgement-step' | 'single-step'

/** The classification rule that produced a request cluster's class. */
export type RequestRule = 'fixed-command' | 'fixed-tool' | 'stable-handling' | 'variable-handling' | 'no-handling'

/** The classification rule that produced a pattern's class. */
export type PatternRule = ToolSequenceRule | RequestRule

/** How many different handlings a request shape has been seen with. */
export type RequestHandling = 'single' | 'names' | 'variable'

/** One step of a pattern: the tool name and its normalised arguments. */
export interface PatternStep {
  /** Recorded tool name. */
  readonly name: string
  /** Normalised argument identity; positions are preserved, never sorted. */
  readonly normalised: string
}

/** One occurrence the pattern was derived from. */
export interface PatternEvidence {
  /** Session holding the occurrence. */
  readonly sessionId: SessionId
  /** Sequence of the occurrence's last `tool/call` event, or of the request for a request shape. */
  readonly seq: number
  /** Turn holding the occurrence. */
  readonly turn: number
}

/**
 * One normalised handling of a request shape: the tool calls between the
 * request and the end of its turn, in order. `id` is the identity of `steps`,
 * so the same step list always carries the same id; `names` is the ordered tool
 * names joined with `>`, used to compare handling shapes.
 */
export interface RequestSolution {
  /** Stable id derived from the step sequence. */
  readonly id: string
  /** Ordered tool names joined with `>`, empty for a turn with no tool call. */
  readonly names: string
  /** Steps in occurrence order. */
  readonly steps: readonly PatternStep[]
  /** Occurrences this handling was recorded for. */
  readonly occurrences: number
}

/**
 * One accumulated tool-sequence pattern. `firstSeen` and `lastSeen` are the
 * earliest and latest event times of its occurrences. `failureRate` is absent
 * when no occurrence's turn outcome was recorded (`attributedOccurrences` is
 * then zero).
 */
export interface ToolSequencePatternRecord {
  /** Which extraction produced the record. */
  readonly source: 'tool-sequence'
  /** Stable id derived from the normalised step sequence. */
  readonly id: string
  /** Human-readable step sequence, `name(normalised)` joined by ` > `. */
  readonly key: string
  /** Artifact class selected by the step composition. */
  readonly class: PatternClass
  /** The rule that selected {@link ToolSequencePatternRecord.class}. */
  readonly rule: ToolSequenceRule
  /** Set to `rules` when shell and non-shell steps mix, so the class came from the documented tie-break. */
  readonly ambiguity?: 'rules' | undefined
  /** Steps in occurrence order. */
  readonly steps: readonly PatternStep[]
  /** Number of times the sequence occurred. */
  readonly occurrences: number
  /** Estimated payoff used to rank patterns; see `patternScore` in `score.ts`. */
  readonly score: number
  /** Distinct Sessions the sequence occurred in, in first-seen order. */
  readonly sessions: readonly SessionId[]
  /** Turn contributions: distinct turns counted while mining, one per mining run for a turn split by a watermark. */
  readonly turns: number
  /** Earliest occurrence event time in Unix epoch milliseconds. */
  readonly firstSeen: number
  /** Latest occurrence event time in Unix epoch milliseconds. */
  readonly lastSeen: number
  /** Occurrences whose turn ended with a reason other than `completed`. */
  readonly failedOccurrences: number
  /** Occurrences whose turn outcome was recorded at all. */
  readonly attributedOccurrences: number
  /** `failedOccurrences / attributedOccurrences`, absent when nothing was attributable. */
  readonly failureRate?: number | undefined
  /** Up to five occurrence references, in first-seen order. */
  readonly evidence: readonly PatternEvidence[]
}

/**
 * One accumulated request shape: every occurrence of one normalised prompt.
 *
 * `primary` is the most frequent handling and `alternatives` the rest, so the
 * record keeps the pairing between what was asked and how it was answered.
 * `handling` summarises how much that pairing varies: `single` means every
 * occurrence had the same exact handling, `names` means the tool-name sequence
 * is stable while the arguments vary, and `variable` means both vary.
 */
export interface RequestShapeRecord {
  /** Which extraction produced the record. */
  readonly source: 'user-request'
  /** Stable id derived from `shape`. */
  readonly id: string
  /** The normalised request shape. */
  readonly shape: string
  /** Number of times the shape occurred. */
  readonly occurrences: number
  /** Distinct Sessions the shape occurred in, sorted. */
  readonly sessions: readonly SessionId[]
  /** Earliest occurrence event time in Unix epoch milliseconds. */
  readonly firstSeen: number
  /** Latest occurrence event time in Unix epoch milliseconds. */
  readonly lastSeen: number
  /** Occurrences whose turn ended with a reason other than `completed`. */
  readonly failedOccurrences: number
  /** Occurrences whose turn outcome was recorded at all. */
  readonly attributedOccurrences: number
  /** Up to five occurrence references, sorted by Session then sequence. */
  readonly evidence: readonly PatternEvidence[]
  /** How much the handling of this shape varies. */
  readonly handling: RequestHandling
  /** The most frequent handling, ties broken by id. */
  readonly primary: RequestSolution
  /** Every other handling seen, most frequent first. */
  readonly alternatives: readonly RequestSolution[]
}

/**
 * One cluster of near-identical request shapes: the repeated request and the
 * handlings its occurrences produced. `key` is the cluster's representative
 * request shape, and `id` is that shape's id, so a cluster stays attached to
 * the request it was derived from.
 */
export interface RequestPatternRecord {
  /** Which extraction produced the record. */
  readonly source: 'user-request'
  /** Stable id: the id of the representative request shape. */
  readonly id: string
  /** The representative normalised request shape. */
  readonly key: string
  /** Artifact class selected by the handling agreement. */
  readonly class: PatternClass
  /** The rule that selected {@link RequestPatternRecord.class}. */
  readonly rule: RequestRule
  /** Number of request occurrences in the cluster. */
  readonly occurrences: number
  /** Estimated payoff used to rank patterns; see `patternScore` in `score.ts`. */
  readonly score: number
  /** Distinct Sessions the request occurred in, sorted. */
  readonly sessions: readonly SessionId[]
  /** Number of member request shapes. */
  readonly shapes: number
  /** Earliest occurrence event time in Unix epoch milliseconds. */
  readonly firstSeen: number
  /** Latest occurrence event time in Unix epoch milliseconds. */
  readonly lastSeen: number
  /** Occurrences whose turn ended with a reason other than `completed`. */
  readonly failedOccurrences: number
  /** Occurrences whose turn outcome was recorded at all. */
  readonly attributedOccurrences: number
  /** `failedOccurrences / attributedOccurrences`, absent when nothing was attributable. */
  readonly failureRate?: number | undefined
  /** The cluster's most frequent handling. */
  readonly primary: RequestSolution
  /** The other handlings the record lists, most frequent first. */
  readonly alternatives: readonly RequestSolution[]
  /** Up to five occurrence references, sorted by Session then sequence. */
  readonly evidence: readonly PatternEvidence[]
}

/** One accumulated pattern, of whichever source the miner is configured for. */
export type PatternRecord = ToolSequencePatternRecord | RequestPatternRecord

/** The highest event sequence already mined for one Session, under one source. */
export interface WatermarkRecord {
  /** Highest mined event sequence. */
  readonly seq: number
  /** When that sequence was mined, in Unix epoch milliseconds. */
  readonly minedAt: number
  /** Extraction the sequence was mined under; absent on a pre-v3 record, which was tool-sequence. */
  readonly source?: PatternSource | undefined
}

/** One completed mining run. */
export interface RunRecord {
  /** Run start in Unix epoch milliseconds. */
  readonly startedAt: number
  /** Run end in Unix epoch milliseconds. */
  readonly finishedAt: number
  /** Extraction this run used; absent on a pre-v3 record, which was tool-sequence. */
  readonly source: PatternSource
  /** Sessions read by this run. */
  readonly sessionsScanned: number
  /** Events mined by this run. */
  readonly eventsScanned: number
  /** Patterns created by this run. */
  readonly newPatterns: number
  /** Existing patterns this run added occurrences to. */
  readonly updatedPatterns: number
  /** Records this run evicted to keep the accumulated table at `maxPatterns`. */
  readonly prunedPatterns: number
}

/** One mining request. */
export interface MineRequest {
  /** Rescan every selected Session from zero and re-derive the accumulated records. */
  readonly full?: boolean
  /** Mine only these Sessions; omitted mines every selected stored Session. */
  readonly sessionIds?: readonly SessionId[]
  /** Maximum Sessions to mine, newest-created first; omitted mines every selected Session. */
  readonly limit?: number
  /** Whether subagent child Sessions join the scan. Defaults to excluding them. */
  readonly includeSubagents?: boolean
}

/** A stored Session the miner could list but not read. */
export interface RefusedSession {
  /** Stored Session id. */
  readonly sessionId: string
  /** The backend or format refusal message. */
  readonly reason: string
}

/** One mining result: the run record plus what the run covered. */
export interface MineResult {
  /** Whether this run re-derived the accumulated records from zero. */
  readonly full: boolean
  /** Extraction this run used. */
  readonly source: PatternSource
  /** Id of the stored run record. */
  readonly runId: string
  /** Run start in Unix epoch milliseconds. */
  readonly startedAt: number
  /** Run end in Unix epoch milliseconds. */
  readonly finishedAt: number
  /** Sessions read by this run. */
  readonly sessionsScanned: number
  /** Events mined by this run. */
  readonly eventsScanned: number
  /** Patterns created by this run. */
  readonly newPatterns: number
  /** Existing patterns this run added occurrences to. */
  readonly updatedPatterns: number
  /** Records this run evicted to keep the accumulated table at `maxPatterns`. */
  readonly prunedPatterns: number
  /** Sessions this run could not read; their watermarks did not advance. */
  readonly refused: readonly RefusedSession[]
  /**
   * Occurrences this run dropped because one Session would have added more
   * than `maxWindowsPerSession` unseen entries to the running table.
   */
  readonly droppedWindows: number
}

/** One pattern query. */
export interface PatternQuery {
  /** Keep only this artifact class. */
  readonly klass?: PatternClass
  /** Keep patterns occurring at least this many times. */
  readonly minOccurrences?: number
  /** Keep patterns seen in at least this many distinct Sessions. */
  readonly minSessions?: number
  /** Maximum patterns to return, highest score first; omitted returns every match. */
  readonly limit?: number
}

/** One page of patterns plus the total that matched before the limit applied. */
export interface PatternPage {
  /** Patterns matching the query before `limit` applied. */
  readonly total: number
  /** Patterns ordered by score, then occurrences, distinct Sessions, recency, and id. */
  readonly patterns: readonly PatternRecord[]
}

/** One step of a model-facing handling. */
export interface ReportStep {
  /** Recorded tool name. */
  readonly name: string
  /** Normalised argument identity, bounded for the model. */
  readonly normalised: string
}

/** One alternative handling of a request cluster. */
export interface ReportAlternative {
  /** Steps of this handling, in order. */
  readonly steps: ReportStep[]
  /** Occurrences this handling was recorded for. */
  readonly occurrences: number
}

/** One pattern row of the model-facing report. */
export interface RepetitionReportRow {
  /** Stable pattern id. */
  readonly id: string
  /** Which extraction produced the row. */
  readonly source: PatternSource
  /** Artifact class. */
  readonly class: PatternClass
  /** The rule that selected the class. */
  readonly rule: PatternRule
  /** `rules` when a tool-sequence pattern mixed shell and non-shell steps, otherwise `null`. */
  readonly ambiguity: 'rules' | null
  /** The request shape for a request cluster, `null` for a tool-sequence pattern. */
  readonly request: string | null
  /** The procedure: the dominant handling of a request, or the tool sequence itself. */
  readonly steps: ReportStep[]
  /** Other handlings of a request cluster, most frequent first; empty for a tool-sequence pattern. */
  readonly alternatives: ReportAlternative[]
  /** Occurrence count. */
  readonly occurrences: number
  /** Estimated payoff used to rank rows. */
  readonly score: number
  /** Distinct Session count. */
  readonly sessions: number
  /** Turn contributions, or `null` for a request cluster. */
  readonly turns: number | null
  /** Earliest occurrence as an ISO-8601 instant. */
  readonly firstSeen: string
  /** Latest occurrence as an ISO-8601 instant. */
  readonly lastSeen: string
  /** Failure fraction, or `null` when no turn outcome was attributable. */
  readonly failureRate: number | null
}

/** The value `repetition_report` returns: one run record plus the top patterns. */
export interface RepetitionReportValue {
  /** Whether the run re-derived the accumulated records from zero. */
  readonly full: boolean
  /** Extraction this run used. */
  readonly source: PatternSource
  /** The run that produced this report. */
  readonly run: RunRecord
  /** Patterns matching the filters before the row limit applied. */
  readonly totalMatched: number
  /** Rows returned. */
  readonly returned: number
  /** Whether `totalMatched` exceeds `returned`. */
  readonly truncated: boolean
  /** The top patterns by score. */
  readonly patterns: RepetitionReportRow[]
}
