/**
 * The bounded change notice: at most five listed rows, an explicit omitted
 * count, and the complete-text character bound.
 */

import { describe, expect, it } from 'vitest'
import { NOTICE_ROW_LIMIT, NOTICE_TEXT_MAX_CHARS, renderMaintenanceNotice } from '../src/notice.ts'
import { gatedRow } from './support.ts'

describe('the maintenance notice', () => {
  it('lists at most the row limit and reports how many changes it omitted', () => {
    const rows = Array.from({ length: NOTICE_ROW_LIMIT + 2 }, (_unused, index) => gatedRow({ id: `pattern-${String(index)}` }))
    const text = renderMaintenanceNotice({ newPatterns: rows, failureCrossings: [] })

    expect(text).toContain(`new_patterns: ${String(rows.length)}`)
    expect(text).toContain('- 2 further change(s) are stored in the idle_maintenance domain.')
    expect(text.split('\n').filter(line => line.startsWith('- new '))).toHaveLength(NOTICE_ROW_LIMIT)
  })

  it('leaves a notice that fits the bound whole and renders an absent failure fraction', () => {
    const text = renderMaintenanceNotice({ newPatterns: [gatedRow({ failureRate: null })], failureCrossings: [] })

    expect(text.length).toBeLessThan(NOTICE_TEXT_MAX_CHARS)
    expect(text).toContain('failure_rate=none')
    expect(text).not.toContain('further change(s)')
  })

  it('bounds the complete notice and marks the cut', () => {
    const rows = Array.from({ length: NOTICE_ROW_LIMIT }, (_unused, index) => gatedRow({ id: `pattern-${String(index)}`, key: 'x'.repeat(400) }))
    const text = renderMaintenanceNotice({ newPatterns: rows, failureCrossings: [] })

    expect(text.length).toBe(NOTICE_TEXT_MAX_CHARS)
    expect(text.startsWith('[IDLE MAINTENANCE]')).toBe(true)
    expect(text.endsWith('…')).toBe(true)
  })
})
