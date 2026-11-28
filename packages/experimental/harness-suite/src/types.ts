/**
 * Vocabulary for the experimental harness suite: task and suite identities, the
 * loaded task record, and the deterministic evolve/held-out partition.
 * @module @deepseek-ai/dsh-harness-suite/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identity of one task inside one suite, equal to its directory name. */
export type TaskId = Branded<'TaskId'>

/** Identity of one suite, declared once in its `suite.yaml`. */
export type SuiteId = Branded<'SuiteId'>

/**
 * One task the harness is measured on: the instruction handed to a child agent,
 * its world verifier, and an optional fixture directory.
 */
export interface HarnessTask {
  /** Directory name under `tasks/`, matching `^[a-z0-9][a-z0-9-]*$`. */
  readonly id: TaskId
  /** Human label shown in reports. */
  readonly title: string
  /** `task.md` content handed to the child agent. */
  readonly instruction: string
  /** Verifier spawned in the workspace after the task turn; it is never shell-interpreted. */
  readonly verify: { readonly argv: readonly string[] }
  /** Task timeout, defaulted from the suite's `defaultTimeoutMs`. */
  readonly timeoutMs: number
  /** Environment variables added to the task's child processes. */
  readonly env: Readonly<Record<string, string>>
  /** Absolute directory of the optional `fixture/`, copied into the workspace before the run. */
  readonly fixtureDir: string | undefined
}

/** One named task set loaded from disk, with its tasks in id order. */
export interface HarnessSuite {
  /** `suite.yaml` id; the key a split resolves against. */
  readonly id: SuiteId
  /** Canonical absolute suite root holding `suite.yaml` and `tasks/`. */
  readonly root: string
  /** Optional human description from `suite.yaml`. */
  readonly description: string | undefined
  /** Every task, sorted by id in UTF-8 code-unit order. */
  readonly tasks: readonly HarnessTask[]
}

/** Deterministic evolve/held-out partition of one suite. */
export interface SuiteSplit {
  /** Suite the partition was computed for. */
  readonly suiteId: SuiteId
  /** Task ids the improvement loop may measure and learn from. */
  readonly evolve: readonly TaskId[]
  /** Task ids reserved for the final score; never recorded against an attempt. */
  readonly heldOut: readonly TaskId[]
}

/** Input to `splitSuite`. */
export interface SplitRequest {
  /** Suite whose current task set is partitioned. */
  readonly suite: HarnessSuite
  /** Fraction of tasks held out, strictly between 0 and 1; 0.5 mirrors the paper's split. */
  readonly heldOutRatio: number
  /** Stable salt so two campaigns on one suite can use different splits. */
  readonly salt: string
}
