/**
 * The three log-only `harness-trial/*` session events. None changes message
 * content: they record what a trial measured so the durable log reconstructs it.
 * This package declares them; a consumer that only appends one takes a
 * type-only import of this module.
 * @module @deepseek-ai/dsh-harness-trial/events
 */

import type { Session } from '@deepseek-ai/dsh-session'
import type { TrialResult, TrialTaskResult, TrialUsage } from './types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * A trial accepted its task set and started its first child.
     * @param data - trial identity, executed revision, suite, split side, and the selected task ids.
     */
    'harness-trial/started': {
      trialId: string
      revisionId: string
      suiteId: string
      which: 'evolve' | 'heldOut'
      taskIds: readonly string[]
    }
    /**
     * One task was decided in the world across its rollouts.
     * @param data - trial and task identity, the verdict, both exit codes, duration, and summed usage.
     */
    'harness-trial/task': {
      trialId: string
      taskId: string
      passed: boolean
      exitCode: number | null
      verifierExitCode: number | null
      durationMs: number
      usage: TrialUsage
    }
    /**
     * A trial finished and stored its result.
     * @param data - trial identity, the mean score, summed usage, and duration.
     */
    'harness-trial/completed': {
      trialId: string
      score: number
      totalUsage: TrialUsage
      durationMs: number
    }
  }
}

/**
 * Append the trial-start record.
 * @param session - Session that owns the trial events.
 * @param result - trial identity, revision, suite, and the split side that runs.
 * @param taskIds - task ids selected for this trial, in split order.
 */
export function appendTrialStarted(
  session: Session,
  result: Pick<TrialResult, 'id' | 'revisionId' | 'suiteId' | 'which'>,
  taskIds: readonly string[],
): void {
  session.append('harness-trial/started', {
    trialId: result.id,
    revisionId: result.revisionId,
    suiteId: result.suiteId,
    which: result.which,
    taskIds: [...taskIds],
  })
}

/**
 * Append one task's decided outcome.
 * @param session - Session that owns the trial events.
 * @param trialId - trial the task belongs to.
 * @param task - the decided task result.
 */
export function appendTrialTask(session: Session, trialId: string, task: TrialTaskResult): void {
  session.append('harness-trial/task', {
    trialId,
    taskId: task.taskId,
    passed: task.passed,
    exitCode: task.exitCode,
    verifierExitCode: task.verifierExitCode,
    durationMs: task.durationMs,
    usage: task.usage,
  })
}

/**
 * Append the trial-completed record.
 * @param session - Session that owns the trial events.
 * @param result - the stored trial result.
 */
export function appendTrialCompleted(session: Session, result: TrialResult): void {
  session.append('harness-trial/completed', {
    trialId: result.id,
    score: result.score,
    totalUsage: result.totalUsage,
    durationMs: result.durationMs,
  })
}
