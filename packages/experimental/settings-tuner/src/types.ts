/**
 * Vocabulary for the settings tuner: one candidate ladder over one Config field,
 * the measured arms, and the report that proposes a winner without applying it.
 * @module @deepseek-ai/dsh-settings-tuner/types
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { RevisionId, TrialId } from '@deepseek-ai/dsh-harness-trial'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Whether the ladder finished, or stopped because the token budget ran out. */
export type TuneStatus = 'tuned' | 'budget-limited'

/** Whether the run delivered a notice: one is emitted only when the winner differs. */
export type TuneNotice = 'emitted' | 'not-needed' | 'failed'

/** The token allowance one `tune` call may spend across every arm. */
export interface TuneBudget {
  /**
   * Provider tokens every arm may spend in total. An arm that pushes the total
   * past this bound is measured and reported, and no further arm starts.
   */
  readonly maxTokens: number
}

/** Input to `SettingsTunerService.tune`. */
export interface TuneRequest {
  /** Row id of the composition row whose field is tuned. */
  readonly rowId: string
  /** Dotted path of the field inside that row's config, for example `readMaxBytes`. */
  readonly configPath: string
  /** Ordered candidate ladder. The current value is measured first and is never repeated. */
  readonly candidates: readonly JsonValue[]
  /** Directory holding the suite's `suite.yaml` and `tasks/`. */
  readonly suitePath: string
  /** `dsh` profile every arm child boots. */
  readonly profile: string
  /** Token allowance for this run. */
  readonly budget: TuneBudget
  /** Agent that receives the change notice and owns the trial events. */
  readonly agent: Agent
  /** Cancels the remaining arms. */
  readonly signal?: AbortSignal
}

/** One measured ladder value, or the current value measured as the baseline. */
export interface TuneArm {
  /** Field value this arm's overlay sets. */
  readonly value: JsonValue
  /** Whether this arm measured the value the composition already resolves. */
  readonly isCurrent: boolean
  /** Trial the arm ran. */
  readonly trialId: TrialId
  /** Revision the arm executed; its content hash of the one-field overlay. */
  readonly revisionId: RevisionId
  /** Patch-list YAML this arm applied, which changes the one field and nothing else. */
  readonly overlayYaml: string
  /** Mean per-task pass rate over the evolve split, from the trial. */
  readonly score: number
  /** Provider tokens the arm spent. */
  readonly totalTokens: number
  /** Mean exact message-text bytes of the arm's child request surfaces. */
  readonly contextBytesPerRequest: number
  /** Request observations the mean covers. */
  readonly contextRequests: number
  /** Whether the arm's score and context are not worse than the current value's. */
  readonly admissible: boolean
}

/** The proposed change: the overlay a human would apply, and why. */
export interface TuneProposal {
  /** Row the overlay patches. */
  readonly rowId: string
  /** Field the overlay sets. */
  readonly configPath: string
  /** Winning value. */
  readonly value: JsonValue
  /** Patch-list YAML that would set the winner; nothing writes it. */
  readonly overlayYaml: string
  /** One paragraph naming the measured evidence behind the choice. */
  readonly reason: string
}

/** One completed or budget-limited run. */
export interface TuneReport {
  /** `tuned` once every planned arm was measured; `budget-limited` when the allowance stopped it. */
  readonly status: TuneStatus
  /** Row id the run addressed. */
  readonly rowId: string
  /** Field the run addressed. */
  readonly configPath: string
  /** Value the resolved composition holds now. */
  readonly current: JsonValue
  /** Measured arms: the current value first, then the ladder in declaration order. */
  readonly arms: readonly TuneArm[]
  /** Pareto winner, absent on a budget-limited run. */
  readonly winner: TuneArm | undefined
  /** Proposal for the winner, absent on a budget-limited run. */
  readonly proposal: TuneProposal | undefined
  /** Token allowance the run was given. */
  readonly maxTokens: number
  /** Provider tokens every measured arm spent. */
  readonly spentTokens: number
  /** Whether the run changed its own context: only a differing winner emits. */
  readonly notice: TuneNotice
}
