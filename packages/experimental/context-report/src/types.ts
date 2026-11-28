/**
 * Public types of the read-only context focus report.
 * @module @deepseek-ai/dsh-context-report/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

/** Whether one reported metric is measured exactly or estimated. */
export type Exactness = 'exact' | 'approximate'

/**
 * Every reported metric, including the exact and estimated halves of the
 * component share. The dotted names keep one label per printed number group.
 */
export type FocusMetric =
  | 'requests'
  | 'contextBytes'
  | 'share.bytes'
  | 'share.tokens'
  | 'supersededRuntimeContext'
  | 'toolSurface'
  | 'skillCatalog'
  | 'resultBytes'
  | 'largestResults'
  | 'toolResultCost'
  | 'waste'
  | 'tokens'
  | 'compaction.count'
  | 'compaction.shadowedTokenCount'

/** The measurement label carried beside every number in a rendered report. */
export type ExactnessMap = Readonly<Record<FocusMetric, Exactness>>

/** One component of the final request surface. */
export type ShareComponent =
  | 'systemPrompt'
  | 'runtimeContext'
  | 'toolResults'
  | 'skillCatalog'
  | 'conversation'

/** A byte total together with the number of contributing records. */
export interface SizeCount {
  /** Number of records the metric counted. */
  readonly count: number
  /** Exact UTF-8 bytes of their recorded text. */
  readonly bytes: number
}

/** One component's exact byte size and approximate token size in the final request surface. */
export interface ShareEntry {
  /** Exact UTF-8 bytes of the component's text blocks. */
  readonly bytes: number
  /** Exact fraction of the final surface's text bytes; the five shares sum to 1. */
  readonly byteShare: number
  /** Heuristic tokens of the component's messages under the fixed-density estimator. */
  readonly tokens: number
  /** Approximate fraction of the final surface's heuristic tokens. */
  readonly tokenShare: number
}

/** The final request surface split into its five exhaustive components. */
export interface ShareProfile {
  /** Rendered system prompt nodes. */
  readonly systemPrompt: ShareEntry
  /** Runtime-context snapshot nodes. */
  readonly runtimeContext: ShareEntry
  /** Model-facing tool result nodes. */
  readonly toolResults: ShareEntry
  /** Skill catalog nodes. */
  readonly skillCatalog: ShareEntry
  /** Human, assistant, and developer conversation nodes. */
  readonly conversation: ShareEntry
}

/** Advertised tool schemas of one session's final request observation. */
export interface ToolSurfaceProfile {
  /** Number of advertised tool schemas. */
  readonly advertisedCount: number
  /** How many advertised schemas requested deferred loading. */
  readonly deferredCount: number
  /** Exact UTF-8 bytes of the advertised schema JSON. */
  readonly schemaBytes: number
  /** How many advertised tool names were never called in the analyzed events. */
  readonly neverCalledCount: number
  /** The never-called names, sorted ascending. */
  readonly neverCalledNames: string[]
}

/** The latest skill catalog node on the final request surface. */
export interface SkillCatalogProfile {
  /** Number of catalog entries. */
  readonly entryCount: number
  /** Exact UTF-8 bytes of the entries' descriptions. */
  readonly descriptionBytes: number
}

/** One tool or sub-call result identified for the largest-results ranking. */
export interface NamedBytes {
  /** Tool name, or `unknown` for a result with no recorded call. */
  readonly name: string
  /** Exact UTF-8 bytes of the result's text blocks. */
  readonly bytes: number
}

/** Result cost accumulated for one tool name. */
export interface ToolResultCost {
  /** Recorded tool name. */
  readonly name: string
  /** Number of `tool/call` events naming this tool. */
  readonly calls: number
  /** Exact UTF-8 bytes of the text blocks in this tool's `tool/result` messages. */
  readonly resultBytes: number
  /** Number of this tool's `tool/result` messages recorded with `isError: true`. */
  readonly errors: number
  /** Number of this tool's `tool/result` messages. */
  readonly resultCount: number
}

/** Text returned by tools, including PTC sub-calls. */
export interface ResultBytesProfile {
  /** Number of recorded results. */
  readonly count: number
  /** Exact UTF-8 bytes of all recorded result text. */
  readonly totalBytes: number
  /** How many results carried a spill-policy notice, whose omitted bytes are unrecorded. */
  readonly spilledCount: number
  /** The five largest results, descending by bytes. */
  readonly largest: NamedBytes[]
}

/** Repeated work observed across the analyzed events. */
export interface WasteProfile {
  /** Calls beyond the first for an identical (name, raw arguments) pair. */
  readonly repeatedCalls: number
  /** Distinct (name, raw arguments) pairs invoked more than once. */
  readonly repeatedCallGroups: number
  /** `read` calls beyond the first for the same `file_path` argument. */
  readonly repeatedReads: number
  /** Steps that recorded no tool call. */
  readonly emptySteps: number
}

/** Provider-reported token usage summed over every recorded sample. */
export interface TokenProfile {
  /** Uncached input tokens. */
  readonly inputTokens: number
  /** Output tokens. */
  readonly outputTokens: number
  /** Cache-read tokens. */
  readonly cacheReadTokens: number
  /** Cache-write tokens. */
  readonly cacheWriteTokens: number
  /** Full-call totals; samples without a provider total use the four disjoint counters. */
  readonly totalTokens: number
  /** Cache reads over prompt-side input (input plus cache reads and writes). */
  readonly cacheReadShare: number
}

/** Compaction shadowing recorded by the analyzed events. */
export interface CompactionProfile {
  /** Number of `compaction/summary` plus `compaction/prune` events. */
  readonly count: number
  /** Number of summarizing compactions. */
  readonly summaries: number
  /** Number of model-free prunes. */
  readonly prunes: number
  /** Sum of the heuristic shadowed token counts recorded by those events. */
  readonly shadowedTokenCount: number
}

/** The focus profile of one Session. */
export interface SessionFocusProfile {
  /** Stored Session id. */
  readonly sessionId: SessionId
  /** Creation time in Unix epoch milliseconds. */
  readonly createdAt: number
  /** Delegation depth from the Session header; zero for a top-level Session. */
  readonly delegationDepth: number
  /** Whether the header classifies the Session as a subagent child. */
  readonly isSubagent: boolean
  /** Number of request observations, each an assistant message or attempt. */
  readonly requests: number
  /** Mean exact UTF-8 bytes of message text in the observed request surfaces. */
  readonly contextBytes: number
  /** Component shares of the final request surface. */
  readonly share: ShareProfile
  /** Runtime-context snapshots that a later snapshot superseded on the final surface. */
  readonly supersededRuntimeContext: SizeCount
  /** Tool schemas advertised by the final request observation. */
  readonly toolSurface: ToolSurfaceProfile
  /** Skill catalog cost on the final request surface. */
  readonly skillCatalog: SkillCatalogProfile
  /** Tool result bytes across the analyzed events. */
  readonly resultBytes: ResultBytesProfile
  /** Per-tool result cost, descending by result bytes then tool name. */
  readonly toolResultCost: ToolResultCost[]
  /** Repeated and empty work across the analyzed events. */
  readonly waste: WasteProfile
  /** Provider token usage across the analyzed events. */
  readonly tokens: TokenProfile
  /** Compaction shadowing across the analyzed events. */
  readonly compaction: CompactionProfile
  /** Measurement label for every metric above. */
  readonly exactness: ExactnessMap
}

/** One corpus analysis request. */
export interface CorpusRequest {
  /** Maximum Sessions to analyze, selecting the most recently created; omitted means all. */
  readonly limit?: number
  /** Whether subagent child Sessions join the corpus. Defaults to excluding them. */
  readonly includeSubagents?: boolean
}

/** Which persisted Sessions the report covers. */
export interface CorpusScope {
  /** Whether subagent child Sessions were included. */
  readonly includeSubagents: boolean
  /** The effective analysis bound, or `null` when all matching Sessions were analyzed. */
  readonly limit: number | null
  /** Sessions matching the subagent selector before the bound applied. */
  readonly matchedSessions: number
  /** Sessions that produced a profile. */
  readonly analyzedSessions: number
}

/** A stored Session the corpus could list but not analyze. */
export interface RefusedSession {
  /** Stored Session id. */
  readonly sessionId: string
  /** The backend or format refusal message. */
  readonly reason: string
}

/** Advertised-tool totals for a corpus. */
export interface ToolSurfaceAggregate {
  /** Sum of advertised schemas across analyzed Sessions. */
  readonly advertisedCount: number
  /** Mean advertised schemas per analyzed Session. */
  readonly meanAdvertisedCount: number
  /** Sum of schemas that requested deferred loading. */
  readonly deferredCount: number
  /** Sum of exact schema bytes. */
  readonly schemaBytes: number
  /** Sum of advertised-but-never-called names. */
  readonly neverCalledCount: number
}

/** Skill catalog totals for a corpus. */
export interface SkillCatalogAggregate {
  /** Sum of latest-catalog entry counts. */
  readonly entryCount: number
  /** Mean latest-catalog entry count per analyzed Session. */
  readonly meanEntryCount: number
  /** Sum of exact description bytes. */
  readonly descriptionBytes: number
}

/** Tool result totals for a corpus. */
export interface ResultBytesAggregate {
  /** Sum of recorded results. */
  readonly count: number
  /** Sum of exact result text bytes. */
  readonly totalBytes: number
  /** Sum of results that carried a spill-policy notice. */
  readonly spilledCount: number
  /** The five largest results across the corpus, descending by bytes. */
  readonly largest: NamedBytes[]
}

/** Aggregated focus metrics over a corpus. */
export interface CorpusAggregate {
  /** Number of analyzed Sessions. */
  readonly sessions: number
  /** Sum of request observations. */
  readonly requests: number
  /** Mean request observations per analyzed Session. */
  readonly meanRequestsPerSession: number
  /** Mean of the per-Session mean context bytes. */
  readonly contextBytes: number
  /** Byte-weighted component shares across the Sessions' final request surfaces. */
  readonly share: ShareProfile
  /** Summed superseded runtime-context snapshots. */
  readonly supersededRuntimeContext: SizeCount
  /** Summed advertised tool schemas. */
  readonly toolSurface: ToolSurfaceAggregate
  /** Summed skill catalog cost. */
  readonly skillCatalog: SkillCatalogAggregate
  /** Summed tool result bytes. */
  readonly resultBytes: ResultBytesAggregate
  /** Summed per-tool result cost, descending by result bytes then tool name. */
  readonly toolResultCost: ToolResultCost[]
  /** Summed repeated and empty work. */
  readonly waste: WasteProfile
  /** Summed provider token usage. */
  readonly tokens: TokenProfile
  /** Summed compaction shadowing. */
  readonly compaction: CompactionProfile
  /** Measurement label for every metric above. */
  readonly exactness: ExactnessMap
}

/** One delegation-depth slice of the corpus. */
export interface DelegationDepthAggregate {
  /** Delegation depth; zero is top level. */
  readonly depth: number
  /** Aggregate over the Sessions at this depth. */
  readonly aggregate: CorpusAggregate
}

/** The complete rendered-report input. */
export interface CorpusReport {
  /** Which persisted Sessions the report covers. */
  readonly scope: CorpusScope
  /** Aggregate over every analyzed Session. */
  readonly aggregate: CorpusAggregate
  /** Per-depth aggregates, ascending by depth. */
  readonly byDelegationDepth: DelegationDepthAggregate[]
  /** Per-Session profiles, ascending by creation time then id. */
  readonly sessions: SessionFocusProfile[]
  /** Stored Sessions the corpus listed but could not analyze. */
  readonly refused: RefusedSession[]
}

/** One component row of the model-facing tool result. */
export interface ContextReportShareRow {
  /** Component name. */
  readonly component: ShareComponent
  /** Exact UTF-8 bytes of the component's text blocks. */
  readonly bytes: number
  /** Exact fraction of the final surface's text bytes. */
  readonly byteShare: number
  /** Heuristic tokens of the component's messages. */
  readonly tokens: number
  /** Approximate fraction of the final surface's heuristic tokens. */
  readonly tokenShare: number
}

/** The corpus aggregate as the `context_report` tool returns it. */
export interface ContextReportToolValue {
  /** Number of analyzed Sessions. */
  readonly sessions: number
  /** Whether subagent child Sessions were included. */
  readonly includeSubagents: boolean
  /** The effective analysis bound, or `null` when unbounded. */
  readonly limit: number | null
  /** Sessions the corpus listed but could not analyze. */
  readonly refused: number
  /** Sum of request observations. */
  readonly requests: number
  /** Mean request observations per analyzed Session. */
  readonly meanRequestsPerSession: number
  /** Mean of the per-Session mean context bytes. */
  readonly contextBytes: number
  /** The five final-surface component shares. */
  readonly shares: ContextReportShareRow[]
  /** Superseded runtime-context snapshots. */
  readonly supersededRuntimeContext: SizeCount
  /** Advertised tool schemas. */
  readonly toolSurface: ToolSurfaceAggregate
  /** Skill catalog cost. */
  readonly skillCatalog: SkillCatalogAggregate
  /** Tool result bytes, including the largest-results ranking. */
  readonly resultBytes: ResultBytesAggregate
  /** Repeated and empty work. */
  readonly waste: WasteProfile
  /** Provider token usage. */
  readonly tokens: TokenProfile
  /** Compaction shadowing. */
  readonly compaction: CompactionProfile
}
