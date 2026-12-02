/**
 * Model-facing `candidate_store` tool. The tool is a consumer of
 * {@link CandidateStoreService}: it lists and shows candidates, proposes a body
 * the caller supplied, promotes one through the measurement gate, sweeps the
 * lifecycle, and recalls an archived candidate with its environment diff. The
 * complete records and bodies stay in the `candidate_store` domain and under its
 * body root; every result is bounded.
 * @module @deepseek-ai/dsh-candidate-store/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { CandidateStoreError } from './index.ts'
import type { CandidateClass, CandidateRecord, CandidateState, EnvironmentAspect, EnvironmentDiff, RecallRecord, SweepResult } from './types.ts'
import type {} from './index.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'candidate-store-tools'

/** Services required by the model-facing consumer. */
export const inject = ['tools', 'candidateStore']

/** Candidate rows returned when the caller does not ask for a bound. */
const DEFAULT_ROWS = 10

/** Largest candidate row count the model may request. */
const MAX_ROWS = 25

/** Longest draft body `show` returns before marking it truncated. */
const BODY_LIMIT = 8_000

/** Longest free text carried by one row. */
const TEXT_LIMIT = 300

/** Longest command shape or session id carried per list entry. */
const ENTRY_LIMIT = 120

/** Evidence entries carried per list. */
const EVIDENCE_LIMIT = 5

/** The operations the tool exposes. */
const OPERATIONS = ['list', 'show', 'propose', 'promote', 'sweep', 'recall'] as const

/** The artifact-ladder classes a proposal may name. */
const CLASSES: readonly CandidateClass[] = ['skill', 'script', 'note']

/** The lifecycle states a list may filter on. */
const STATES: readonly CandidateState[] = ['proposed', 'measured', 'active', 'stale', 'archived', 'recalled']

/** Refusal code reported when no archived candidate matches a recall. */
const RECALL_NONE = 'CANDIDATE_NOT_ARCHIVED'

/** Cap one text value for the model-facing projection. */
function boundText(value: string, limit: number = TEXT_LIMIT): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

/** Cap one list and bound each entry. */
function boundList(values: readonly string[]): string[] {
  return values.slice(0, EVIDENCE_LIMIT).map(value => boundText(value, ENTRY_LIMIT))
}

/** One compact list row. */
interface CandidateRowValue {
  /** Candidate id. */
  readonly id: string
  /** Skill name. */
  readonly name: string
  /** Artifact class. */
  readonly klass: CandidateClass
  /** Lifecycle state. */
  readonly state: CandidateState
  /** Inducing pattern id, or `null`. */
  readonly patternId: string | null
  /** Recall count. */
  readonly recallCount: number
  /** Project root. */
  readonly projectRoot: string
  /** Last use as an ISO-8601 instant. */
  readonly lastUsedAt: string
  /** Last record change as an ISO-8601 instant. */
  readonly updatedAt: string
  /** Measurement kind, or `null` when none is attached. */
  readonly measurement: 'trial' | 'human-approval' | null
}

/** A trial measurement as the tool reports it. */
interface TrialValue {
  /** Discriminator. */
  readonly kind: 'trial'
  /** Trial identity. */
  readonly trialId: string
  /** Suite the trial ran. */
  readonly suiteId: string
  /** Executed revision. */
  readonly revisionId: string
  /** Baseline score. */
  readonly baselineScore: number
  /** Candidate score. */
  readonly candidateScore: number
}

/** A human approval as the tool reports it. */
interface ApprovalValue {
  /** Discriminator. */
  readonly kind: 'human-approval'
  /** Who approved the candidate. */
  readonly approvedBy: string
  /** Why the person approved it, when recorded. */
  readonly note?: string
}

/** One tool-version entry. */
interface ToolVersionValue {
  /** Tool name. */
  readonly tool: string
  /** Version. */
  readonly version: string
}

/** One recorded environment. */
interface RecordedEnvironmentValue {
  /** Project root. */
  readonly projectRoot: string
  /** Bounded command shapes. */
  readonly commandShapes: string[]
  /** Recorded tool versions. */
  readonly toolVersions: ToolVersionValue[]
}

/** One complete candidate value. */
interface CandidateValue {
  /** Candidate id. */
  readonly id: string
  /** Skill name. */
  readonly name: string
  /** Bounded description. */
  readonly description: string
  /** Bounded when-to-use line, or `null`. */
  readonly whenToUse: string | null
  /** Artifact class. */
  readonly klass: CandidateClass
  /** Lifecycle state. */
  readonly state: CandidateState
  /** Inducing pattern id, or `null`. */
  readonly patternId: string | null
  /** Project root. */
  readonly projectRoot: string
  /** Root-relative draft body path. */
  readonly bodyPath: string
  /** Recall count. */
  readonly recallCount: number
  /** Archived candidate this record came from, or `null`. */
  readonly recalledFrom: string | null
  /** Promotion source, or `null`. */
  readonly promoteReason: 'measured' | 'human-approved' | null
  /** Attached measurement, or `null`. */
  readonly measurement: TrialValue | ApprovalValue | null
  /** Bounded evidence. */
  readonly evidence: {
    readonly occurrences: number
    readonly sessions: string[]
    readonly commandShapes: string[]
    readonly note: string | null
  }
  /** Recorded environment. */
  readonly environment: RecordedEnvironmentValue
  /** Proposal time as an ISO-8601 instant. */
  readonly createdAt: string
  /** Last change as an ISO-8601 instant. */
  readonly updatedAt: string
  /** Last use as an ISO-8601 instant. */
  readonly lastUsedAt: string
  /** Measurement time as an ISO-8601 instant, or `null`. */
  readonly measuredAt: string | null
  /** Activation time as an ISO-8601 instant, or `null`. */
  readonly activatedAt: string | null
  /** Archive time as an ISO-8601 instant, or `null`. */
  readonly archivedAt: string | null
  /** Recall time as an ISO-8601 instant, or `null`. */
  readonly recalledAt: string | null
}

/** One environment diff as the tool reports it. */
interface DiffValue {
  /** Project-root aspect. */
  readonly projectRoot: { readonly recorded: string; readonly current: string | null }
  /** Command-shape aspect with bounded lists. */
  readonly commandShapes: { readonly recorded: string[]; readonly current: string[] }
  /** Tool-version aspect. */
  readonly toolVersions: { readonly name: string; readonly recorded: string | null; readonly current: string | null }[]
  /** Aspects that changed. */
  readonly changed: EnvironmentAspect[]
}

/** One recall as the tool reports it. */
interface RecallValue {
  /** Recall id. */
  readonly id: string
  /** Inducing pattern id. */
  readonly patternId: string
  /** Archived candidate that was re-proposed. */
  readonly recalledCandidateId: string
  /** Newly proposed candidate id. */
  readonly candidateId: string
  /** Recall count. */
  readonly recallCount: number
  /** Recall time as an ISO-8601 instant. */
  readonly recalledAt: string
  /** Observed current environment. */
  readonly environment: {
    readonly projectRoot: string | null
    readonly commandShapes: string[]
    readonly toolVersions: ToolVersionValue[]
  }
  /** Stored environment diff. */
  readonly diff: DiffValue
  /** Revalidation brief. */
  readonly brief: string
}

/** One sweep as the tool reports it. */
interface SweepValue {
  /** Stored sweep id. */
  readonly sweepId: string
  /** Sweep clock as an ISO-8601 instant. */
  readonly sweptAt: string
  /** Candidates marked stale. */
  readonly markedStale: string[]
  /** Candidates archived. */
  readonly archived: string[]
  /** Candidates deleted. */
  readonly deleted: string[]
  /** Eligible archived candidates deletion was not requested for. */
  readonly deleteEligible: string[]
  /** Per-candidate transition failures. */
  readonly failures: {
    readonly candidateId: string
    readonly operation: 'archive' | 'delete'
    readonly reason: string
  }[]
}

/** One modelled refusal a consumer can route on without parsing text. */
interface Refusal {
  /** Stable code. */
  readonly code: string
  /** Human-readable report. */
  readonly message: string
}

/** Convert one coded store failure into the model-visible refusal. */
function refusalOf(error: unknown): Refusal | undefined {
  return error instanceof CandidateStoreError ? { code: error.code, message: error.message } : undefined
}

/** Project one record's measurement for the model. */
function measurementOf(record: CandidateRecord): TrialValue | ApprovalValue | null {
  const measurement = record.measurement
  if (measurement === undefined) return null
  if (measurement.kind === 'trial') {
    return {
      kind: 'trial',
      trialId: measurement.trialId,
      suiteId: measurement.suiteId,
      revisionId: measurement.revisionId,
      baselineScore: measurement.baselineScore,
      candidateScore: measurement.candidateScore,
    }
  }
  return {
    kind: 'human-approval',
    approvedBy: measurement.approvedBy,
    ...measurement.note === undefined ? {} : { note: measurement.note },
  }
}

/** Project one stored version map for the model, sorted by tool name. */
function versionsOf(versions: Readonly<Record<string, string>>): ToolVersionValue[] {
  return Object.entries(versions)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([tool, version]) => ({ tool, version: boundText(version, ENTRY_LIMIT) }))
}

/** Project one stored candidate onto the compact list row. */
function toRow(record: CandidateRecord): CandidateRowValue {
  return {
    id: record.id,
    name: record.name,
    klass: record.klass,
    state: record.state,
    patternId: record.patternId ?? null,
    recallCount: record.recallCount,
    projectRoot: record.projectRoot,
    lastUsedAt: new Date(record.lastUsedAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    measurement: record.measurement?.kind ?? null,
  }
}

/** Project one stored candidate onto the complete model-facing value. */
function toCandidate(record: CandidateRecord): CandidateValue {
  return {
    id: record.id,
    name: record.name,
    description: boundText(record.description),
    whenToUse: record.whenToUse === undefined ? null : boundText(record.whenToUse),
    klass: record.klass,
    state: record.state,
    patternId: record.patternId ?? null,
    projectRoot: record.projectRoot,
    bodyPath: record.bodyPath,
    recallCount: record.recallCount,
    recalledFrom: record.recalledFrom ?? null,
    promoteReason: record.promoteReason ?? null,
    measurement: measurementOf(record),
    evidence: {
      occurrences: record.evidence.occurrences,
      sessions: boundList(record.evidence.sessions),
      commandShapes: boundList(record.evidence.commandShapes),
      note: record.evidence.note === undefined ? null : boundText(record.evidence.note),
    },
    environment: {
      projectRoot: record.environment.projectRoot,
      commandShapes: boundList(record.environment.commandShapes),
      toolVersions: versionsOf(record.environment.toolVersions),
    },
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    lastUsedAt: new Date(record.lastUsedAt).toISOString(),
    measuredAt: record.measuredAt === undefined ? null : new Date(record.measuredAt).toISOString(),
    activatedAt: record.activatedAt === undefined ? null : new Date(record.activatedAt).toISOString(),
    archivedAt: record.archivedAt === undefined ? null : new Date(record.archivedAt).toISOString(),
    recalledAt: record.recalledAt === undefined ? null : new Date(record.recalledAt).toISOString(),
  }
}

/** Project one environment diff for the model. */
function toDiff(diff: EnvironmentDiff): DiffValue {
  return {
    projectRoot: { recorded: diff.projectRoot.recorded, current: diff.projectRoot.current },
    commandShapes: {
      recorded: boundList(diff.commandShapes.recorded),
      current: boundList(diff.commandShapes.current),
    },
    toolVersions: diff.toolVersions.map(entry => ({ ...entry })),
    changed: [...diff.changed],
  }
}

/** Project one stored recall for the model. */
function toRecall(recall: RecallRecord): RecallValue {
  return {
    id: recall.id,
    patternId: recall.patternId,
    recalledCandidateId: recall.recalledCandidateId,
    candidateId: recall.candidateId,
    recallCount: recall.recallCount,
    recalledAt: new Date(recall.recalledAt).toISOString(),
    environment: {
      projectRoot: recall.environment.projectRoot,
      commandShapes: boundList(recall.environment.commandShapes),
      toolVersions: versionsOf(recall.environment.toolVersions),
    },
    diff: toDiff(recall.diff),
    brief: recall.brief,
  }
}

/** Project one sweep result for the model. */
function toSweep(sweep: SweepResult): SweepValue {
  return {
    sweepId: sweep.sweepId,
    sweptAt: new Date(sweep.sweptAt).toISOString(),
    markedStale: [...sweep.markedStale],
    archived: [...sweep.archived],
    deleted: [...sweep.deleted],
    deleteEligible: [...sweep.deleteEligible],
    failures: sweep.failures.map(failure => ({ ...failure, reason: boundText(failure.reason) })),
  }
}

/** One candidate row in the output schema. */
const CANDIDATE_ROW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    name: { type: 'string', required: true },
    klass: { type: 'string', required: true, enum: CLASSES },
    state: { type: 'string', required: true, enum: STATES },
    patternId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    recallCount: { type: 'integer', required: true },
    projectRoot: { type: 'string', required: true },
    lastUsedAt: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
    measurement: { oneOf: [{ type: 'string', enum: ['trial', 'human-approval'] }, { type: 'null' }], required: true },
  },
} as const

/** One tool-version entry in the output schema. */
const TOOL_VERSION = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tool: { type: 'string', required: true },
    version: { type: 'string', required: true },
  },
} as const

/** One environment diff in the output schema. */
const ENVIRONMENT_DIFF = {
  type: 'object',
  additionalProperties: false,
  properties: {
    projectRoot: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        recorded: { type: 'string', required: true },
        current: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
      },
    },
    commandShapes: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        recorded: { type: 'array', required: true, items: { type: 'string' } },
        current: { type: 'array', required: true, items: { type: 'string' } },
      },
    },
    toolVersions: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          recorded: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
          current: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
        },
      },
    },
    changed: {
      type: 'array',
      required: true,
      items: { type: 'string', enum: ['projectRoot', 'commandShapes', 'toolVersions'] },
    },
  },
} as const

/** The complete candidate value in the output schema. */
const CANDIDATE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    name: { type: 'string', required: true },
    description: { type: 'string', required: true },
    whenToUse: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    klass: { type: 'string', required: true, enum: CLASSES },
    state: { type: 'string', required: true, enum: STATES },
    patternId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    projectRoot: { type: 'string', required: true },
    bodyPath: { type: 'string', required: true },
    recallCount: { type: 'integer', required: true },
    recalledFrom: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    promoteReason: { oneOf: [{ type: 'string', enum: ['measured', 'human-approved'] }, { type: 'null' }], required: true },
    measurement: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', required: true, enum: ['trial', 'human-approval'] },
            trialId: { type: 'string' },
            suiteId: { type: 'string' },
            revisionId: { type: 'string' },
            baselineScore: { type: 'number' },
            candidateScore: { type: 'number' },
            approvedBy: { type: 'string' },
            note: { type: 'string' },
          },
        },
        { type: 'null' },
      ],
      required: true,
    },
    evidence: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        occurrences: { type: 'integer', required: true },
        sessions: { type: 'array', required: true, items: { type: 'string' } },
        commandShapes: { type: 'array', required: true, items: { type: 'string' } },
        note: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
      },
    },
    environment: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        projectRoot: { type: 'string', required: true },
        commandShapes: { type: 'array', required: true, items: { type: 'string' } },
        toolVersions: { type: 'array', required: true, items: TOOL_VERSION },
      },
    },
    createdAt: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
    lastUsedAt: { type: 'string', required: true },
    measuredAt: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    activatedAt: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    archivedAt: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    recalledAt: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
  },
} as const

/** One recall in the output schema. */
const RECALL = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    patternId: { type: 'string', required: true },
    recalledCandidateId: { type: 'string', required: true },
    candidateId: { type: 'string', required: true },
    recallCount: { type: 'integer', required: true },
    recalledAt: { type: 'string', required: true },
    environment: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        projectRoot: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
        commandShapes: { type: 'array', required: true, items: { type: 'string' } },
        toolVersions: { type: 'array', required: true, items: TOOL_VERSION },
      },
    },
    diff: { ...ENVIRONMENT_DIFF, required: true },
    brief: { type: 'string', required: true },
  },
} as const

/** One sweep in the output schema. */
const SWEEP = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sweepId: { type: 'string', required: true },
    sweptAt: { type: 'string', required: true },
    markedStale: { type: 'array', required: true, items: { type: 'string' } },
    archived: { type: 'array', required: true, items: { type: 'string' } },
    deleted: { type: 'array', required: true, items: { type: 'string' } },
    deleteEligible: { type: 'array', required: true, items: { type: 'string' } },
    failures: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          candidateId: { type: 'string', required: true },
          operation: { type: 'string', required: true, enum: ['archive', 'delete'] },
          reason: { type: 'string', required: true },
        },
      },
    },
  },
} as const

/** The canonical output value and its schema, matched field for field. */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      operation: { type: 'string', required: true, enum: OPERATIONS },
      ok: { type: 'boolean', required: true },
      refusal: {
        type: 'object',
        additionalProperties: false,
        properties: {
          code: { type: 'string', required: true },
          message: { type: 'string', required: true },
        },
      },
      total: { type: 'integer' },
      returned: { type: 'integer' },
      truncated: { type: 'boolean' },
      candidates: { type: 'array', items: CANDIDATE_ROW },
      candidate: CANDIDATE,
      body: { type: 'string' },
      bodyTruncated: { type: 'boolean' },
      sweep: SWEEP,
      recall: RECALL,
    },
  } as const,
  render: (_args: unknown, value: object): [{ type: 'text'; text: string }] => [
    { type: 'text', text: JSON.stringify(value, null, 2) },
  ],
}

/**
 * Register `candidate_store` for the calling agent.
 * @param ctx - context carrying the tool registry and the candidate store.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'candidate_store',
    description:
      'Manage induced skills as a lifecycle: a proposal is a draft body plus evidence that no skill loader scans, promotion writes it into a skills directory the loader does scan, and stale, archived, and recalled candidates leave that directory while keeping their evidence. '
      + 'Promotion requires a measurement: a trial whose candidate score is not below its baseline, or a recorded human approval. Without one the store refuses with CANDIDATE_UNMEASURED rather than activating a plausible idea. '
      + 'A sweep marks an active candidate stale when it has not been used for the configured age and archives an already-stale one, which removes it from the loader directory but keeps its body and evidence; nothing is deleted unless the call explicitly requests deletion, and then only for an archived candidate past the deletion age whose project is not active. '
      + 'A recall re-enters an archived candidate as proposed, never as active, with an environment diff against the project root, command shapes, and tool versions recorded at validation; the recalled candidate must be measured again. '
      + 'list and show read the store, propose writes a caller-supplied body, promote activates it, sweep runs retirement, and recall re-proposes an archived match. Results are bounded; the complete records are in the candidate_store store.',
    parameters: {
      operation: {
        type: 'string',
        required: true,
        enum: OPERATIONS,
        description: 'Which lifecycle operation to run.',
      },
      candidateId: {
        type: 'string',
        description: 'Candidate id for show and promote.',
      },
      patternId: {
        type: 'string',
        description: 'Pattern id the candidate was induced from, for propose, and the match key for recall.',
      },
      klass: {
        type: 'string',
        enum: CLASSES,
        description: 'Artifact class for propose. Only skill can be promoted, because activation writes a skill bundle.',
      },
      name: {
        type: 'string',
        description: 'Lowercase hyphenated skill name for propose; it becomes the active bundle directory.',
      },
      description: {
        type: 'string',
        description: 'One-line description for propose; it becomes the promoted skill description.',
      },
      whenToUse: {
        type: 'string',
        description: 'Optional when-to-use line for propose; it becomes the promoted skill whenToUse.',
      },
      body: {
        type: 'string',
        description: 'Complete artifact body for propose. The store never writes or edits this content itself.',
      },
      projectRoot: {
        type: 'string',
        description: 'Absolute project root the pattern occurs in.',
      },
      occurrences: {
        type: 'integer',
        description: 'Occurrences the pattern was observed with, at least 1.',
      },
      sessions: {
        type: 'array',
        items: { type: 'string' },
        description: 'Session ids holding those occurrences, at least one.',
      },
      commandShapes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Command shapes the occurrences shared, for the recall environment diff.',
      },
      note: {
        type: 'string',
        description: 'Optional note retained with the evidence.',
      },
      state: {
        type: 'string',
        enum: STATES,
        description: 'Filter list to one lifecycle state.',
      },
      limit: {
        type: 'integer',
        description: `Maximum candidate rows to return, from 1 to ${String(MAX_ROWS)}; defaults to ${String(DEFAULT_ROWS)}.`,
      },
      reason: {
        type: 'string',
        enum: ['measured', 'human-approved'],
        description: 'Which source allows a promote: a qualifying trial result or a recorded human approval.',
      },
      trialId: {
        type: 'string',
        description: 'Trial identity for a measured promote; attached before promotion.',
      },
      suiteId: {
        type: 'string',
        description: 'Suite the measured promote trial ran.',
      },
      revisionId: {
        type: 'string',
        description: 'Candidate revision the measured promote trial executed.',
      },
      baselineScore: {
        type: 'number',
        description: 'Baseline score the measured promote trial compared against, from 0 to 1.',
      },
      candidateScore: {
        type: 'number',
        description: 'Score the candidate revision reached, from 0 to 1.',
      },
      approvedBy: {
        type: 'string',
        description: 'Who approved a human-approved promote; attached before promotion.',
      },
      approvalNote: {
        type: 'string',
        description: 'Optional reason retained with a human approval.',
      },
      deleteArchived: {
        type: 'boolean',
        description: 'For sweep: explicitly request deletion of archived candidates past the deletion age whose project is not active.',
      },
    },
    output: OUTPUT,
    isConcurrencySafe: () => false,
    async execute(args) {
      const operation = args.operation
      if (operation === 'list') {
        const rows = args.limit ?? DEFAULT_ROWS
        if (rows > MAX_ROWS) throw new Error(`candidate_store: limit must be at most ${String(MAX_ROWS)}`)
        const matched = ctx.candidateStore.list({
          ...args.state === undefined ? {} : { state: args.state },
          ...args.patternId === undefined ? {} : { patternId: args.patternId },
        })
        const returned = matched.slice(0, rows)
        return {
          operation,
          ok: true as const,
          total: matched.length,
          returned: returned.length,
          truncated: matched.length > returned.length,
          candidates: returned.map(toRow),
        }
      }
      if (operation === 'show') {
        if (args.candidateId === undefined) {
          return { operation, ok: false as const, refusal: { code: 'CANDIDATE_INVALID_ARGUMENT', message: 'show requires candidateId' } }
        }
        const record = ctx.candidateStore.get(args.candidateId)
        if (record === undefined) {
          return { operation, ok: false as const, refusal: { code: 'CANDIDATE_NOT_FOUND', message: `candidate "${args.candidateId}" is not in the store` } }
        }
        try {
          const body = await ctx.candidateStore.readBody(record.id)
          return {
            operation,
            ok: true as const,
            candidate: toCandidate(record),
            body: boundText(body, BODY_LIMIT),
            bodyTruncated: body.length > BODY_LIMIT,
          }
        } catch (error) {
          const refusal = refusalOf(error)
          /* v8 ignore start -- readBody reports every failure as a coded CandidateStoreError, so the fallback rethrow cannot run */
          if (refusal !== undefined) return { operation, ok: false as const, refusal }
          throw error
          /* v8 ignore stop */
        }
      }
      if (operation === 'propose') {
        if (args.klass === undefined || args.name === undefined || args.description === undefined
          || args.body === undefined || args.projectRoot === undefined || args.occurrences === undefined
          || args.sessions === undefined || args.commandShapes === undefined) {
          return {
            operation,
            ok: false as const,
            refusal: {
              code: 'CANDIDATE_INVALID_ARGUMENT',
              message: 'propose requires klass, name, description, body, projectRoot, occurrences, sessions, and commandShapes',
            },
          }
        }
        try {
          const record = await ctx.candidateStore.propose({
            ...args.patternId === undefined ? {} : { patternId: args.patternId },
            klass: args.klass,
            name: args.name,
            description: args.description,
            ...args.whenToUse === undefined ? {} : { whenToUse: args.whenToUse },
            body: args.body,
            projectRoot: args.projectRoot,
            evidence: {
              occurrences: args.occurrences,
              sessions: args.sessions,
              commandShapes: args.commandShapes,
              ...args.note === undefined ? {} : { note: args.note },
            },
          })
          return { operation, ok: true as const, candidate: toCandidate(record) }
        } catch (error) {
          const refusal = refusalOf(error)
          if (refusal !== undefined) return { operation, ok: false as const, refusal }
          throw error
        }
      }
      if (operation === 'promote') {
        if (args.candidateId === undefined) {
          return { operation, ok: false as const, refusal: { code: 'CANDIDATE_INVALID_ARGUMENT', message: 'promote requires candidateId' } }
        }
        if (args.reason === undefined) {
          return { operation, ok: false as const, refusal: { code: 'CANDIDATE_INVALID_ARGUMENT', message: 'promote requires reason' } }
        }
        const reason = args.reason
        try {
          const current = ctx.candidateStore.get(args.candidateId)
          if (current === undefined) {
            return { operation, ok: false as const, refusal: { code: 'CANDIDATE_NOT_FOUND', message: `candidate "${args.candidateId}" is not in the store` } }
          }
          const attachable = current.state === 'proposed' || current.state === 'measured'
          if (attachable && reason === 'measured' && args.trialId !== undefined) {
            if (args.suiteId === undefined || args.revisionId === undefined
              || args.baselineScore === undefined || args.candidateScore === undefined) {
              return {
                operation,
                ok: false as const,
                refusal: {
                  code: 'CANDIDATE_INVALID_ARGUMENT',
                  message: 'a measured promotion needs trialId, suiteId, revisionId, baselineScore, and candidateScore',
                },
              }
            }
            await ctx.candidateStore.attachMeasurement(current.id, {
              kind: 'trial',
              trialId: args.trialId,
              suiteId: args.suiteId,
              revisionId: args.revisionId,
              baselineScore: args.baselineScore,
              candidateScore: args.candidateScore,
            })
          }
          if (attachable && reason === 'human-approved' && args.approvedBy !== undefined) {
            await ctx.candidateStore.attachMeasurement(current.id, {
              kind: 'human-approval',
              approvedBy: args.approvedBy,
              ...args.approvalNote === undefined ? {} : { note: args.approvalNote },
            })
          }
          const record = await ctx.candidateStore.promote(current.id, reason)
          return { operation, ok: true as const, candidate: toCandidate(record) }
        } catch (error) {
          const refusal = refusalOf(error)
          if (refusal !== undefined) return { operation, ok: false as const, refusal }
          throw error
        }
      }
      if (operation === 'sweep') {
        const sweep = await ctx.candidateStore.sweep(Date.now(), { deleteArchived: args.deleteArchived === true })
        return { operation, ok: true as const, sweep: toSweep(sweep) }
      }
      // Every earlier operation returned, so the parameter schema leaves `recall`.
      if (args.patternId === undefined) {
        return { operation, ok: false as const, refusal: { code: 'CANDIDATE_INVALID_ARGUMENT', message: 'recall requires patternId' } }
      }
      try {
        const recall = await ctx.candidateStore.recallRequest(args.patternId)
        if (recall === undefined) {
          return {
            operation,
            ok: false as const,
            refusal: { code: RECALL_NONE, message: `no archived candidate matches pattern "${args.patternId}"` },
          }
        }
        const candidate = ctx.candidateStore.get(recall.candidateId)
        if (candidate === undefined) throw new Error(`candidate_store: recall ${recall.id} names a candidate the store no longer holds`)
        return { operation, ok: true as const, recall: toRecall(recall), candidate: toCandidate(candidate) }
      } catch (error) {
        const refusal = refusalOf(error)
        if (refusal !== undefined) return { operation, ok: false as const, refusal }
        throw error
      }
    },
  }))
}
