/**
 * Vocabulary for the experimental harness trial: candidate row operations, the
 * revision a candidate materialises to, and the result of running one revision
 * against one suite split.
 * @module @deepseek-ai/dsh-harness-trial/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { HarnessSuite, SuiteId, SuiteSplit, TaskId } from '@deepseek-ai/dsh-harness-suite'
import type { Session } from '@deepseek-ai/dsh-session'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

export type { HarnessSuite, HarnessTask, SuiteId, SuiteSplit, TaskId } from '@deepseek-ai/dsh-harness-suite'

/** Content hash of one emitted revision overlay; equal YAML always compares equal. */
export type RevisionId = Branded<'RevisionId'>

/** Identity of one executed trial. */
export type TrialId = Branded<'TrialId'>

/**
 * One operation a candidate applies to a composition row. `config` carries the
 * complete row config, never a delta: a patch replaces `config` wholesale, so a
 * delta would silently drop every key the candidate did not repeat.
 */
export type OverlayRowOp =
  | { readonly kind: 'config'; readonly rowId: string; readonly config: Readonly<Record<string, JsonValue>> }
  | { readonly kind: 'disable'; readonly rowId: string }
  | { readonly kind: 'enable'; readonly rowId: string }
  | {
    readonly kind: 'insert'
    readonly entry: {
      readonly id: string
      readonly name: string
      readonly config?: Readonly<Record<string, JsonValue>> | undefined
    }
  }

/** A candidate composition change before it is materialised to a revision file. */
export interface CandidateOverlay {
  /** Human summary of the intended change. */
  readonly summary: string
  /** Row operations in application order. */
  readonly ops: readonly OverlayRowOp[]
}

/**
 * One composition row as the live Loader resolved it in this process: the row
 * id, the plugin name, the post-schema config, and whether it is disabled.
 */
export interface ResolvedEntry {
  /** Patch row id a candidate addresses. */
  readonly id: string
  /** Plugin package name the row mounts. */
  readonly name: string
  /** Resolved post-schema config; never an unevaluated `!!js` expression. */
  readonly config: Readonly<Record<string, JsonValue>>
  /** Whether the row is disabled in the resolved composition. */
  readonly disabled: boolean
}

/** Input to `materializeRevision`. */
export interface MaterializeRequest {
  /** Candidate to materialise. */
  readonly overlay: CandidateOverlay
  /** Resolved base entries, from the live composition in this process. */
  readonly base: readonly ResolvedEntry[]
  /** Rows no candidate may touch. */
  readonly frozenRowIds: readonly string[]
}

/** One candidate materialised to the YAML text a `--patch` overlay applies. */
export interface MaterializedRevision {
  /** Hex `sha256` of `yaml`. */
  readonly revisionId: RevisionId
  /** Patch-list YAML handed to `--patch`. */
  readonly yaml: string
  /** Row operations in application order, for the improvement record. */
  readonly ops: readonly OverlayRowOp[]
  /** Candidate summary recorded with the revision. */
  readonly summary: string
}

/** Durable record of one materialised revision, as stored in the `revisions` table. */
export interface RevisionRecord {
  /** Emitted patch-list YAML. */
  readonly yaml: string
  /** Row operations the revision was built from. */
  readonly ops: readonly OverlayRowOp[]
  /** Candidate summary recorded with the revision. */
  readonly summary: string
  /** Unix epoch milliseconds when the revision was written. */
  readonly createdAt: number
}

/** Provider usage for one child run, summed across its model calls. */
export interface TrialUsage {
  /** Prompt tokens billed by the provider. */
  readonly inputTokens: number
  /** Completion tokens billed by the provider. */
  readonly outputTokens: number
  /** Total tokens billed by the provider. */
  readonly totalTokens: number
}

/** Input to `HarnessTrialService.run`. */
export interface TrialRequest {
  /** Suite the task set comes from. */
  readonly suite: HarnessSuite
  /** Split selecting the task set. */
  readonly split: SuiteSplit
  /** Split side to run. A model-facing caller always passes `evolve`. */
  readonly which: 'evolve' | 'heldOut'
  /** Subset of the selected side; omission runs every task on it. */
  readonly taskIds?: readonly TaskId[]
  /** Materialised candidate, including the YAML `--patch` applies. */
  readonly revision: MaterializedRevision
  /** `dsh` profile the child boots. */
  readonly profile: string
  /**
   * Independent attempts per task. A task's score is the mean pass rate over
   * its rollouts, and a single rollout is one sample of model behaviour.
   * Defaults to the configured `rolloutsPerTask`.
   */
  readonly rolloutsPerTask?: number
  /** Session that owns the trial events; the caller passes `exec.agent.session`. */
  readonly session: Session
  /** Cancels the remaining tasks and terminates a running child. */
  readonly signal?: AbortSignal
}

/** One task's aggregate outcome across its rollouts. */
export interface TrialTaskResult {
  /** Task the result belongs to. */
  readonly taskId: TaskId
  /** True only when every rollout's verifier exited zero. */
  readonly passed: boolean
  /** Exit code of the last rollout's child; null when it failed to start or was terminated. */
  readonly exitCode: number | null
  /** Exit code of the last rollout's verifier; null when it could not be spawned. */
  readonly verifierExitCode: number | null
  /** Bounded tail of the child's structured output, for the failure digest. */
  readonly evidence: string
  /** Provider usage summed over every rollout. */
  readonly usage: TrialUsage
  /** Wall-clock duration of every rollout of this task. */
  readonly durationMs: number
  /** The child session id reported by the last rollout, when the child reported one. */
  readonly sessionId?: string | undefined  /** Number of independent rollouts this task ran. */
  readonly rollouts: number
  /** Fraction of rollouts whose verifier passed; the task's score. */
  readonly passRate: number
}

/** One revision measured against one suite split. */
export interface TrialResult {
  /** Trial identity. */
  readonly id: TrialId
  /** Revision the trial executed. */
  readonly revisionId: RevisionId
  /** Suite the task set came from. */
  readonly suiteId: SuiteId
  /** Split side that ran. */
  readonly which: 'evolve' | 'heldOut'
  /** Task results in split order, so two runs compare field by field. */
  readonly tasks: readonly TrialTaskResult[]
  /** Mean per-task pass rate; equals `passed / tasks.length` at one rollout per task. */
  readonly score: number
  /** Provider usage summed over every task and rollout. */
  readonly totalUsage: TrialUsage
  /** Wall-clock duration of the trial. */
  readonly durationMs: number
  /** Unix epoch milliseconds when the trial started. */
  readonly startedAt: number
  /** Unix epoch milliseconds when the trial finished. */
  readonly completedAt: number
}
