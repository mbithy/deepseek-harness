/**
 * Model-facing `context_report` tool. The tool is a consumer of
 * {@link ContextReportService}: it renders the corpus aggregate as JSON and
 * appends nothing itself beyond the executor's ordinary call and result events.
 * @module @deepseek-ai/dsh-context-report/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ShareComponent } from './types.ts'
import type {} from './index.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'context-report-tools'

/** Services required by the model-facing consumer. */
export const inject = ['tools', 'contextReport']

/** Largest `limit` the model may request. */
const MAX_LIMIT = 200

/** Component order in the model-facing share rows. */
const SHARE_COMPONENTS: readonly ShareComponent[] = [
  'systemPrompt',
  'runtimeContext',
  'toolResults',
  'skillCatalog',
  'conversation',
]

/** Byte total plus contributing record count. */
const SIZE_COUNT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    count: { type: 'integer', required: true },
    bytes: { type: 'integer', required: true },
  },
} as const

/** One component's exact bytes and approximate tokens. */
const SHARE_ROW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    component: {
      type: 'string',
      required: true,
      enum: ['systemPrompt', 'runtimeContext', 'toolResults', 'skillCatalog', 'conversation'],
    },
    bytes: { type: 'integer', required: true },
    byteShare: { type: 'number', required: true },
    tokens: { type: 'integer', required: true },
    tokenShare: { type: 'number', required: true },
  },
} as const

/** One ranked tool result. */
const NAMED_BYTES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
  },
} as const

/** Advertised tool schemas across the corpus. */
const TOOL_SURFACE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    advertisedCount: { type: 'integer', required: true },
    meanAdvertisedCount: { type: 'number', required: true },
    deferredCount: { type: 'integer', required: true },
    schemaBytes: { type: 'integer', required: true },
    neverCalledCount: { type: 'integer', required: true },
  },
} as const

/** Skill catalog cost across the corpus. */
const SKILL_CATALOG_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    entryCount: { type: 'integer', required: true },
    meanEntryCount: { type: 'number', required: true },
    descriptionBytes: { type: 'integer', required: true },
  },
} as const

/** Tool result bytes across the corpus. */
const RESULT_BYTES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    count: { type: 'integer', required: true },
    totalBytes: { type: 'integer', required: true },
    spilledCount: { type: 'integer', required: true },
    largest: { type: 'array', required: true, items: NAMED_BYTES_SCHEMA },
  },
} as const

/** Repeated and empty work across the corpus. */
const WASTE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    repeatedCalls: { type: 'integer', required: true },
    repeatedCallGroups: { type: 'integer', required: true },
    repeatedReads: { type: 'integer', required: true },
    emptySteps: { type: 'integer', required: true },
  },
} as const

/** Provider token usage across the corpus. */
const TOKENS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    inputTokens: { type: 'integer', required: true },
    outputTokens: { type: 'integer', required: true },
    cacheReadTokens: { type: 'integer', required: true },
    cacheWriteTokens: { type: 'integer', required: true },
    totalTokens: { type: 'integer', required: true },
    cacheReadShare: { type: 'number', required: true },
  },
} as const

/** Compaction shadowing across the corpus. */
const COMPACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    count: { type: 'integer', required: true },
    summaries: { type: 'integer', required: true },
    prunes: { type: 'integer', required: true },
    shadowedTokenCount: { type: 'integer', required: true },
  },
} as const

/** The canonical output value and its schema, matched field for field. */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      sessions: { type: 'integer', required: true },
      includeSubagents: { type: 'boolean', required: true },
      limit: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
      refused: { type: 'integer', required: true },
      requests: { type: 'integer', required: true },
      meanRequestsPerSession: { type: 'number', required: true },
      contextBytes: { type: 'number', required: true },
      shares: { type: 'array', required: true, items: SHARE_ROW_SCHEMA },
      supersededRuntimeContext: SIZE_COUNT_SCHEMA,
      toolSurface: TOOL_SURFACE_SCHEMA,
      skillCatalog: SKILL_CATALOG_SCHEMA,
      resultBytes: RESULT_BYTES_SCHEMA,
      waste: WASTE_SCHEMA,
      tokens: TOKENS_SCHEMA,
      compaction: COMPACTION_SCHEMA,
    },
  } as const,
  render: (_args: unknown, value: object): [{ type: 'text'; text: string }] => [
    { type: 'text', text: JSON.stringify(value, null, 2) },
  ],
}

/**
 * Register `context_report` for the calling agent.
 * @param ctx - context carrying the tool registry and the report service.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'context_report',
    description:
      'Report a read-only focus profile over your persisted sessions: request count, context bytes, '
      + 'component shares, advertised tool surface, skill-catalog cost, tool-result bytes, repeated work, '
      + 'token usage, cache-read share, and compaction shadowing. Counts, byte totals, and provider token '
      + 'usage are exact; token shares are heuristic estimates. The result is the corpus aggregate as JSON. '
      + 'This analysis appends no session events and changes nothing.',
    parameters: {
      limit: {
        type: 'integer',
        description: 'Maximum sessions to analyze, newest first, from 1 to 200. Omit to analyze every matching session.',
      },
      includeSubagents: {
        type: 'boolean',
        description: 'Include subagent child sessions, counting only each child\'s own events. Defaults to false.',
      },
    },
    output: OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args) {
      if (args.limit !== undefined && args.limit > MAX_LIMIT) {
        throw new Error(`context_report: limit must be at most ${String(MAX_LIMIT)}`)
      }
      const report = await ctx.contextReport.corpus({
        ...args.limit === undefined ? {} : { limit: args.limit },
        ...args.includeSubagents === undefined ? {} : { includeSubagents: args.includeSubagents },
      })
      const aggregate = report.aggregate
      return {
        sessions: aggregate.sessions,
        includeSubagents: report.scope.includeSubagents,
        limit: report.scope.limit,
        refused: report.refused.length,
        requests: aggregate.requests,
        meanRequestsPerSession: aggregate.meanRequestsPerSession,
        contextBytes: aggregate.contextBytes,
        shares: SHARE_COMPONENTS.map(component => ({ component, ...aggregate.share[component] })),
        supersededRuntimeContext: aggregate.supersededRuntimeContext,
        toolSurface: aggregate.toolSurface,
        skillCatalog: aggregate.skillCatalog,
        resultBytes: aggregate.resultBytes,
        waste: aggregate.waste,
        tokens: aggregate.tokens,
        compaction: aggregate.compaction,
      }
    },
  }))
}
