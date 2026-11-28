/**
 * Model-facing `harness_trial` tool: measures one candidate composition against
 * a suite's evolve split and returns the verified score with its token cost. A
 * function plugin behind the package's `./tools` subpath, so mounting it never
 * mounts the service twice.
 * @module @deepseek-ai/dsh-harness-trial/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { ZodType } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { FROZEN_ROW_IDS, materializeRevision } from './overlay.ts'
import type { CandidateOverlay, OverlayRowOp, TrialResult } from './types.ts'

/** Plugin name for the tool-bearing mount. */
export const name = 'harness-trial-tools'

/** The tool needs the registry, the trial service, and the suite loader. */
export const inject = ['tools', 'harnessTrial', 'harnessSuite']

/** Configuration of the `harness_trial` tool. */
export interface Config {
  /** Fraction of tasks held out from every measurement this tool runs. */
  heldOutRatio: number
  /** Stable salt separating this deployment's split from another's. */
  salt: string
}

/** Runtime schema of {@link Config}. */
export const Config: z<Config> = z.object({
  heldOutRatio: z.number().min(0).max(1).default(0.5),
  salt: z.string().min(1).default('harness-trial'),
})

/** One row operation as the model supplied it; validated at this JSON boundary. */
const overlayRowOpSchema: ZodType<OverlayRowOp> = zod.discriminatedUnion('kind', [
  zod.object({
    kind: zod.literal('config'),
    rowId: zod.string().min(1),
    config: zod.record(zod.string(), zod.json()),
  }),
  zod.object({ kind: zod.literal('disable'), rowId: zod.string().min(1) }),
  zod.object({ kind: zod.literal('enable'), rowId: zod.string().min(1) }),
  zod.object({
    kind: zod.literal('insert'),
    entry: zod.object({
      id: zod.string().min(1),
      name: zod.string().min(1),
      config: zod.record(zod.string(), zod.json()).optional(),
    }),
  }),
])

/** Canonical tool output: either the measured result or a refusal the caller can act on. */
const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    score: { type: 'number', description: 'Mean per-task pass rate over the evolve split, between 0 and 1.' },
    totalUsage: {
      type: 'object',
      additionalProperties: false,
      properties: {
        inputTokens: { type: 'number', required: true },
        outputTokens: { type: 'number', required: true },
        totalTokens: { type: 'number', required: true },
      },
    },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string', required: true },
          passed: { type: 'boolean', required: true },
          rollouts: { type: 'number', required: true },
          passRate: { type: 'number', required: true },
          verifierExitCode: { type: 'number' },
        },
      },
    },
    error: {
      type: 'object',
      additionalProperties: false,
      properties: {
        code: { type: 'string', required: true },
        message: { type: 'string', required: true },
      },
    },
  },
} as const

/** Describe one measured trial as model-facing text. */
function renderResult(value: {
  score?: number
  totalUsage?: { inputTokens: number; outputTokens: number; totalTokens: number }
  tasks?: readonly { taskId: string; passed: boolean; rollouts: number; passRate: number; verifierExitCode?: number }[]
  error?: { code: string; message: string }
}): { type: 'text'; text: string }[] {
  if (value.error !== undefined) {
    return [{ type: 'text', text: `Trial refused (${value.error.code}): ${value.error.message}` }]
  }
  const tasks = value.tasks ?? []
  const passed = tasks.filter(task => task.passed).length
  const lines = [
    `Score ${String(value.score ?? 0)} over ${String(tasks.length)} task(s): ${String(passed)} passed.`,
    ...tasks.map(task => `- ${task.taskId}: ${task.passed ? 'passed' : 'failed'} `
      + `(${String(task.passRate)} over ${String(task.rollouts)} rollout(s), verifier exit `
      + `${String(task.verifierExitCode ?? 'n/a')})`),
    `Tokens: ${String(value.totalUsage?.totalTokens ?? 0)} total `
    + `(${String(value.totalUsage?.inputTokens ?? 0)} input, ${String(value.totalUsage?.outputTokens ?? 0)} output).`,
  ]
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * Map one stored trial to the tool's canonical result value.
 * @param result - the stored trial result.
 * @returns the tool output value.
 */
function toolValue(result: TrialResult): {
  score: number
  totalUsage: { inputTokens: number; outputTokens: number; totalTokens: number }
  tasks: { taskId: string; passed: boolean; rollouts: number; passRate: number; verifierExitCode?: number }[]
} {
  return {
    score: result.score,
    totalUsage: result.totalUsage,
    tasks: result.tasks.map(task => ({
      taskId: task.taskId,
      passed: task.passed,
      rollouts: task.rollouts,
      passRate: task.passRate,
      ...task.verifierExitCode === null ? {} : { verifierExitCode: task.verifierExitCode },
    })),
  }
}

/**
 * Register the `harness_trial` tool.
 * @param ctx - registrant context carrying the tool registry, the trial service, and the suite loader.
 * @param config - the deployment's split fraction and salt.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.tools.register(defineTool({
    name: 'harness_trial',
    description:
      'Measure a candidate change to the harness composition against a task suite. '
      + 'Each task runs in a separate child process and passes only when its own verifier '
      + 'exits zero, so the score is measured in the world rather than reported by a model. '
      + 'The candidate is a list of row operations: `config` (the complete config of one row), '
      + '`disable`, `enable`, or `insert`. Rows that decide safety and persistence are frozen '
      + 'and a candidate touching one is refused with its code.',
    parameters: {
      suitePath: {
        type: 'string',
        required: true,
        description: 'Directory holding the suite\'s suite.yaml and tasks/.',
      },
      overlayOps: {
        type: 'array',
        required: true,
        items: { type: 'json' },
        description: 'Candidate row operations, applied in order to the current composition.',
      },
      profile: {
        type: 'string',
        description: 'Profile each child boots; omitted uses the profile the service is configured with.',
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => renderResult(value),
    },
    async execute(args, exec): Promise<{
      score?: number
      totalUsage?: { inputTokens: number; outputTokens: number; totalTokens: number }
      tasks?: { taskId: string; passed: boolean; rollouts: number; passRate: number; verifierExitCode?: number }[]
      error?: { code: string; message: string }
    }> {
      const session = exec.agent?.session
      if (session === undefined) {
        return { error: { code: 'HARNESS_TRIAL_NO_SESSION', message: 'harness_trial requires an owning agent session' } }
      }
      try {
        return toolValue(await measure(ctx, config, args, session, exec.signal))
      } catch (error) {
        if (error instanceof HarnessError) return { error: { code: error.code, message: error.message } }
        throw error
      }
    },
    presentCall: call => ({ card: 'generic', title: 'Measure harness trial', kind: 'other', rawInput: call.overlayOps }),
    presentResult: (_args, _result) => ({ card: 'generic', title: 'Harness trial', kind: 'other' }),
  }))
}

/**
 * Load the suite, split it, materialise the candidate, and run the evolve side.
 * @param ctx - context carrying the services the measurement uses.
 * @param config - split fraction and salt.
 * @param args - validated tool arguments.
 * @param session - Session that receives the trial events.
 * @param signal - caller cancellation.
 * @returns the stored trial result.
 * @throws {@link HarnessError} for a candidate the composition refuses, an
 *   invalid overlay operation, or a measurement that cannot be scored.
 */
async function measure(
  ctx: Context,
  config: Config,
  args: { suitePath: string; overlayOps: readonly JsonValue[]; profile?: string },
  session: Session,
  signal: AbortSignal,
): Promise<TrialResult> {
  const suite = await ctx.harnessSuite.load(args.suitePath)
  const split = ctx.harnessSuite.split(suite, { heldOutRatio: config.heldOutRatio, salt: config.salt })
  const ops = args.overlayOps.map((op, index) => {
    const parsed = overlayRowOpSchema.safeParse(op)
    if (!parsed.success) {
      throw new HarnessError(
        `overlay operation ${String(index)} is invalid: ${parsed.error.issues.map(issue => issue.message).join('; ')}`,
        'HARNESS_CANDIDATE_INVALID',
      )
    }
    return parsed.data
  })
  const overlay: CandidateOverlay = { summary: `harness_trial over ${suite.id}`, ops }
  const revision = materializeRevision({ overlay, base: await ctx.harnessTrial.resolvedEntries(), frozenRowIds: FROZEN_ROW_IDS })
  return ctx.harnessTrial.run({
    suite,
    split,
    which: 'evolve',
    revision,
    profile: args.profile ?? ctx.harnessTrial.defaultProfile(),
    session,
    signal,
  })
}
