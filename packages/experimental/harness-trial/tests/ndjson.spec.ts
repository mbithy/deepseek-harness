/** Usage extraction from the headless NDJSON stream. */

import { describe, expect, it } from 'vitest'
import { parseSessionId, parseUsage } from '../src/ndjson.ts'

/** One NDJSON line for a `step_end` record carrying usage. */
function stepEnd(usage: Record<string, number>, phase = 'step_end'): string {
  return JSON.stringify({ type: 'status', phase, turn: 1, step: 1, usage })
}

describe('parseUsage', () => {
  it('sums every step_end usage sample', () => {
    const text = [
      JSON.stringify({ type: 'session', sessionId: 'child' }),
      stepEnd({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
      JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 2 }),
      stepEnd({ inputTokens: 7, outputTokens: 3, totalTokens: 10 }),
      JSON.stringify({ type: 'final', text: 'done' }),
    ].join('\n')
    expect(parseUsage(text)).toEqual({ inputTokens: 17, outputTokens: 8, totalTokens: 25 })
  })

  it('ignores a non-step_end status record', () => {
    expect(parseUsage(stepEnd({ inputTokens: 10, outputTokens: 5 }, 'step_start'))).toBeUndefined()
  })

  it('tolerates a malformed trailing line from a killed child', () => {
    const text = `${stepEnd({ inputTokens: 1, outputTokens: 2, totalTokens: 3 })}\n{"type":"status","pha`
    expect(parseUsage(text)).toEqual({ inputTokens: 1, outputTokens: 2, totalTokens: 3 })
  })

  it('reports absence instead of a zero total', () => {
    expect(parseUsage(JSON.stringify({ type: 'final', text: 'no usage' }))).toBeUndefined()
    expect(parseUsage(stepEnd({ outputTokens: 4 }))).toBeUndefined()
  })

  it('derives a total from input and output when the record omits it', () => {
    expect(parseUsage(stepEnd({ inputTokens: 2, outputTokens: 3 })))
      .toEqual({ inputTokens: 2, outputTokens: 3, totalTokens: 5 })
  })
})

describe('parseSessionId', () => {
  it('reads the opening session record', () => {
    expect(parseSessionId(`${JSON.stringify({ type: 'session', sessionId: 'abc' })}\n`)).toBe('abc')
  })

  it('reports absence when no session record was written', () => {
    expect(parseSessionId(JSON.stringify({ type: 'text', text: 'hi' }))).toBeUndefined()
  })
})
