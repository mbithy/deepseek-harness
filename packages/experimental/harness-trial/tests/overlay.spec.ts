/** Candidate materialisation: the config merge, the frozen guard, and the emitted patch list. */

import { describe, expect, it } from 'vitest'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { FROZEN_ROW_IDS, materializeRevision, mergeConfig } from '../src/overlay.ts'
import type { CandidateOverlay, OverlayRowOp, ResolvedEntry } from '../src/types.ts'

const BASE: readonly ResolvedEntry[] = [
  {
    id: 'repeat-tool-reminder',
    name: '@deepseek-ai/dsh-repeat-tool-reminder',
    disabled: false,
    config: { thresholds: [3, 5, 8], argumentsPreviewChars: 500 },
  },
  { id: 'plan-mode', name: '@deepseek-ai/dsh-plan-mode', disabled: false, config: {} },
]

/** Run one operation that must be refused and return the coded failure. */
function refusal(run: () => void): HarnessError {
  try {
    run()
  } catch (error) {
    if (error instanceof HarnessError) return error
    throw error
  }
  throw new Error('expected the operation to be refused')
}

/** Materialise one overlay against the shared base composition. */
function materialize(ops: readonly OverlayRowOp[]): ReturnType<typeof materializeRevision> {
  const overlay: CandidateOverlay = { summary: 'probe', ops }
  return materializeRevision({ base: BASE, frozenRowIds: FROZEN_ROW_IDS, overlay })
}

describe('mergeConfig', () => {
  it('keeps base keys the delta does not mention', () => {
    // A patch replaces config wholesale, so a partial config would drop these.
    expect(mergeConfig({ a: 1, b: 2 }, { b: 3 })).toEqual({ a: 1, b: 3 })
  })

  it('deletes a key named with null', () => {
    expect(mergeConfig({ a: 1, b: 2 }, { b: null })).toEqual({ a: 1 })
  })

  it('replaces a nested object instead of deep-merging it', () => {
    expect(mergeConfig({ nested: { a: 1, b: 2 } }, { nested: { a: 9 } }))
      .toEqual({ nested: { a: 9 } })
  })

  it('refuses a base value that is still an unevaluated expression', () => {
    expect(refusal(() => mergeConfig({ mode: '!!js process.env.MODE' }, { mode: 'x' })).code)
      .toBe('HARNESS_CANDIDATE_UNRESOLVED')
  })
})

describe('materializeRevision', () => {
  it('merges a config op against the resolved base', () => {
    const revision = materialize([{ kind: 'config', rowId: 'repeat-tool-reminder', config: { thresholds: [2] } }])
    expect(revision.yaml).toContain('argumentsPreviewChars: 500')
    expect(revision.yaml).toContain('thresholds:')
  })

  it('emits a disable op as disabled: true with the row id, never a disable: key', () => {
    const revision = materialize([{ kind: 'disable', rowId: 'plan-mode' }])
    expect(revision.yaml).toBe('- id: plan-mode\n  disabled: true\n')
    expect(revision.yaml).not.toContain('disable:')
  })

  it('emits an enable op as disabled: false with the row id', () => {
    expect(materialize([{ kind: 'enable', rowId: 'plan-mode' }]).yaml)
      .toBe('- id: plan-mode\n  disabled: false\n')
  })

  it('emits an insert op as one inserted row', () => {
    const yaml = materialize([{ kind: 'insert', entry: { id: 'extra', name: '@deepseek-ai/dsh-extra', config: { a: 1 } } }]).yaml
    expect(yaml).toContain('insert:')
    expect(yaml).toContain('id: extra')
    expect(yaml).toContain('name: "@deepseek-ai/dsh-extra"')
    expect(yaml).toContain('a: 1')
  })

  it('refuses to touch a frozen row before emitting anything', () => {
    expect(refusal(() => materialize([{ kind: 'disable', rowId: 'sandbox' }])).code)
      .toBe('HARNESS_CANDIDATE_FROZEN')
    expect(refusal(() => materialize([{ kind: 'insert', entry: { id: 'approval', name: '@deepseek-ai/dsh-x' } }])).code)
      .toBe('HARNESS_CANDIDATE_FROZEN')
  })

  it('refuses an unknown row', () => {
    expect(refusal(() => materialize([{ kind: 'disable', rowId: 'not-a-row' }])).code)
      .toBe('HARNESS_CANDIDATE_UNKNOWN_ROW')
  })

  it('gives equal overlays equal ids and different content different ids', () => {
    const one = materialize([])
    const two = materialize([])
    const other = materialize([{ kind: 'disable', rowId: 'plan-mode' }])
    expect(one.revisionId).toBe(two.revisionId)
    expect(other.revisionId).not.toBe(one.revisionId)
  })

  it('refuses a base config value that is still an unevaluated expression', () => {
    const overlay: CandidateOverlay = {
      summary: 'probe',
      ops: [{ kind: 'config', rowId: 'expression-row', config: { mode: 'x' } }],
    }
    expect(refusal(() => materializeRevision({
      base: [{ id: 'expression-row', name: '@deepseek-ai/dsh-x', disabled: false, config: { mode: '!!js process.env.MODE' } }],
      frozenRowIds: FROZEN_ROW_IDS,
      overlay,
    })).code).toBe('HARNESS_CANDIDATE_UNRESOLVED')
  })

  it('keeps the candidate summary on the revision', () => {
    expect(materialize([]).summary).toBe('probe')
  })

  it('emits the complete config op YAML', () => {
    const revision = materialize([{ kind: 'config', rowId: 'repeat-tool-reminder', config: { thresholds: [2] } }])
    expect(revision.yaml).toBe(
      '- id: repeat-tool-reminder\n'
      + '  config:\n'
      + '    thresholds:\n'
      + '      - 2\n'
      + '    argumentsPreviewChars: 500\n',
    )
  })
})
