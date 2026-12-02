/** The model-facing `repetition_report` tool through the real tool executor. */

import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import {
  bootToolStack,
  createStackRoot,
  disposeStack,
  editCall,
  fixtureHeader,
  readCall,
  sessionEvents,
  SHELL_SEQUENCE,
  shellCall,
  storeSession,
} from './support.ts'
import type { BootedStack } from './support.ts'

/** The model-facing report this spec inspects. */
interface ReportValue {
  full: boolean
  source: 'user-request' | 'tool-sequence'
  run: {
    source: 'user-request' | 'tool-sequence'
    sessionsScanned: number
    eventsScanned: number
    newPatterns: number
    updatedPatterns: number
    prunedPatterns: number
    startedAt: number
    finishedAt: number
  }
  totalMatched: number
  returned: number
  truncated: boolean
  patterns: {
    id: string
    source: 'user-request' | 'tool-sequence'
    class: 'script' | 'tool' | 'skill' | 'note'
    rule: string
    ambiguity: 'rules' | null
    request: string | null
    steps: { name: string; normalised: string }[]
    alternatives: { steps: { name: string; normalised: string }[]; occurrences: number }[]
    occurrences: number
    score: number
    sessions: number
    turns: number | null
    firstSeen: string
    lastSeen: string
    failureRate: number | null
  }[]
}

let stacks: BootedStack[] = []
let roots: string[] = []
let root = ''
let workspace = ''

beforeEach(async () => {
  const created = await createStackRoot()
  roots.push(created.root)
  root = created.root
  workspace = created.workspace
})

afterEach(async () => {
  for (const stack of stacks) await disposeStack(stack)
  stacks = []
  for (const path of roots) await rm(path, { recursive: true, force: true })
  roots = []
})

/** Boot the service and the tool through real registries on the current root. */
async function boot(): Promise<Context> {
  const stack = await bootToolStack(root, workspace)
  stacks.push(stack)
  return stack.ctx
}

/** Seed two Sessions whose turns repeat a shell sequence and a judgement sequence. */
async function seed(ctx: Context): Promise<void> {
  const judgement = [
    readCall(workspace, 'src/app.ts'),
    editCall(workspace, 'src/app.ts'),
    shellCall('npm test'),
  ]
  // Separate turns keep each sequence out of the other's prefix chain.
  const turns = [{ calls: [...SHELL_SEQUENCE] }, { calls: judgement }]
  await storeSession(ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), sessionEvents(turns, { startTime: 1_000 }))
  await storeSession(ctx.sessionPersistence, fixtureHeader('session-b', workspace, 2_000), sessionEvents(turns, { startTime: 5_000 }))
}

/** Boot the request-source service and tool through real registries on the current root. */
async function bootRequests(): Promise<Context> {
  const stack = await bootToolStack(root, workspace, { source: 'user-request' })
  stacks.push(stack)
  return stack.ctx
}

/** Execute one `repetition_report` call through the mounted tool runtime. */
async function call(ctx: Context, args: unknown) {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('report-call'), name: 'repetition_report', arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('repetition_report produced no outcome')
  return outcome.result
}

/** Parse the tool result's JSON text. */
function reportOf(result: { content: readonly ContentBlock[] }): ReportValue {
  const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('')
  return JSON.parse(text) as ReportValue
}

describe('repetition_report tool', () => {
  it('returns the run record and the top patterns with class, steps, counts, dates, and failure rate', { timeout: 60_000 }, async () => {
    const ctx = await boot()
    await seed(ctx)

    const result = await call(ctx, { limit: 25 })
    expect(result.isError).toBe(false)
    const value = reportOf(result)
    expect(value.full).toBe(false)
    expect(value.source).toBe('tool-sequence')
    expect(value.run.source).toBe('tool-sequence')
    expect(value.run.sessionsScanned).toBe(2)
    expect(value.run.eventsScanned).toBeGreaterThan(0)
    expect(value.run.newPatterns).toBeGreaterThan(0)
    expect(value.run.prunedPatterns).toBe(0)
    expect(value.run.finishedAt).toBeGreaterThanOrEqual(value.run.startedAt)
    expect(value.patterns.length).toBe(value.totalMatched)
    expect(value.truncated).toBe(false)
    const scores = value.patterns.map(row => row.score)
    expect(scores).toEqual([...scores].sort((left, right) => right - left))

    const script = value.patterns.find(row => row.steps.map(step => step.name).join(',') === 'pwsh,pwsh,pwsh')
    expect(script?.class).toBe('script')
    expect(script?.rule).toBe('all-shell')
    expect(script?.ambiguity).toBeNull()
    expect(script?.request).toBeNull()
    expect(script?.alternatives).toEqual([])
    expect(script?.occurrences).toBe(2)
    expect(script?.score).toBeGreaterThan(0)
    expect(script?.sessions).toBe(2)
    expect(script?.turns).toBe(2)
    expect(script?.firstSeen).toBe(new Date(script?.firstSeen ?? '').toISOString())
    expect(script?.lastSeen).toBe(new Date(script?.lastSeen ?? '').toISOString())
    expect(script?.failureRate).toBe(0)

    const skill = value.patterns.find(row => row.steps.map(step => step.name).join(',') === 'read,edit,pwsh')
    expect(skill?.class).toBe('skill')
    expect(skill?.ambiguity).toBe('rules')
  })

  it('bounds the rows and reports truncation', { timeout: 60_000 }, async () => {
    const ctx = await boot()
    await seed(ctx)
    const value = reportOf(await call(ctx, { limit: 3 }))
    expect(value.returned).toBe(3)
    expect(value.totalMatched).toBeGreaterThan(3)
    expect(value.truncated).toBe(true)
    expect(value.patterns).toHaveLength(3)
    for (const row of value.patterns) {
      for (const step of row.steps) expect(step.normalised.length).toBeLessThanOrEqual(120)
    }
  })

  it('filters by class and by the occurrence floors', { timeout: 60_000 }, async () => {
    const ctx = await boot()
    await seed(ctx)

    const notes = reportOf(await call(ctx, { klass: 'note', minOccurrences: 2, minSessions: 2, limit: 25 }))
    expect(notes.patterns.length).toBeGreaterThan(0)
    for (const row of notes.patterns) {
      expect(row.class).toBe('note')
      expect(row.steps).toHaveLength(1)
      expect(row.occurrences).toBeGreaterThanOrEqual(2)
      expect(row.sessions).toBeGreaterThanOrEqual(2)
    }

    const scripts = reportOf(await call(ctx, { klass: 'script', limit: 25 }))
    expect(scripts.patterns.length).toBeGreaterThan(0)
    for (const row of scripts.patterns) expect(row.class).toBe('script')
  })

  it('reports a full re-derivation and keeps the counts identical', { timeout: 60_000 }, async () => {
    const ctx = await boot()
    await seed(ctx)
    const incremental = reportOf(await call(ctx, { limit: 25 }))
    const full = reportOf(await call(ctx, { full: true, limit: 25 }))
    expect(full.full).toBe(true)
    expect(full.run.newPatterns).toBe(incremental.totalMatched)
    expect(full.run.updatedPatterns).toBe(0)
    expect(full.totalMatched).toBe(incremental.totalMatched)
    expect(full.patterns.map(row => [row.id, row.occurrences])).toEqual(incremental.patterns.map(row => [row.id, row.occurrences]))
  })

  it('bounds a long step argument and reports the default row count', { timeout: 60_000 }, async () => {
    const ctx = await boot()
    const write = {
      name: 'write',
      arguments: JSON.stringify({ file_path: join(workspace, 'src/big.ts'), content: 'x'.repeat(300) }),
    }
    // Two Sessions of two turns each: the one-call window repeats four times.
    await storeSession(ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), sessionEvents([{ calls: [write] }, { calls: [write] }]))
    await storeSession(ctx.sessionPersistence, fixtureHeader('session-b', workspace, 2_000), sessionEvents([{ calls: [write] }, { calls: [write] }], { startTime: 5_000 }))

    const value = reportOf(await call(ctx, {}))

    const row = value.patterns.find(pattern => pattern.steps[0]?.name === 'write')
    expect(row).toBeDefined()
    expect(row?.steps[0]?.normalised).toHaveLength(120)
    expect(row?.steps[0]?.normalised.endsWith('…')).toBe(true)
  })

  it('refuses a limit outside the documented bound', { timeout: 60_000 }, async () => {
    const ctx = await boot()
    await seed(ctx)
    const above = await call(ctx, { limit: 26 })
    expect(above.isError).toBe(true)
    expect(above.error?.message).toContain('at most 25')
    const zero = await call(ctx, { limit: 0 })
    expect(zero.isError).toBe(true)
    expect(zero.error?.message).toContain('limit')
  })

  it('reports request clusters with their request shape and handling', { timeout: 60_000 }, async () => {
    const ctx = await bootRequests()
    await storeSession(ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'run the tests', calls: [shellCall('npm test')] },
      { prompt: 'run the tests', calls: [shellCall('npm test')] },
      { prompt: 'search the docs', calls: [{ name: 'web_search', arguments: '{"query":"harness"}' }] },
      { prompt: 'search the docs', calls: [{ name: 'web_search', arguments: '{"query":"harness"}' }] },
      { prompt: 'fix the bug', calls: [readCall(workspace, 'src/app.ts')] },
      { prompt: 'fix the bug', calls: [shellCall('npm test')] },
    ]))

    const value = reportOf(await call(ctx, { limit: 25 }))
    expect(value.source).toBe('user-request')
    expect(value.patterns.length).toBe(value.totalMatched)
    for (const row of value.patterns) {
      expect(row.source).toBe('user-request')
      expect(row.ambiguity).toBeNull()
      expect(row.turns).toBeNull()
    }

    const tests = value.patterns.find(row => row.request === 'run the tests')
    expect(tests?.class).toBe('script')
    expect(tests?.rule).toBe('fixed-command')
    expect(tests?.steps.map(step => step.name)).toEqual(['pwsh'])
    expect(tests?.alternatives).toEqual([])

    const search = value.patterns.find(row => row.request === 'search the docs')
    expect(search?.class).toBe('tool')
    expect(search?.rule).toBe('fixed-tool')

    const fix = value.patterns.find(row => row.request === 'fix the bug')
    expect(fix?.class).toBe('note')
    expect(fix?.rule).toBe('variable-handling')
    expect(fix?.steps).toHaveLength(1)
    expect(fix?.alternatives).toHaveLength(1)
    expect(fix?.alternatives[0]?.occurrences).toBe(1)

    const tools = reportOf(await call(ctx, { klass: 'tool', limit: 25 }))
    expect(tools.patterns.length).toBeGreaterThan(0)
    for (const row of tools.patterns) expect(row.class).toBe('tool')
  })
})
