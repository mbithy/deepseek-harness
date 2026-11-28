/**
 * Deterministic evolve/held-out split over one suite's current task set.
 * @module @deepseek-ai/dsh-harness-suite/split
 */

import { createHash } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SplitRequest, SuiteSplit } from './types.ts'

/**
 * Ordering key of one task: the digest bytes followed by the id bytes, so one
 * comparison orders by digest and then by id. Hashing the salt and id keeps the
 * split identical on every machine without an RNG, locale, or directory order.
 * @param salt - campaign salt mixed into every digest.
 * @param id - task id appended as the digest's tie-break bytes.
 * @returns the digest bytes concatenated with the UTF-8 id bytes.
 */
function orderKey(salt: string, id: string): Buffer {
  const digest = createHash('sha256').update(`${salt}\u0000${id}`, 'utf8').digest()
  return Buffer.concat([digest, Buffer.from(id, 'utf8')])
}

/**
 * Partition one suite into evolve and held-out task ids.
 * @param request - the suite, the held-out fraction, and the campaign salt.
 * @returns held-out ids first, then evolve ids, each in `sha256` order; the
 *   held-out count is clamped to keep at least one id on each side.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` for a `heldOutRatio`
 *   outside `(0, 1)`, and `HARNESS_SUITE_UNSPLITTABLE` for fewer than two tasks.
 */
export function splitSuite(request: SplitRequest): SuiteSplit {
  const { suite, heldOutRatio, salt } = request
  if (!(heldOutRatio > 0 && heldOutRatio < 1)) {
    throw new HarnessError(
      `heldOutRatio must be strictly between 0 and 1, got ${String(heldOutRatio)}`,
      'HARNESS_SUITE_INVALID',
    )
  }
  if (suite.tasks.length < 2) {
    throw new HarnessError(
      `suite "${suite.id}" has ${suite.tasks.length} task(s); a split needs at least two`,
      'HARNESS_SUITE_UNSPLITTABLE',
    )
  }
  const ordered = suite.tasks
    .map(task => ({ id: task.id, key: orderKey(salt, task.id) }))
    .sort((left, right) => Buffer.compare(left.key, right.key))
  const heldOutCount = Math.max(1, Math.min(ordered.length - 1, Math.round(ordered.length * heldOutRatio)))
  return {
    suiteId: suite.id,
    heldOut: ordered.slice(0, heldOutCount).map(entry => entry.id),
    evolve: ordered.slice(heldOutCount).map(entry => entry.id),
  }
}
