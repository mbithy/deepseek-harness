/**
 * Candidate materialisation: the complete-row config merge a patch forces, the
 * frozen-row security guard, and the patch-list YAML one revision is.
 * @module @deepseek-ai/dsh-harness-trial/overlay
 */

import { createHash } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { stringify as stringifyYaml } from 'yaml'
import type {
  MaterializedRevision,
  MaterializeRequest,
  OverlayRowOp,
  ResolvedEntry,
  RevisionId,
} from './types.ts'

/**
 * Composition rows no candidate may change. This is a security invariant, not
 * policy: the set is fixed by the design spec, a deployment may not add to it
 * or remove from it, and it is listed here in full so a reader can check every
 * id against the shipped composition.
 */
export const FROZEN_ROW_IDS: readonly string[] = [
  'agent-loop',
  'system-prompt',
  'tools',
  'sandbox',
  'sandbox-policy',
  'permission',
  'approval',
  'session',
  'session-persistence-jsonl',
  'storage',
  'storage-json',
  'storage-domain',
  'harness-trial',
  'improvement-memory',
  'self-improvement',
]

/**
 * Frozen ids whose owning package ships in a later stage of this plan. A
 * composition built before that package exists cannot resolve them, so their
 * absence is not a broken frozen list; they stay frozen for every candidate
 * operation and become load-required the moment the row is mounted.
 */
const FROZEN_ROWS_AWAITING_PACKAGE: ReadonlySet<string> = new Set([
  'improvement-memory',
  'self-improvement',
])

/**
 * One base config value still written as an unevaluated loader expression.
 * `dsh --dump-config` prints these verbatim, so a base taken from that output
 * would put literal expression text into every candidate that completes a
 * config. The live Loader evaluates them; a value of this shape proves the
 * base did not come from it.
 */
const UNRESOLVED_EXPRESSION = /^\s*!{1,2}js\b/

/**
 * Merge one candidate's config delta into the resolved base config.
 * @param base - complete resolved row config.
 * @param delta - keys the candidate sets; a `null` value removes the key.
 * @returns a new object with every base key the delta does not mention kept.
 * @throws {@link HarnessError} `HARNESS_CANDIDATE_UNRESOLVED` when a base value
 *   is still an unevaluated `!!js` expression.
 */
export function mergeConfig(
  base: Readonly<Record<string, JsonValue>>,
  delta: Readonly<Record<string, JsonValue>>,
): Record<string, JsonValue> {
  assertResolvedConfig(base, undefined)
  const merged: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(base)) {
    const removed = Object.hasOwn(delta, key) && delta[key] === null
    if (!removed) merged[key] = value
  }
  for (const [key, value] of Object.entries(delta)) {
    if (value !== null) merged[key] = value
  }
  return merged
}

/**
 * Reject a resolved-config value that is still an unevaluated expression,
 * naming the row and path that carried it.
 * @param value - the resolved config value to inspect.
 * @param rowId - row whose config is being read, when known.
 * @param path - dotted path inside the config, for the diagnostic.
 * @throws {@link HarnessError} `HARNESS_CANDIDATE_UNRESOLVED`.
 */
function assertResolvedConfig(value: JsonValue, rowId: string | undefined, path = ''): void {
  if (typeof value === 'string') {
    if (!UNRESOLVED_EXPRESSION.test(value)) return
    const where = rowId === undefined ? 'base config' : `row "${rowId}" config`
    throw new HarnessError(
      `${where} value at ${path === '' ? '<root>' : path} is an unevaluated loader expression `
      + `${JSON.stringify(value)}; read the base from resolvedEntries(), not from --dump-config`,
      'HARNESS_CANDIDATE_UNRESOLVED',
    )
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      assertResolvedConfig(item, rowId, `${path}[${String(index)}]`)
    }
    return
  }
  if (value === null || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    assertResolvedConfig(item, rowId, path === '' ? key : `${path}.${key}`)
  }
}

/**
 * Resolve one row operation to the patch entry that expresses it. `disable` and
 * `enable` emit `disabled: true` / `disabled: false` plus the row id because a
 * patch accepting arbitrary keys would otherwise treat a literal `disable:` key
 * as an ignored extra field.
 * @param op - the row operation to express.
 * @param base - resolved entries the operation applies over.
 * @returns the patch entry for one operation.
 */
function patchEntryOf(op: OverlayRowOp, base: ReadonlyMap<string, ResolvedEntry>): Record<string, unknown> {
  switch (op.kind) {
    case 'config': {
      const row = base.get(op.rowId)
      /* v8 ignore next -- materializeRevision proves every addressed row resolves before emission. */
      if (row === undefined) throw new HarnessError(`unknown row "${op.rowId}"`, 'HARNESS_CANDIDATE_UNKNOWN_ROW')
      assertResolvedConfig(row.config, op.rowId)
      return { id: op.rowId, config: mergeConfig(row.config, op.config) }
    }
    case 'enable':
      return { id: op.rowId, disabled: false }
    case 'disable':
      return { id: op.rowId, disabled: true }
    case 'insert':
      return {
        insert: [{
          id: op.entry.id,
          name: op.entry.name,
          ...op.entry.config === undefined ? {} : { config: op.entry.config },
        }],
      }
    /* v8 ignore next -- the discriminated union is closed. */
    default:
      return op satisfies never
  }
}

/**
 * Serialise row operations to the patch-list YAML a `--patch` overlay applies.
 * Pure formatting: the caller validates operations against the composition.
 * @param ops - row operations in application order.
 * @param base - resolved entries the `config` operations merge over.
 * @returns the YAML patch list, without a trailing newline beyond the serializer's.
 */
export function emitRevisionYaml(
  ops: readonly OverlayRowOp[],
  base: readonly ResolvedEntry[],
): string {
  const byId = new Map(base.map(entry => [entry.id, entry]))
  return stringifyYaml(ops.map(op => patchEntryOf(op, byId)), { lineWidth: 0 })
}

/**
 * Materialise a candidate against the resolved base composition.
 * @param request - candidate, resolved base entries, and the frozen row ids.
 * @returns the emitted YAML, its content hash, and the operations in order.
 * @throws {@link HarnessError} `HARNESS_CANDIDATE_FROZEN` when any operation
 *   targets a frozen row, and `HARNESS_CANDIDATE_UNKNOWN_ROW` when a
 *   `config`/`disable`/`enable` operation names a row the base does not have.
 *   Both are refused before any file is written.
 */
export function materializeRevision(request: MaterializeRequest): MaterializedRevision {
  const { overlay, base, frozenRowIds } = request
  const byId = new Map(base.map(entry => [entry.id, entry]))
  const frozen = new Set(frozenRowIds)
  for (const op of overlay.ops) {
    const rowId = op.kind === 'insert' ? op.entry.id : op.rowId
    if (frozen.has(rowId)) {
      throw new HarnessError(
        `candidate operation "${op.kind}" targets frozen row "${rowId}"; frozen rows are a security invariant`,
        'HARNESS_CANDIDATE_FROZEN',
      )
    }
    if (op.kind !== 'insert' && !byId.has(op.rowId)) {
      throw new HarnessError(
        `candidate operation "${op.kind}" names row "${op.rowId}", which the composition does not have`,
        'HARNESS_CANDIDATE_UNKNOWN_ROW',
      )
    }
  }
  const yaml = emitRevisionYaml(overlay.ops, base)
  return {
    revisionId: brandString<RevisionId>(createHash('sha256').update(yaml, 'utf8').digest('hex')),
    yaml,
    ops: [...overlay.ops],
    summary: overlay.summary,
  }
}

/**
 * Reject a composition that does not resolve every frozen row it is required to
 * carry. A frozen list that names a row the composition does not have protects
 * nothing, so the failure is loud and happens before any candidate runs.
 * @param entries - resolved composition entries in Loader order.
 * @param required - frozen ids the current composition is expected to carry.
 * @throws {@link HarnessError} `HARNESS_FROZEN_ROW_UNRESOLVED` naming every
 *   missing id.
 */
export function assertFrozenRowsResolved(
  entries: readonly ResolvedEntry[],
  required: readonly string[] = FROZEN_ROW_IDS.filter(id => !FROZEN_ROWS_AWAITING_PACKAGE.has(id)),
): void {
  const resolved = new Set(entries.map(entry => entry.id))
  const missing = required.filter(id => !resolved.has(id))
  if (missing.length === 0) return
  throw new HarnessError(
    `composition does not resolve frozen row(s) ${missing.map(id => JSON.stringify(id)).join(', ')}; `
    + 'a frozen row id that no longer exists protects nothing',
    'HARNESS_FROZEN_ROW_UNRESOLVED',
  )
}

/** Frozen ids this stage of the plan requires at load. */
export const REQUIRED_FROZEN_ROW_IDS: readonly string[] = FROZEN_ROW_IDS.filter(
  id => !FROZEN_ROWS_AWAITING_PACKAGE.has(id),
)
