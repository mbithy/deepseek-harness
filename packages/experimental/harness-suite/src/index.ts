/**
 * Experimental harness suite: loads one task suite from a directory and computes
 * its deterministic evolve/held-out split. Appends no session events, declares
 * no storage domain, and makes no model calls.
 * @module @deepseek-ai/dsh-harness-suite
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { loadSuite } from './load.ts'
import { splitSuite } from './split.ts'
import type { HarnessSuite, HarnessTask, SuiteId, SuiteSplit, SplitRequest, TaskId } from './types.ts'

export type * from './types.ts'
export { splitSuite } from './split.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    harnessSuite: HarnessSuiteService
  }
}

/**
 * Loads task suites from disk and resolves their deterministic evolve/held-out
 * partitions. Suites are cached per canonical root and indexed by suite id, so a
 * split resolves against the most recently loaded suite that declares its id.
 */
export default class HarnessSuiteService extends Service {
  /** Suites are read through the mounted filesystem provider. */
  static inject = ['fs']

  private readonly loadsByRoot = new Map<string, Promise<HarnessSuite>>()
  private readonly loaded = new Map<SuiteId, HarnessSuite>()

  constructor(ctx: Context) {
    super(ctx, 'harnessSuite')
  }

  /**
   * Load and cache one suite rooted at `path`.
   * @param path - directory holding `suite.yaml` and `tasks/`; a relative path
   *   resolves against the filesystem provider's working directory.
   * @returns the validated suite; a repeated load of the same root returns the
   *   cached instance instead of reading the files again.
   * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` or
   *   `HARNESS_SUITE_UNSPLITTABLE` for an unusable suite; the failed root is not
   *   cached, so a corrected suite loads next time.
   */
  async load(path: string): Promise<HarnessSuite> {
    const root = this.ctx.fs.processPath(await this.ctx.fs.resolve(path))
    const cached = this.loadsByRoot.get(root)
    if (cached !== undefined) return cached
    const loading = loadSuite(this.ctx.fs, root)
    this.loadsByRoot.set(root, loading)
    try {
      const suite = await loading
      this.loaded.set(suite.id, suite)
      return suite
    } catch (error) {
      this.loadsByRoot.delete(root)
      throw error
    }
  }

  /**
   * Compute the deterministic split of a loaded suite.
   * @param suite - suite whose current task set is partitioned.
   * @param request - held-out fraction and campaign salt.
   * @returns the held-out and evolve task ids in `sha256` order.
   * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` or
   *   `HARNESS_SUITE_UNSPLITTABLE` for an unusable request.
   */
  split(suite: HarnessSuite, request: Omit<SplitRequest, 'suite'>): SuiteSplit {
    return splitSuite({ suite, ...request })
  }

  /**
   * Resolve task ids declared by one side of a split.
   * @param split - split produced by {@link split} for a loaded suite.
   * @param which - split side to select from.
   * @param ids - subset to resolve; omission selects every task on that side.
   * @returns the selected tasks in split order.
   * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` when the suite is not
   *   loaded, a requested id is not declared by that side, or a split id does not
   *   resolve to a task, so a held-out id can never be selected as an evolve task.
   */
  select(split: SuiteSplit, which: 'evolve' | 'heldOut', ids?: readonly TaskId[]): readonly HarnessTask[] {
    const suite = this.loaded.get(split.suiteId)
    if (suite === undefined) {
      throw new HarnessError(
        `suite "${split.suiteId}" is not loaded; call load(path) before selecting tasks`,
        'HARNESS_SUITE_INVALID',
      )
    }
    const side = which === 'evolve' ? split.evolve : split.heldOut
    const requested = ids === undefined ? undefined : new Set(ids)
    if (requested !== undefined) {
      for (const id of requested) {
        if (!side.includes(id)) {
          throw new HarnessError(
            `task "${id}" is not declared in the ${which} split of suite "${split.suiteId}"`,
            'HARNESS_SUITE_INVALID',
          )
        }
      }
    }
    const tasksById = new Map(suite.tasks.map(task => [task.id, task]))
    return side.flatMap((id) => {
      if (requested !== undefined && !requested.has(id)) return []
      const task = tasksById.get(id)
      if (task === undefined) {
        throw new HarnessError(
          `task "${id}" is declared in the ${which} split but absent from suite "${split.suiteId}"`,
          'HARNESS_SUITE_INVALID',
        )
      }
      return [task]
    })
  }
}
