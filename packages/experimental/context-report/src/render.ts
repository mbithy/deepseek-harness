/**
 * Deterministic Markdown rendering of a corpus focus report. Every printed
 * number carries its measurement label; ordering is fixed by the report's own
 * stable sort and never by object or map iteration order.
 * @module @deepseek-ai/dsh-context-report/render
 */

import { FOCUS_EXACTNESS } from './exactness.ts'
import type {
  CorpusAggregate,
  CorpusReport,
  DelegationDepthAggregate,
  FocusMetric,
  SessionFocusProfile,
  ShareComponent,
  TokenProfile,
  ToolResultCost,
} from './types.ts'

/** How many tools the per-tool cost table lists. */
const TOOL_COST_ROWS = 15

/** Display names of the share components, in a fixed order. */
const COMPONENT_LABELS: readonly (readonly [ShareComponent, string])[] = [
  ['systemPrompt', 'System prompt'],
  ['runtimeContext', 'Runtime context'],
  ['toolResults', 'Tool results'],
  ['skillCatalog', 'Skill catalog'],
  ['conversation', 'Conversation'],
]

/** Render a value together with its metric's exactness label. */
function labeled(value: string, metric: FocusMetric): string {
  return `${value} (${FOCUS_EXACTNESS[metric]})`
}

/** Render a count. */
function count(value: number): string {
  return String(value)
}

/** Render a mean or share with fixed two-decimal precision. */
function decimal(value: number): string {
  return value.toFixed(2)
}

/** Render exact bytes. */
function bytes(value: number): string {
  return `${String(Math.round(value))} B`
}

/** Render a mean byte value without discarding its fractional part. */
function meanBytes(value: number): string {
  return `${decimal(value)} B`
}

/** Render a fraction as a percentage. */
function percent(value: number): string {
  return `${decimal(value * 100)}%`
}

/** Render the scope paragraph. */
function renderScope(report: CorpusReport): string[] {
  const bound = report.scope.limit === null ? 'all matching Sessions' : `the most recent ${String(report.scope.limit)} Sessions`
  return [
    `Scope: ${String(report.scope.matchedSessions)} stored Session(s) matched; ${String(report.scope.analyzedSessions)} analyzed, `
    + `${String(report.refused.length)} refused. Subagent Sessions ${report.scope.includeSubagents ? 'included' : 'excluded'}; `
    + `${bound} selected.`,
    '',
  ]
}

/** Render the aggregate's request and context-size section. */
function renderRequests(aggregate: CorpusAggregate): string[] {
  return [
    '## Requests and context',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Sessions | ${labeled(count(aggregate.sessions), 'requests')} |`,
    `| Requests | ${labeled(count(aggregate.requests), 'requests')} |`,
    `| Mean requests per session | ${labeled(decimal(aggregate.meanRequestsPerSession), 'requests')} |`,
    `| Mean context bytes per session | ${labeled(meanBytes(aggregate.contextBytes), 'contextBytes')} |`,
    '',
  ]
}

/** Render the final-request component shares. */
function renderShares(aggregate: CorpusAggregate): string[] {
  const lines = [
    '## Final-request component shares',
    '',
    'Byte shares are exact and sum to 100%. Token shares price the same five components with the fixed-density estimator and are approximate; advertised tool schemas are reported separately and are not part of this partition.',
    '',
    '| Component | Bytes | Byte share | Tokens | Token share |',
    '|---|---|---|---|---|',
  ]
  for (const [component, label] of COMPONENT_LABELS) {
    const entry = aggregate.share[component]
    lines.push(
      `| ${label} | ${labeled(bytes(entry.bytes), 'share.bytes')} | ${labeled(percent(entry.byteShare), 'share.bytes')} `
      + `| ${labeled(count(entry.tokens), 'share.tokens')} | ${labeled(percent(entry.tokenShare), 'share.tokens')} |`,
    )
  }
  const totalBytes = COMPONENT_LABELS.reduce((sum, [component]) => sum + aggregate.share[component].bytes, 0)
  const totalTokens = COMPONENT_LABELS.reduce((sum, [component]) => sum + aggregate.share[component].tokens, 0)
  lines.push(
    `| Total | ${labeled(bytes(totalBytes), 'share.bytes')} | ${labeled(percent(1), 'share.bytes')} `
    + `| ${labeled(count(totalTokens), 'share.tokens')} | ${labeled(percent(1), 'share.tokens')} |`,
    '',
  )
  return lines
}

/** Render superseded runtime-context snapshots. */
function renderSuperseded(aggregate: CorpusAggregate): string[] {
  return [
    '## Superseded runtime context',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Superseded snapshot nodes | ${labeled(count(aggregate.supersededRuntimeContext.count), 'supersededRuntimeContext')} |`,
    `| Superseded node bytes | ${labeled(bytes(aggregate.supersededRuntimeContext.bytes), 'supersededRuntimeContext')} |`,
    '',
  ]
}

/** Render the advertised tool surface. */
function renderToolSurface(aggregate: CorpusAggregate): string[] {
  return [
    '## Tool surface',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Advertised tools (sum) | ${labeled(count(aggregate.toolSurface.advertisedCount), 'toolSurface')} |`,
    `| Advertised tools (mean per session) | ${labeled(decimal(aggregate.toolSurface.meanAdvertisedCount), 'toolSurface')} |`,
    `| Deferred schemas | ${labeled(count(aggregate.toolSurface.deferredCount), 'toolSurface')} |`,
    `| Schema bytes | ${labeled(bytes(aggregate.toolSurface.schemaBytes), 'toolSurface')} |`,
    `| Advertised but never called | ${labeled(count(aggregate.toolSurface.neverCalledCount), 'toolSurface')} |`,
    '',
  ]
}

/** Render the skill catalog cost. */
function renderSkillCatalog(aggregate: CorpusAggregate): string[] {
  return [
    '## Skill catalog',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Catalog entries (sum) | ${labeled(count(aggregate.skillCatalog.entryCount), 'skillCatalog')} |`,
    `| Catalog entries (mean per session) | ${labeled(decimal(aggregate.skillCatalog.meanEntryCount), 'skillCatalog')} |`,
    `| Description bytes | ${labeled(bytes(aggregate.skillCatalog.descriptionBytes), 'skillCatalog')} |`,
    '',
  ]
}

/** Render tool result bytes and the largest results. */
function renderResults(aggregate: CorpusAggregate): string[] {
  const lines = [
    '## Tool results',
    '',
    'Recorded text only: a spilled result keeps its preview and notice, so its omitted bytes are not recoverable from the log.',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Results | ${labeled(count(aggregate.resultBytes.count), 'resultBytes')} |`,
    `| Result bytes | ${labeled(bytes(aggregate.resultBytes.totalBytes), 'resultBytes')} |`,
    `| Spilled results | ${labeled(count(aggregate.resultBytes.spilledCount), 'resultBytes')} |`,
    '',
    '### Largest results',
    '',
    '| Rank | Tool | Bytes |',
    '|---|---|---|',
  ]
  aggregate.resultBytes.largest.forEach((result, index) => {
    lines.push(`| ${String(index + 1)} | ${result.name} | ${labeled(bytes(result.bytes), 'largestResults')} |`)
  })
  lines.push('')
  return lines
}

/** Share of the corpus result bytes, or zero when no result was recorded. */
function toolCostShare(entry: ToolResultCost, totalBytes: number): number {
  return totalBytes === 0 ? 0 : entry.resultBytes / totalBytes
}

/** Render the largest per-tool result costs with their share of result bytes. */
function renderToolResultCost(aggregate: CorpusAggregate): string[] {
  const totalBytes = aggregate.resultBytes.totalBytes
  const ranked = aggregate.toolResultCost
    .toSorted((left, right) => right.resultBytes - left.resultBytes || left.name.localeCompare(right.name))
    .slice(0, TOOL_COST_ROWS)
  const lines = [
    '## Tool result cost by tool',
    '',
    'Byte figures are exact: result bytes, mean bytes per result, and share are derived from recorded `tool/result` text; calls, results, and errors are exact counts. Share is of the corpus result-byte total above; `tool/ptc-dispatch` results are not attributed to a tool and account for the remainder.',
    '',
    '| Tool | Calls | Result bytes | Mean bytes per result | Errors | Share of result bytes |',
    '|---|---|---|---|---|---|',
  ]
  for (const entry of ranked) {
    const mean = entry.resultCount === 0 ? 0 : entry.resultBytes / entry.resultCount
    lines.push(
      `| ${entry.name} | ${labeled(count(entry.calls), 'toolResultCost')} `
      + `| ${labeled(bytes(entry.resultBytes), 'toolResultCost')} `
      + `| ${labeled(meanBytes(mean), 'toolResultCost')} `
      + `| ${labeled(count(entry.errors), 'toolResultCost')} `
      + `| ${labeled(percent(toolCostShare(entry, totalBytes)), 'toolResultCost')} |`,
    )
  }
  lines.push('')
  return lines
}

/** Render repeated and empty work. */
function renderWaste(aggregate: CorpusAggregate): string[] {
  return [
    '## Waste',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Repeated identical calls (beyond first) | ${labeled(count(aggregate.waste.repeatedCalls), 'waste')} |`,
    `| Repeated call groups | ${labeled(count(aggregate.waste.repeatedCallGroups), 'waste')} |`,
    `| Repeated reads (beyond first) | ${labeled(count(aggregate.waste.repeatedReads), 'waste')} |`,
    `| Steps with no tool call | ${labeled(count(aggregate.waste.emptySteps), 'waste')} |`,
    '',
  ]
}

/** Render provider token usage. */
function renderTokens(tokens: TokenProfile): string[] {
  return [
    '## Tokens',
    '',
    'Provider-reported usage summed over every recorded sample. Counts are disjoint: uncached input, output, cache reads, and cache writes.',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Input tokens | ${labeled(count(tokens.inputTokens), 'tokens')} |`,
    `| Output tokens | ${labeled(count(tokens.outputTokens), 'tokens')} |`,
    `| Cache-read tokens | ${labeled(count(tokens.cacheReadTokens), 'tokens')} |`,
    `| Cache-write tokens | ${labeled(count(tokens.cacheWriteTokens), 'tokens')} |`,
    `| Total tokens | ${labeled(count(tokens.totalTokens), 'tokens')} |`,
    `| Cache-read share | ${labeled(percent(tokens.cacheReadShare), 'tokens')} |`,
    '',
  ]
}

/** Render compaction shadowing. */
function renderCompaction(aggregate: CorpusAggregate): string[] {
  return [
    '## Compaction',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Compaction events | ${labeled(count(aggregate.compaction.count), 'compaction.count')} |`,
    `| Summarizing compactions | ${labeled(count(aggregate.compaction.summaries), 'compaction.count')} |`,
    `| Prunes | ${labeled(count(aggregate.compaction.prunes), 'compaction.count')} |`,
    `| Shadowed tokens | ${labeled(count(aggregate.compaction.shadowedTokenCount), 'compaction.shadowedTokenCount')} |`,
    '',
  ]
}

/** Render one depth aggregate row. */
function depthRow(entry: DelegationDepthAggregate): string {
  const aggregate = entry.aggregate
  return `| ${labeled(count(entry.depth), 'requests')} | ${labeled(count(aggregate.sessions), 'requests')} `
    + `| ${labeled(count(aggregate.requests), 'requests')} | ${labeled(meanBytes(aggregate.contextBytes), 'contextBytes')} `
    + `| ${labeled(decimal(aggregate.toolSurface.meanAdvertisedCount), 'toolSurface')} `
    + `| ${labeled(percent(aggregate.tokens.cacheReadShare), 'tokens')} |`
}

/** Render the per-depth aggregate table. */
function renderDepths(entries: readonly DelegationDepthAggregate[]): string[] {
  return [
    '## By delegation depth',
    '',
    '| Depth | Sessions | Requests | Mean context bytes | Mean advertised tools | Cache-read share |',
    '|---|---|---|---|---|---|',
    ...entries.map(depthRow),
    '',
  ]
}

/** Render one Session row. */
function sessionRow(profile: SessionFocusProfile): string {
  return `| ${profile.sessionId} | ${new Date(profile.createdAt).toISOString()} `
    + `| ${labeled(count(profile.delegationDepth), 'requests')} | ${labeled(count(profile.requests), 'requests')} `
    + `| ${labeled(meanBytes(profile.contextBytes), 'contextBytes')} `
    + `| ${labeled(count(profile.toolSurface.advertisedCount), 'toolSurface')} `
    + `| ${labeled(count(profile.toolSurface.neverCalledCount), 'toolSurface')} `
    + `| ${labeled(percent(profile.tokens.cacheReadShare), 'tokens')} `
    + `| ${labeled(bytes(profile.supersededRuntimeContext.bytes), 'supersededRuntimeContext')} |`
}

/** Render the per-Session table. */
function renderSessions(report: CorpusReport): string[] {
  const ordered = report.sessions.toSorted(
    (left, right) => left.createdAt - right.createdAt || left.sessionId.localeCompare(right.sessionId),
  )
  return [
    '## Sessions',
    '',
    '| Session | Created (UTC) | Depth | Requests | Context bytes | Advertised tools | Never called | Cache-read share | Superseded bytes |',
    '|---|---|---|---|---|---|---|---|---|',
    ...ordered.map(sessionRow),
    '',
  ]
}

/** Render Sessions the corpus could not analyze. */
function renderRefused(report: CorpusReport): string[] {
  return [
    '## Refused sessions',
    '',
    '| Session | Reason |',
    '|---|---|',
    ...report.refused.map(entry => `| ${entry.sessionId} | ${entry.reason} |`),
    '',
  ]
}

/**
 * Render a corpus report as deterministic Markdown.
 *
 * Section order is fixed, and Sessions are ordered by creation time then id, so
 * two renders of one report are byte-identical. Every number carries its
 * measured-or-estimated label from {@link FOCUS_EXACTNESS}.
 *
 * @param report - the corpus report to render.
 * @returns Markdown text ending in one newline.
 */
export function renderCorpusReport(report: CorpusReport): string {
  const lines = [
    '# Context focus profile',
    '',
    'Read-only measurement of persisted Sessions. No session event is appended by this analysis.',
    '',
    ...renderScope(report),
    ...renderRequests(report.aggregate),
    ...renderShares(report.aggregate),
    ...renderSuperseded(report.aggregate),
    ...renderToolSurface(report.aggregate),
    ...renderSkillCatalog(report.aggregate),
    ...renderResults(report.aggregate),
    ...renderToolResultCost(report.aggregate),
    ...renderWaste(report.aggregate),
    ...renderTokens(report.aggregate.tokens),
    ...renderCompaction(report.aggregate),
    ...renderDepths(report.byDelegationDepth),
    ...renderSessions(report),
    ...renderRefused(report),
  ]
  return `${lines.join('\n')}\n`
}
