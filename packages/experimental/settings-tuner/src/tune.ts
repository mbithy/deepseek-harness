/**
 * The two decisions a tuning run makes without a service: the one-field
 * candidate overlay each arm executes, and the Pareto rule that picks a winner
 * from the measured arms.
 * @module @deepseek-ai/dsh-settings-tuner/tune
 */

import type { CandidateOverlay } from '@deepseek-ai/dsh-harness-trial'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { withConfigValue } from './config-path.ts'
import type { TuneArm } from './types.ts'

/**
 * Build one arm's candidate: a `config` operation carrying the row's complete
 * config with the tuned field replaced.
 *
 * A `config` operation is a whole-row replacement, so every other resolved field
 * is repeated here. An arm that changed a second field would measure a
 * different composition and its comparison would be worthless.
 *
 * @param rowId - row the operation patches.
 * @param configPath - dotted path of the tuned field.
 * @param value - value this arm sets.
 * @param resolvedConfig - the row's complete resolved config.
 * @returns the single-operation candidate overlay.
 */
export function armOverlay(
  rowId: string,
  configPath: string,
  value: JsonValue,
  resolvedConfig: Readonly<Record<string, JsonValue>>,
): CandidateOverlay {
  return {
    summary: `settings-tuner: ${rowId}.${configPath} = ${JSON.stringify(value)}`,
    ops: [{
      kind: 'config',
      rowId,
      config: withConfigValue(resolvedConfig, configPath, value),
    }],
  }
}

/**
 * Whether one arm is admissible: its trial score is not below the current
 * value's and its context bytes per request are not above it. A value that
 * lowers context by lowering the score is refused, and so is one that raises
 * both.
 * @param arm - candidate arm.
 * @param baseline - arm that measured the value the composition already resolves.
 * @returns whether both conditions hold.
 */
export function isAdmissible(arm: TuneArm, baseline: TuneArm): boolean {
  return arm.score >= baseline.score && arm.contextBytesPerRequest <= baseline.contextBytesPerRequest
}

/**
 * Mark every arm admissible or not against the run's first arm.
 * @param arms - measured arms in run order, the current value first.
 * @returns the arms with `admissible` filled in, in the same order.
 */
export function markAdmissible(arms: readonly TuneArm[]): TuneArm[] {
  const baseline = arms[0]
  /* v8 ignore next -- tune() always measures the current value as the first arm. */
  if (baseline === undefined) return []
  return arms.map(arm => ({ ...arm, admissible: isAdmissible(arm, baseline) }))
}

/**
 * Pick the Pareto winner among admissible arms: the lowest context bytes per
 * request, then the lowest token usage, then the earliest position in the run
 * order. Position is the tie-break, and the current value occupies position
 * zero, so an arm that measures exactly like the current value never wins and
 * never produces a notice.
 * @param arms - admissible-marked arms in run order.
 * @returns the winning arm, or undefined when none is admissible.
 */
export function selectWinner(arms: readonly TuneArm[]): TuneArm | undefined {
  let winner: TuneArm | undefined
  for (const arm of arms) {
    if (!arm.admissible) continue
    if (winner === undefined
      || arm.contextBytesPerRequest < winner.contextBytesPerRequest
      || (arm.contextBytesPerRequest === winner.contextBytesPerRequest && arm.totalTokens < winner.totalTokens)) {
      winner = arm
    }
  }
  return winner
}

/**
 * Render a measurement for prose: at most two decimal places, without a
 * trailing `.0`.
 * @param value - measured number.
 * @returns its compact decimal text.
 */
export function formatMeasure(value: number): string {
  return String(Number(value.toFixed(2)))
}

/**
 * Render a signed delta for prose.
 * @param value - new measurement minus the current value's.
 * @returns the delta with an explicit sign.
 */
export function formatDelta(value: number): string {
  const rounded = Number(value.toFixed(2))
  return rounded > 0 ? `+${String(rounded)}` : String(rounded)
}
