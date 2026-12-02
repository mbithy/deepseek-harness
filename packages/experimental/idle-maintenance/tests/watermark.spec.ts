/**
 * The free change check in isolation: what the persistence listing reports, how
 * a pass measures growth, and how the material floor applies when a backend
 * reports an exact event count instead of only a change token.
 */

import { describe, expect, it } from 'vitest'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { SessionId, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionPersistenceRevision, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import { materialOf, measureNewMaterial } from '../src/watermark.ts'

/** The stored-artifact marker a change-token-only backend reports. */
const STORED: SessionPersistenceSnapshot['location'] = { kind: 'jsonl', path: '/sessions/a/session.v4.jsonl.zstd' }

/** Build one listing entry. */
function snapshot(
  id: string,
  revision: string,
  eventCount?: number,
  header: Partial<SessionHeader> = {},
  location?: SessionPersistenceSnapshot['location'],
): SessionPersistenceSnapshot {
  return {
    header: { version: SESSION_FORMAT_VERSION, id: id as SessionId, createdAt: 1_000, isSeeded: false, ...header },
    revision: revision as SessionPersistenceRevision,
    ...eventCount === undefined ? {} : { eventCount },
    ...location === undefined ? {} : { location },
  }
}

describe('watermark material', () => {
  it('reads a change token for every stored Session and the event count when one exists', () => {
    const material = materialOf([
      snapshot('a', 'rev-1', 10),
      snapshot('b', 'rev-2', undefined, {}, { kind: 'jsonl', path: '/sessions/b/session.v4.jsonl.zstd' }),
      snapshot('pending', 'pending:1'),
      snapshot('child', 'rev-3', 5, { origin: 'subagent', delegationDepth: 1 }),
    ])
    expect([...material.entries()]).toEqual([
      ['a', { eventCount: 10, revision: 'rev-1' }],
      ['b', { eventCount: null, revision: 'rev-2' }],
    ])
  })

  it('counts a new Session and a grown Session exactly when the backend reports counts', () => {
    const previous = materialOf([snapshot('a', 'rev-1', 10)])
    const current = materialOf([snapshot('a', 'rev-2', 30), snapshot('b', 'rev-1', 5)])
    expect(measureNewMaterial(Object.fromEntries(previous), current)).toEqual({ events: 25, unmeasured: false })
  })

  it('reports no material for an unchanged listing and for a rewrite that did not grow', () => {
    const previous = materialOf([snapshot('a', 'rev-1', 10), snapshot('b', 'rev-1', undefined, {}, STORED)])
    const unchanged = materialOf([snapshot('a', 'rev-1', 10), snapshot('b', 'rev-1', undefined, {}, STORED)])
    expect(measureNewMaterial(Object.fromEntries(previous), unchanged)).toEqual({ events: 0, unmeasured: false })

    // A changed token with the same count is a rewrite, not new material.
    const rewritten = materialOf([snapshot('a', 'rev-2', 10), snapshot('b', 'rev-1', undefined, {}, STORED)])
    expect(measureNewMaterial(Object.fromEntries(previous), rewritten)).toEqual({ events: 0, unmeasured: false })
  })

  it('reports unmeasured material when the backend reports only a change token', () => {
    const previous = materialOf([snapshot('a', 'rev-1', undefined, {}, STORED)])
    const current = materialOf([snapshot('a', 'rev-2', undefined, {}, STORED)])
    expect(measureNewMaterial(Object.fromEntries(previous), current)).toEqual({ events: 0, unmeasured: true })

    const appeared = materialOf([snapshot('c', 'rev-1', undefined, {}, STORED)])
    expect(measureNewMaterial({}, appeared)).toEqual({ events: 0, unmeasured: true })
  })

  it('counts a shrink as no material', () => {
    const previous = materialOf([snapshot('a', 'rev-1', 30)])
    const current = materialOf([snapshot('a', 'rev-2', 10)])
    expect(measureNewMaterial(Object.fromEntries(previous), current)).toEqual({ events: 0, unmeasured: false })
  })
})
