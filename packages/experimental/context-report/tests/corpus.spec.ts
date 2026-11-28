/**
 * Corpus reads over a copied `.zstd` session fixture, refused stored Sessions,
 * and the rendered report. The suite never reads the developer's DSH home.
 */

import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SessionPersistence, SessionPersistenceRevision } from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import ContextReportService from '../src/index.ts'
import { fixtureEvents, fixtureHeader, storeSession } from './session-fixture.ts'

/** One stub snapshot with a fixed revision. */
function snapshot(id: string): SessionPersistenceSnapshot {
  return { header: fixtureHeader(id), revision: SessionPersistenceRevision(`rev:${id}`) }
}

/** A persistence backend that lists snapshots and refuses every body read. */
class RefusingPersistence extends SessionPersistence {
  constructor(
    ctx: Context,
    private readonly listed: readonly SessionPersistenceSnapshot[],
    private readonly failureFor: (id: string) => unknown,
  ) {
    super(ctx)
  }

  create(): never {
    throw new Error('unused')
  }

  open(id: SessionId): Promise<never> {
    // A backend may reject with a non-Error value; the corpus must still describe the refusal.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    return Promise.reject(this.failureFor(id))
  }

  flush(): Promise<void> {
    return Promise.resolve()
  }

  stat(): Promise<undefined> {
    return Promise.resolve(undefined)
  }

  list(): Promise<readonly SessionPersistenceSnapshot[]> {
    return Promise.resolve(this.listed)
  }
}

const roots: string[] = []
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** Create one zstd-backed Session and copy its whole root, or report no artifact. */
async function copyZstdFixture(): Promise<string | undefined> {
  const staging = await mkdtemp(join(tmpdir(), 'dsh-context-report-stage-'))
  roots.push(staging)
  const stagingCtx = new Context()
  let location: string | undefined
  try {
    await stagingCtx.plugin(JsonlPersistence, { root: staging, compression: 'zstd' })
    await storeSession(stagingCtx.sessionPersistence, fixtureHeader('corpus-fixture'), fixtureEvents())
    const [listed] = await stagingCtx.sessionPersistence.list()
    location = listed?.location?.path
  } finally {
    await stagingCtx.fiber.dispose()
  }
  if (location === undefined || !location.endsWith('.zstd')) return undefined
  const destination = await mkdtemp(join(tmpdir(), 'dsh-context-report-copy-'))
  roots.push(destination)
  await cp(staging, join(destination, 'sessions'), { recursive: true })
  return join(destination, 'sessions')
}

/** Mount the real backend and the service on one root. */
async function mount(root: string): Promise<Context> {
  const ctx = new Context()
  context = ctx
  await ctx.plugin(JsonlPersistence, { root, compression: 'zstd' })
  await ctx.plugin(ContextReportService)
  return ctx
}

describe('contextReport.corpus', () => {
  it('analyzes a copied .zstd session fixture and renders every labeled number', async (testContext) => {
    const root = await copyZstdFixture()
    if (root === undefined) {
      testContext.skip('no .zstd session fixture is available: the zstd backend produced no .zstd artifact')
      return
    }
    const ctx = await mount(root)
    const report = await ctx.contextReport.corpus({ limit: 1, includeSubagents: false })
    expect(report.scope).toMatchObject({ includeSubagents: false, limit: 1, matchedSessions: 1, analyzedSessions: 1 })
    expect(report.refused).toEqual([])
    expect(report.sessions.map(profile => String(profile.sessionId))).toEqual(['corpus-fixture'])
    expect(report.aggregate.sessions).toBe(1)
    expect(report.aggregate.requests).toBe(1)
    expect(report.aggregate.contextBytes).toBeGreaterThan(0)
    expect(report.aggregate.toolSurface.advertisedCount).toBe(3)
    expect(report.byDelegationDepth.map(entry => entry.depth)).toEqual([0])

    const rendered = ctx.contextReport.render(report)
    expect(rendered).toContain('# Context focus profile')
    expect(rendered).toContain('(exact)')
    expect(rendered).toContain('(approximate)')
    expect(rendered).toContain('corpus-fixture')
    expect(ctx.contextReport.render(report)).toBe(rendered)
  })

  it('rejects a non-positive or fractional limit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-context-report-empty-'))
    roots.push(root)
    const ctx = await mount(root)
    await expect(ctx.contextReport.corpus({ limit: 0 })).rejects.toThrow('positive safe integer')
    await expect(ctx.contextReport.corpus({ limit: 1.5 })).rejects.toThrow('positive safe integer')
  })

  it('records refused stored sessions and still renders the empty corpus', async () => {
    const ctx = new Context()
    context = ctx
    new RefusingPersistence(
      ctx,
      [snapshot('refused-error'), snapshot('refused-string')],
      id => (id === 'refused-error' ? new Error('unreadable stored log') : 'plain refusal'),
    )
    await ctx.plugin(ContextReportService)
    const report = await ctx.contextReport.corpus({})
    expect(report.scope).toMatchObject({ includeSubagents: false, limit: null, matchedSessions: 2, analyzedSessions: 0 })
    expect(report.refused).toEqual([
      { sessionId: 'refused-error', reason: 'unreadable stored log' },
      { sessionId: 'refused-string', reason: 'plain refusal' },
    ])
    expect(report.aggregate.sessions).toBe(0)
    expect(report.aggregate.share.systemPrompt.byteShare).toBe(0)
    expect(report.byDelegationDepth).toEqual([])
    const rendered = ctx.contextReport.render(report)
    expect(rendered).toContain('Refused sessions')
    expect(rendered).toContain('plain refusal')
  })
})
