/**
 * The pattern-text bound the child applies before a key enters the digest or the
 * notice.
 */

import { describe, expect, it } from 'vitest'
import { boundPatternKey, PATTERN_KEY_CHARS } from '../src/protocol.ts'

describe('the pattern-text bound', () => {
  it('leaves a key at the bound untouched', () => {
    const key = 'x'.repeat(PATTERN_KEY_CHARS)
    expect(boundPatternKey(key)).toBe(key)
  })

  it('ellipsizes a key past the bound to exactly the bound', () => {
    const bounded = boundPatternKey('x'.repeat(PATTERN_KEY_CHARS + 50))
    expect(bounded.length).toBe(PATTERN_KEY_CHARS)
    expect(bounded.endsWith('…')).toBe(true)
  })
})
