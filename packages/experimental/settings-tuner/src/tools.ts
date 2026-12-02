/**
 * Model-facing `settings_tuner` tool: measures an ordered ladder of values for
 * one Config field of one composition row and returns the measured table with the
 * Pareto winner, its overlay, and the reason. It applies nothing. A function
 * plugin behind the package's `./tools` subpath, so mounting it never mounts the
 * service twice.
 * @module @deepseek-ai/dsh-settings-tuner/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { TuneArm, TuneProposal, TuneReport } from './types.ts'
import type {} from './service.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'settings-tuner-tools'

/** Services required by the model-facing consumer. */
export const inject = ['tools', 'settingsTuner', 'harnessTrial']

/** One measured arm in the output schema. */
const ARM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    value: { type: 'json', required: true },
    isCurrent: { type: 'boolean', required: true },
    trialId: { type: 'string', required: true },
    revisionId: { type: 'string', required: true },
    overlayYaml: { type: 'string', required: true },
    score: { type: 'number', required: true },
    totalTokens: { type: 'number', required: true },
    contextBytesPerRequest: { type: 'number', required: true },
    contextRequests: { type: 'number', required: true },
    admissible: { type: 'boolean', required: true },
  },
} as const

/** The proposal in the output schema. */
const PROPOSAL = {
  type: 'object',
  additionalProperties: false,
  properties: {
    rowId: { type: 'string', required: true },
    configPath: { type: 'string', required: true },
    value: { type: 'json', required: true },
    overlayYaml: { type: 'string', required: true },
    reason: { type: 'string', required: true },
  },
} as const

/** The canonical output value and its schema, matched field for field. */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean', required: true },
      status: { type: 'string', enum: ['tuned', 'budget-limited'] },
      rowId: { type: 'string' },
      configPath: { type: 'string' },
      current: { type: 'json' },
      arms: { type: 'array', items: ARM },
      winner: ARM,
      proposal: PROPOSAL,
      maxTokens: { type: 'integer' },
      spentTokens: { type: 'integer' },
      notice: { type: 'string', enum: ['emitted', 'not-needed', 'failed'] },
      error: {
        type: 'object',
        additionalProperties: false,
        properties: {
          code: { type: 'string', required: true },
          message: { type: 'string', required: true },
        },
      },
    },
  } as const,
  render: (_args: unknown, value: object): [{ type: 'text'; text: string }] => [
    { type: 'text', text: JSON.stringify(value, null, 2) },
  ],
}

/** The value one call returns: a completed run, or a refusal the caller can act on. */
interface ToolValue {
  /** Whether the run produced a report. */
  readonly ok: boolean
  /** Run outcome, present when the ladder finished or the budget stopped it. */
  readonly status?: TuneReport['status']
  /** Row the run addressed. */
  readonly rowId?: string
  /** Field the run addressed. */
  readonly configPath?: string
  /** Value the composition already resolves. */
  readonly current?: JsonValue
  /** Measured arms in run order. */
  readonly arms?: TuneArm[]
  /** Pareto winner. */
  readonly winner?: TuneArm
  /** Proposed change, present only when the winner differs. */
  readonly proposal?: TuneProposal
  /** Token allowance the run was given. */
  readonly maxTokens?: number
  /** Provider tokens every measured arm spent. */
  readonly spentTokens?: number
  /** Whether a notice was delivered. */
  readonly notice?: TuneReport['notice']
  /** Coded refusal, present when the run could not start or could not measure. */
  readonly error?: { readonly code: string; readonly message: string }
}

/**
 * Register `settings_tuner` for the calling agent.
 * @param ctx - registrant context carrying the tool registry, the tuner, and the trial service.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'settings_tuner',
    description:
      'Measure a small ladder of values for one Config field of one composition row and propose the best one. '
      + 'Each value is a real harness trial on the suite\'s evolve split, and each arm also folds its child Sessions '
      + 'through the context report, so a value is judged on its outcome and on its context together. '
      + 'Only values whose trial score is not below the current value\'s and whose context bytes per request are not '
      + 'above it are admissible; among those the lowest context wins, then the lowest token usage, then the earliest '
      + 'ladder position. The result carries every measured arm, the overlay YAML that would set the winner, and a '
      + 'reason. Nothing is applied: a person applies the overlay through the profile or plugin configuration. '
      + 'Every arm spends real tokens, so the call requires an explicit token budget and stops when that budget is '
      + 'exceeded, reporting the arms it measured instead of finishing silently.',
    parameters: {
      rowId: {
        type: 'string',
        required: true,
        description: 'Composition row id whose Config field is tuned, for example "tool-fs".',
      },
      configPath: {
        type: 'string',
        required: true,
        description: 'Dotted path of the field inside that row\'s config, for example "readMaxBytes".',
      },
      candidates: {
        type: 'array',
        required: true,
        items: { type: 'json' },
        description: 'Ordered candidate values. The current value is measured first and is never measured twice.',
      },
      suitePath: {
        type: 'string',
        required: true,
        description: 'Directory holding the suite\'s suite.yaml and tasks/.',
      },
      profile: {
        type: 'string',
        description: 'Profile every arm child boots; omitted uses the profile the trial service is configured with.',
      },
      maxTokens: {
        type: 'integer',
        required: true,
        description: 'Provider tokens every arm may spend in total; the run stops launching arms once the total passes it.',
      },
    },
    output: OUTPUT,
    isConcurrencySafe: () => false,
    async execute(args, exec): Promise<ToolValue> {
      const agent = exec.agent
      if (agent === undefined) {
        return { ok: false, error: { code: 'SETTINGS_TUNER_NO_AGENT', message: 'settings_tuner requires a calling agent' } }
      }
      try {
        const report = await ctx.settingsTuner.tune({
          rowId: args.rowId,
          configPath: args.configPath,
          candidates: args.candidates,
          suitePath: args.suitePath,
          profile: args.profile ?? ctx.harnessTrial.defaultProfile(),
          budget: { maxTokens: args.maxTokens },
          agent,
          signal: exec.signal,
        })
        return {
          ok: true,
          status: report.status,
          rowId: report.rowId,
          configPath: report.configPath,
          current: report.current,
          arms: [...report.arms],
          maxTokens: report.maxTokens,
          spentTokens: report.spentTokens,
          notice: report.notice,
          ...report.winner === undefined ? {} : { winner: report.winner },
          ...report.proposal === undefined ? {} : { proposal: report.proposal },
        }
      } catch (error) {
        if (error instanceof HarnessError) return { ok: false, error: { code: error.code, message: error.message } }
        throw error
      }
    },
    presentCall: call => ({ card: 'generic', title: 'Tune a settings field', kind: 'other', rawInput: call.candidates }),
    presentResult: (_args, _result) => ({ card: 'generic', title: 'Settings tuner', kind: 'other' }),
  }))
}
