/**
 * Model-facing `repetition_report` tool. The tool is a consumer of
 * {@link RepetitionMinerService}: it runs one incremental mining pass and
 * returns the highest-scoring patterns with the run record, bounded in rows and
 * step text. The complete accumulated records are on disk in the
 * `repetition_miner` storage domain; the tool result is a projection of them.
 * @module @deepseek-ai/dsh-repetition-miner/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {
  PatternClass,
  PatternRecord,
  PatternSource,
  RepetitionReportRow,
  RepetitionReportValue,
  RequestSolution,
} from './types.ts'
import type {} from './index.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'repetition-miner-tools'

/** Services required by the model-facing consumer. */
export const inject = ['tools', 'repetitionMiner']

/** Pattern rows returned when the caller does not ask for a bound. */
const DEFAULT_ROWS = 10

/** Largest pattern row count the model may request. */
const MAX_ROWS = 25

/** Longest step argument text the model-facing row carries. */
const STEP_TEXT_LIMIT = 120

/** Longest request shape the model-facing row carries. */
const REQUEST_TEXT_LIMIT = 200

/** Alternative handlings one request row carries. */
const MAX_ALTERNATIVES = 3

/** The artifact classes, in artifact-ladder order. */
const CLASSES: readonly PatternClass[] = ['script', 'tool', 'skill', 'note']

/** Every classification rule the miner can report. */
const RULES = ['all-shell', 'judgement-step', 'single-step', 'fixed-command', 'fixed-tool', 'stable-handling', 'variable-handling', 'no-handling'] as const

/** The extraction a record came from. */
const SOURCES: readonly PatternSource[] = ['user-request', 'tool-sequence']

/** One step of a reported handling. */
const STEP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    normalised: { type: 'string', required: true },
  },
} as const

/** One alternative handling of a request cluster. */
const ALTERNATIVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    steps: { type: 'array', required: true, items: STEP_SCHEMA },
    occurrences: { type: 'integer', required: true },
  },
} as const

/** One pattern row. */
const PATTERN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    source: { type: 'string', required: true, enum: SOURCES },
    class: { type: 'string', required: true, enum: CLASSES },
    rule: { type: 'string', required: true, enum: RULES },
    ambiguity: { oneOf: [{ type: 'string', enum: ['rules'] }, { type: 'null' }], required: true },
    request: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    steps: { type: 'array', required: true, items: STEP_SCHEMA },
    alternatives: { type: 'array', required: true, items: ALTERNATIVE_SCHEMA },
    occurrences: { type: 'integer', required: true },
    score: { type: 'number', required: true },
    sessions: { type: 'integer', required: true },
    turns: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
    firstSeen: { type: 'string', required: true },
    lastSeen: { type: 'string', required: true },
    failureRate: { oneOf: [{ type: 'number' }, { type: 'null' }], required: true },
  },
} as const

/** The run record this report came from. */
const RUN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    startedAt: { type: 'integer', required: true },
    finishedAt: { type: 'integer', required: true },
    source: { type: 'string', required: true, enum: SOURCES },
    sessionsScanned: { type: 'integer', required: true },
    eventsScanned: { type: 'integer', required: true },
    newPatterns: { type: 'integer', required: true },
    updatedPatterns: { type: 'integer', required: true },
    prunedPatterns: { type: 'integer', required: true },
  },
} as const

/** The canonical output value and its schema, matched field for field. */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      full: { type: 'boolean', required: true },
      source: { type: 'string', required: true, enum: SOURCES },
      run: { ...RUN_SCHEMA, required: true },
      totalMatched: { type: 'integer', required: true },
      returned: { type: 'integer', required: true },
      truncated: { type: 'boolean', required: true },
      patterns: { type: 'array', required: true, items: PATTERN_SCHEMA },
    },
  } as const,
  render: (_args: unknown, value: object): [{ type: 'text'; text: string }] => [
    { type: 'text', text: JSON.stringify(value, null, 2) },
  ],
}

/** Cap one text value for the model-facing row. */
function boundText(value: string, limit = STEP_TEXT_LIMIT): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

/** Project one handling's steps onto the model-facing form. */
function boundSteps(solution: RequestSolution): { name: string; normalised: string }[] {
  return solution.steps.map(step => ({ name: step.name, normalised: boundText(step.normalised) }))
}

/**
 * Project one stored pattern onto the model-facing row.
 * @param record - the stored pattern.
 * @returns the row with dates as ISO instants and its source-specific identity.
 */
function toRow(record: PatternRecord): RepetitionReportRow {
  const common = {
    id: record.id,
    source: record.source,
    class: record.class,
    rule: record.rule,
    occurrences: record.occurrences,
    score: record.score,
    sessions: record.sessions.length,
    firstSeen: new Date(record.firstSeen).toISOString(),
    lastSeen: new Date(record.lastSeen).toISOString(),
    failureRate: record.failureRate ?? null,
  }
  if (record.source === 'tool-sequence') {
    return {
      ...common,
      ambiguity: record.ambiguity ?? null,
      request: null,
      steps: record.steps.map(step => ({ name: step.name, normalised: boundText(step.normalised) })),
      alternatives: [],
      turns: record.turns,
    }
  }
  return {
    ...common,
    ambiguity: null,
    request: boundText(record.key, REQUEST_TEXT_LIMIT),
    steps: boundSteps(record.primary),
    alternatives: record.alternatives
      .slice(0, MAX_ALTERNATIVES)
      .map(solution => ({ steps: boundSteps(solution), occurrences: solution.occurrences })),
    turns: null,
  }
}

/**
 * Register `repetition_report` for the calling agent.
 * @param ctx - context carrying the tool registry and the miner service.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'repetition_report',
    description:
      'Mine your persisted Sessions for repeated work and report the highest-scoring patterns. This is a read-only '
      + 'analysis of Session logs: it appends no session event and changes no composition; its only durable writes are '
      + 'its own repetition_miner storage records. The deployment configures which repeated unit is mined. The default, '
      + '"user-request", mines the human prompt: the prompt is normalised into a request shape (lowercased, '
      + 'whitespace-collapsed, absolute paths, UUIDs, dates, 8+ hexadecimal ids and bare numbers replaced by tokens, '
      + 'leading fillers and trailing politeness removed), near-identical shapes are clustered by token-set Jaccard '
      + 'similarity at 0.8, and each occurrence is paired with the tool calls between the request and the end of its '
      + 'turn. The alternative, "tool-sequence", mines contiguous runs of tool calls inside a turn. By default each '
      + 'Session is mined only after its stored watermark, so new material adds only new occurrences; `full: true` '
      + 'rescans every Session from zero and re-derives the records, which the result reports. A pattern is stored once '
      + 'it repeats, so a request or sequence seen once is not a pattern. Every row is classed `script` for a fixed '
      + 'command sequence, `tool` for one fixed tool call, `skill` for a stable handling shape whose content varies, and '
      + '`note` for a repeated request whose handling differs every time or that ran no tool at all; `rule` names the '
      + 'rule that fired. Rows are ordered by `score`, an estimated payoff: more occurrences, more distinct Sessions, a '
      + 'longer handling, and a higher failure rate rank above a bare frequent habit, and a note ranks below the other '
      + 'classes. `occurrences` is reported so the frequency behind the score stays visible. A request row carries the '
      + 'request shape and its strongest handlings; a tool-sequence row carries the sequence itself. Failure rate is '
      + 'the fraction of occurrences whose turn did not complete, or null when no occurrence had a recorded turn '
      + 'outcome. The result carries at most `limit` rows with each text field bounded; the complete records are on '
      + 'disk in the repetition_miner storage domain.',
    parameters: {
      full: {
        type: 'boolean',
        description: 'Rescan every Session from zero and re-derive all records. Omit to mine only events after each Session watermark.',
      },
      klass: {
        type: 'string',
        enum: CLASSES,
        description: 'Return only this artifact class: script, tool, skill, or note.',
      },
      minOccurrences: {
        type: 'integer',
        description: 'Return only patterns that occurred at least this many times.',
      },
      minSessions: {
        type: 'integer',
        description: 'Return only patterns seen in at least this many distinct Sessions.',
      },
      limit: {
        type: 'integer',
        description: `Maximum pattern rows to return, from 1 to ${String(MAX_ROWS)}; defaults to ${String(DEFAULT_ROWS)}.`,
      },
    },
    output: OUTPUT,
    isConcurrencySafe: () => false,
    async execute(args): Promise<RepetitionReportValue> {
      const rows = args.limit ?? DEFAULT_ROWS
      if (rows > MAX_ROWS) {
        throw new Error(`repetition_report: limit must be at most ${String(MAX_ROWS)}`)
      }
      const run = await ctx.repetitionMiner.mine(args.full === true ? { full: true } : {})
      const page = await ctx.repetitionMiner.patterns({
        ...args.klass === undefined ? {} : { klass: args.klass },
        ...args.minOccurrences === undefined ? {} : { minOccurrences: args.minOccurrences },
        ...args.minSessions === undefined ? {} : { minSessions: args.minSessions },
        limit: rows,
      })
      return {
        full: run.full,
        source: run.source,
        run: {
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          source: run.source,
          sessionsScanned: run.sessionsScanned,
          eventsScanned: run.eventsScanned,
          newPatterns: run.newPatterns,
          updatedPatterns: run.updatedPatterns,
          prunedPatterns: run.prunedPatterns,
        },
        totalMatched: page.total,
        returned: page.patterns.length,
        truncated: page.total > page.patterns.length,
        patterns: page.patterns.map(toRow),
      }
    },
  }))
}
