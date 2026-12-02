/**
 * Behavior suite for the notice prose: the character bound every notice obeys and
 * the compact rendering of a measured number.
 */

import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { RevisionId, TrialId } from '@deepseek-ai/dsh-harness-trial'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { formatDelta, formatMeasure, NOTICE_TEXT_MAX_CHARS, renderTuneNotice } from '../src/index.ts'
import type { TuneArm, TuneComparison } from '../src/index.ts'

/** Build one measured arm for the notice fixtures. */
function arm(value: JsonValue, score: number, contextBytesPerRequest: number): TuneArm {
  return {
    value,
    isCurrent: false,
    trialId: brandString<TrialId>('trial'),
    revisionId: brandString<RevisionId>('revision'),
    overlayYaml: '',
    score,
    totalTokens: 1_000,
    contextBytesPerRequest,
    contextRequests: 10,
    admissible: true,
  }
}

/**
 * Build one comparison over the fixture row.
 * @param rowId - row the notice names.
 * @returns the comparison the notice renders.
 */
function comparisonOf(rowId: string): TuneComparison {
  const baseline = arm(51_200, 1, 40_000)
  const winner = arm(24_576, 1, 12_000)
  return { rowId, configPath: 'readMaxBytes', baseline, winner, arms: [baseline, winner], spentTokens: 2_000, maxTokens: 10_000 }
}

describe('the notice character bound', () => {
  it('cuts a notice that would exceed the bound and marks the cut', () => {
    const text = renderTuneNotice(comparisonOf(`row-${'x'.repeat(1_400)}`))

    expect(NOTICE_TEXT_MAX_CHARS).toBe(1_200)
    expect(text.length).toBe(NOTICE_TEXT_MAX_CHARS)
    expect(text.startsWith('[SETTINGS TUNER]')).toBe(true)
    expect(text.endsWith('…')).toBe(true)
  })

  it('leaves a notice that fits the bound whole', () => {
    const text = renderTuneNotice(comparisonOf('tool-fs'))

    expect(text.length).toBeLessThan(NOTICE_TEXT_MAX_CHARS)
    expect(text.endsWith('tokens_spent: 2000 of 10000')).toBe(true)
  })
})

describe('measured numbers in prose', () => {
  it('renders a measurement to at most two decimals, without a trailing .0', () => {
    expect(formatMeasure(1234.5678)).toBe('1234.57')
    expect(formatMeasure(12.5)).toBe('12.5')
    expect(formatMeasure(1)).toBe('1')
  })

  it('renders a delta with an explicit sign and no signed zero', () => {
    expect(formatDelta(2)).toBe('+2')
    expect(formatDelta(0.5)).toBe('+0.5')
    expect(formatDelta(-2)).toBe('-2')
    expect(formatDelta(0)).toBe('0')
    // A delta that rounds away must not claim a change.
    expect(formatDelta(0.004)).toBe('0')
  })
})
