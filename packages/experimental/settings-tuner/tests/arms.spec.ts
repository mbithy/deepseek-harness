/**
 * Behavior suite for the two decisions a tuning run makes: the one-field
 * candidate overlay each arm executes, and the Pareto rule that selects a
 * winner. Nothing here boots a service.
 */

import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { materializeRevision } from '@deepseek-ai/dsh-harness-trial'
import type { ResolvedEntry, RevisionId, TrialId } from '@deepseek-ai/dsh-harness-trial'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  armOverlay,
  configPathSegments,
  configValueAt,
  markAdmissible,
  sameJsonValue,
  selectWinner,
  withConfigValue,
} from '../src/index.ts'
import type { TuneArm } from '../src/index.ts'

/** The row the specs tune, with two fields the tuner must leave alone. */
const BASE: readonly ResolvedEntry[] = [
  {
    id: 'tool-fs',
    name: 'cordis:@deepseek-ai/dsh-tool-fs',
    config: { readMaxBytes: 51_200, readMaxLines: 2_000, includeLineNumbers: true },
    disabled: false,
  },
  { id: 'plan-mode', name: 'cordis:@deepseek-ai/dsh-plan-mode', config: {}, disabled: false },
]

/** Build one measured arm for the selection specs. */
function arm(value: JsonValue, score: number, contextBytesPerRequest: number, totalTokens: number): TuneArm {
  return {
    value,
    isCurrent: false,
    trialId: brandString<TrialId>(`trial-${JSON.stringify(value)}`),
    revisionId: brandString<RevisionId>(`revision-${JSON.stringify(value)}`),
    overlayYaml: '',
    score,
    totalTokens,
    contextBytesPerRequest,
    contextRequests: 10,
    admissible: false,
  }
}

describe('the arm overlay', () => {
  it('changes exactly one field and preserves the rest of the resolved row config', () => {
    // A `config` row operation replaces the row config wholesale, so an arm that
    // dropped a sibling key would measure a different composition.
    const row = BASE[0]
    if (row === undefined) throw new Error('fixture row is missing')
    const overlay = armOverlay(row.id, 'readMaxBytes', 24_576, row.config)
    expect(overlay.ops).toHaveLength(1)
    const [op] = overlay.ops
    if (op === undefined || op.kind !== 'config') throw new Error('an arm is one config operation')
    expect(op.config).toEqual({ readMaxBytes: 24_576, readMaxLines: 2_000, includeLineNumbers: true })
    const changed = Object.keys(op.config).filter(key => !sameJsonValue(op.config[key] as JsonValue, row.config[key] as JsonValue))
    expect(changed).toEqual(['readMaxBytes'])
  })

  it('emits an overlay that carries every sibling field into the patch YAML', () => {
    const row = BASE[0]
    if (row === undefined) throw new Error('fixture row is missing')
    const revision = materializeRevision({
      overlay: armOverlay(row.id, 'readMaxBytes', 24_576, row.config),
      base: BASE,
      frozenRowIds: [],
    })
    expect(revision.yaml).toContain('readMaxBytes: 24576')
    expect(revision.yaml).toContain('readMaxLines: 2000')
    expect(revision.yaml).toContain('includeLineNumbers: true')
    expect(revision.yaml).not.toContain('51200')
  })

  it('replaces a nested field without dropping its siblings', () => {
    const config = { spill: { maxInlineTokens: 12_500, notice: 'inline' }, other: 1 }
    expect(withConfigValue(config, 'spill.maxInlineTokens', 2_000))
      .toEqual({ spill: { maxInlineTokens: 2_000, notice: 'inline' }, other: 1 })
  })

  it('rejects an empty segment instead of guessing a path', () => {
    for (const path of ['spill..maxInlineTokens', '']) {
      let failure: unknown
      try {
        configPathSegments(path)
      } catch (error: unknown) {
        failure = error
      }
      if (!(failure instanceof HarnessError)) throw new Error(`expected a HarnessError for ${JSON.stringify(path)}`)
      expect(failure.code).toBe('SETTINGS_TUNER_INVALID_ARGUMENT')
    }
  })

  it('reads a resolved value and reports an absent one as undefined', () => {
    const row = BASE[0]
    if (row === undefined) throw new Error('fixture row is missing')
    expect(configValueAt(row.config, 'readMaxBytes')).toBe(51_200)
    expect(configValueAt(row.config, 'spill.maxInlineTokens')).toBeUndefined()
  })

  it('compares values by content, not by key order', () => {
    expect(sameJsonValue({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 })).toBe(true)
    expect(sameJsonValue({ a: 1 }, { a: 2 })).toBe(false)
  })
})

describe('a dotted config path', () => {
  it('reports an absent value when the path descends through a scalar, an array, or null', () => {
    expect(configValueAt({ scalar: 1 }, 'scalar.nested')).toBeUndefined()
    expect(configValueAt({ list: [1, 2] }, 'list.length')).toBeUndefined()
    expect(configValueAt({ empty: null }, 'empty.nested')).toBeUndefined()
  })

  it('replaces a non-object intermediate value with the object the path needs', () => {
    expect(withConfigValue({ spill: 'inline' }, 'spill.maxInlineTokens', 2_000))
      .toEqual({ spill: { maxInlineTokens: 2_000 } })
    expect(withConfigValue({ spill: null }, 'spill.maxInlineTokens', 2_000))
      .toEqual({ spill: { maxInlineTokens: 2_000 } })
    expect(withConfigValue({ spill: [1] }, 'spill.maxInlineTokens', 2_000))
      .toEqual({ spill: { maxInlineTokens: 2_000 } })
  })
})

describe('the Pareto rule', () => {
  it('selects the middle ladder value when it wins on context at an equal score', () => {
    const arms = markAdmissible([
      { ...arm(51_200, 1, 40_000, 1_000), isCurrent: true },
      arm(4_096, 1, 30_000, 1_000),
      arm(24_576, 1, 12_000, 1_000),
    ])
    expect(arms.every(entry => entry.admissible)).toBe(true)
    expect(selectWinner(arms)?.value).toBe(24_576)
  })

  it('rejects a value that lowers context by lowering the score', () => {
    const arms = markAdmissible([
      { ...arm(51_200, 1, 40_000, 1_000), isCurrent: true },
      arm(4_096, 0.5, 10_000, 1_000),
    ])
    expect(arms[1]?.admissible).toBe(false)
    expect(selectWinner(arms)?.value).toBe(51_200)
  })

  it('rejects a value that raises context at an equal score', () => {
    const arms = markAdmissible([
      { ...arm(51_200, 1, 40_000, 1_000), isCurrent: true },
      arm(4_096, 1, 41_000, 1_000),
    ])
    expect(arms[1]?.admissible).toBe(false)
  })

  it('prefers the lower token usage when context ties, then the earlier ladder position', () => {
    const cheaper = markAdmissible([
      { ...arm(51_200, 1, 40_000, 1_000), isCurrent: true },
      arm(4_096, 1, 30_000, 2_000),
      arm(24_576, 1, 30_000, 900),
    ])
    expect(selectWinner(cheaper)?.value).toBe(24_576)

    const tied = markAdmissible([
      { ...arm(51_200, 1, 40_000, 1_000), isCurrent: true },
      arm(4_096, 1, 30_000, 1_000),
      arm(24_576, 1, 30_000, 1_000),
    ])
    expect(selectWinner(tied)?.value).toBe(4_096)
  })

  it('keeps the current value when an arm measures exactly like it', () => {
    const arms = markAdmissible([
      { ...arm(51_200, 1, 40_000, 1_000), isCurrent: true },
      arm(4_096, 1, 40_000, 1_000),
    ])
    expect(selectWinner(arms)?.isCurrent).toBe(true)
  })
})
