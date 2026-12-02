/**
 * The proposal reason and the single change notice one tuning run emits. The
 * notice states the row, the field, both values, both measured deltas, and that
 * nothing was applied.
 * @module @deepseek-ai/dsh-settings-tuner/notice
 */

import { boundContextSummary } from '@deepseek-ai/dsh-llm'
import { formatDelta, formatMeasure } from './tune.ts'
import type { TuneArm } from './types.ts'

/** Character bound on the complete notice text. */
export const NOTICE_TEXT_MAX_CHARS = 1_200

/**
 * Stable framing for the notice.
 *
 * The framing is package-owned prose rather than a summary of the numbers, so a
 * model can tell a measured proposal from a human instruction.
 */
const NOTICE_PREAMBLE = [
  '[SETTINGS TUNER]',
  'A tuning run measured one Config field of one composition row over the evolve split of a task suite.',
  'This notice is a proposal. Nothing has been applied; a person applies it through the profile or plugin configuration.',
].join('\n')

/** The two measured arms a notice and a reason compare. */
export interface TuneComparison {
  /** Row both arms patched. */
  readonly rowId: string
  /** Field both arms set. */
  readonly configPath: string
  /** Arm that measured the value the composition already resolves. */
  readonly baseline: TuneArm
  /** Admissible arm the Pareto rule selected. */
  readonly winner: TuneArm
  /** Every measured arm of the run, the current value first. */
  readonly arms: readonly TuneArm[]
  /** Provider tokens the run spent. */
  readonly spentTokens: number
  /** Token allowance the run was given. */
  readonly maxTokens: number
}

/** Render one JSON value for prose. */
function renderValue(value: TuneArm['value']): string {
  return JSON.stringify(value)
}

/**
 * Render the one-line account shown without expanding the notice row.
 * @param comparison - the measured arms the notice compares.
 * @returns a bounded single line naming the row, the field, and both values.
 */
export function tuneNoticeSummary(comparison: TuneComparison): string {
  return boundContextSummary(
    `settings tuner: ${comparison.rowId}.${comparison.configPath} `
    + `${renderValue(comparison.baseline.value)} -> ${renderValue(comparison.winner.value)}`,
  )
}

/**
 * Render the single change notice for one differing winner.
 * @param comparison - the measured arms, the run's spend, and its allowance.
 * @returns the bounded notice text.
 */
export function renderTuneNotice(comparison: TuneComparison): string {
  const { baseline, winner } = comparison
  const scoreDelta = winner.score - baseline.score
  const contextDelta = winner.contextBytesPerRequest - baseline.contextBytesPerRequest
  const lines = [
    NOTICE_PREAMBLE,
    `row: ${comparison.rowId}`,
    `field: ${comparison.configPath}`,
    `current: ${renderValue(baseline.value)}`,
    `proposed: ${renderValue(winner.value)}`,
    `trial_score: ${formatMeasure(baseline.score)} -> ${formatMeasure(winner.score)} (${formatDelta(scoreDelta)})`,
    'context_bytes_per_request: '
    + `${formatMeasure(baseline.contextBytesPerRequest)} -> ${formatMeasure(winner.contextBytesPerRequest)} `
    + `(${formatDelta(contextDelta)})`,
    `arms_measured: ${String(comparison.arms.length)}`,
    `tokens_spent: ${String(comparison.spentTokens)} of ${String(comparison.maxTokens)}`,
  ]
  const text = lines.join('\n')
  return text.length <= NOTICE_TEXT_MAX_CHARS ? text : `${text.slice(0, NOTICE_TEXT_MAX_CHARS - 1)}…`
}

/**
 * Render the proposal's one-paragraph reason: what the winner measured, how many
 * arms competed, and the rule that selected it.
 * @param comparison - the measured arms the proposal compares.
 * @returns one paragraph naming the evidence behind the choice.
 */
export function renderProposalReason(comparison: TuneComparison): string {
  const { baseline, winner, arms } = comparison
  const admissible = arms.filter(arm => arm.admissible).length
  const scoreDelta = winner.score - baseline.score
  const contextDelta = winner.contextBytesPerRequest - baseline.contextBytesPerRequest
  return `Chose ${comparison.configPath}=${renderValue(winner.value)} for row ${comparison.rowId} out of ${String(arms.length)} measured arm(s) on the evolve split, `
    + `${String(admissible)} of them admissible: its trial score is ${formatMeasure(winner.score)} against the current value's ${formatMeasure(baseline.score)} (${formatDelta(scoreDelta)}), `
    + `and its context is ${formatMeasure(winner.contextBytesPerRequest)} bytes per request against ${formatMeasure(baseline.contextBytesPerRequest)} (${formatDelta(contextDelta)}). `
    + 'An arm is admissible when its score is not below the current value\'s and its context bytes per request are not above it; '
    + 'among admissible arms the lowest context wins, then the lowest token usage, then the earliest position in the ladder. '
    + 'Nothing was applied; the overlay in this proposal is what a person would apply.'
}
