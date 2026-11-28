/** The model-facing tool: aggregate JSON output and argument refusals through the real executor. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import ContextReportService from '../src/index.ts'
import * as ContextReportTools from '../src/tools.ts'
import { fixtureEvents, fixtureHeader, storeSession } from './session-fixture.ts'

/** The model-facing aggregate shape this spec inspects. */
interface ReportValue {
  sessions: number
  includeSubagents: boolean
  limit: number | null
  refused: number
  requests: number
  meanRequestsPerSession: number
  contextBytes: number
  shares: { component: string; byteShare: number; tokenShare: number }[]
  toolSurface: { advertisedCount: number; deferredCount: number; neverCalledCount: number }
  resultBytes: { count: number; totalBytes: number }
  waste: { repeatedCalls: number }
  tokens: { cacheReadShare: number }
  compaction: { count: number }
}

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Boot the service and tool through real registries and persist one Session. */
async function boot(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-context-report-tool-'))
  const ctx = new Context()
  context = ctx
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions') })
  await ctx.plugin(ContextReportService)
  await ctx.plugin(ContextReportTools)
  await storeSession(ctx.sessionPersistence, fixtureHeader('tool-fixture'), fixtureEvents())
  return ctx
}

/** Execute one `context_report` call through the tool runtime. */
async function call(ctx: Context, args: unknown) {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('report-call'), name: 'context_report', arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('context_report produced no outcome')
  return outcome.result
}

describe('context_report tool', () => {
  it('returns the corpus aggregate as JSON with the five component shares', async () => {
    const ctx = await boot()
    const result = await call(ctx, {})
    expect(result.isError).toBe(false)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('')
    expect(text.startsWith('{')).toBe(true)
    const value = JSON.parse(text) as ReportValue
    expect(value.sessions).toBe(1)
    expect(value.includeSubagents).toBe(false)
    expect(value.limit).toBeNull()
    expect(value.requests).toBe(1)
    expect(value.meanRequestsPerSession).toBe(1)
    expect(value.contextBytes).toBeGreaterThan(0)
    expect(value.shares.map(share => share.component)).toEqual([
      'systemPrompt', 'runtimeContext', 'toolResults', 'skillCatalog', 'conversation',
    ])
    expect(value.shares.reduce((sum, share) => sum + share.byteShare, 0)).toBeCloseTo(1, 12)
    expect(value.toolSurface).toMatchObject({ advertisedCount: 3, deferredCount: 0, neverCalledCount: 2 })
    expect(value.resultBytes.count).toBe(1)
    expect(value.tokens.cacheReadShare).toBeCloseTo(4 / 11, 12)
    expect(value.compaction.count).toBe(0)
  })

  it('passes the requested bound and subagent selector to the corpus', async () => {
    const ctx = await boot()
    const result = await call(ctx, { limit: 10, includeSubagents: true })
    expect(result.isError).toBe(false)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('')
    const value = JSON.parse(text) as ReportValue
    expect(value.includeSubagents).toBe(true)
    expect(value.limit).toBe(10)
  })

  it('refuses a zero limit', async () => {
    const ctx = await boot()
    const result = await call(ctx, { limit: 0 })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toContain('limit')
  })

  it('refuses a limit above the documented bound', async () => {
    const ctx = await boot()
    const result = await call(ctx, { limit: 201 })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toContain('at most 200')
  })
})
