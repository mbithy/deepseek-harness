/**
 * Real Loader composition: a test-only `cordis.yml` mounts session projections,
 * persistence, the tool registry, the report service, and the report tool; the
 * model-facing result and the read-only guarantee are asserted through the
 * shipped paths.
 */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import {
  createAssistantMessage,
  createSystemMessage,
  createUserMessage,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import ContextReportService from '../src/index.ts'
import * as ContextReportTools from '../src/tools.ts'
import { fixtureEvents, fixtureHeader, storeSession } from './session-fixture.ts'

/** The model-facing aggregate fields this spec inspects. */
interface ReportValue {
  sessions: number
  includeSubagents: boolean
  limit: number | null
  refused: number
  requests: number
  meanRequestsPerSession: number
}

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** A child Session log with a four-event inherited prefix. */
function childSession(): { events: SessionEvent[]; inheritedEventCount: number } {
  const events: SessionEvent[] = []
  const seq = (): SessionSeq => SessionSeq(events.length)
  events.push({ type: 'turn/start', seq: seq(), time: events.length, data: { turn: 1 } })
  events.push({ type: 'step/start', seq: seq(), time: events.length, data: { turn: 1, step: 1 } })
  events.push({
    type: 'system/message',
    seq: seq(),
    time: events.length,
    data: { turn: 1, step: 1, message: createSystemMessage('inherited prompt') },
    surfaceOp: 'append',
  })
  events.push({
    type: 'user/message',
    seq: seq(),
    time: events.length,
    data: createUserMessage({ content: [{ type: 'text', text: 'inherited question' }], source: { kind: 'user' } }),
    surfaceOp: 'append',
  })
  // The seeded log marks its exact inherited cut before any child-owned event.
  events.push({ type: 'session/end-seed', seq: seq(), time: events.length, data: { inherited: true } })
  events.push({
    type: 'assistant/message',
    seq: seq(),
    time: events.length,
    data: {
      turn: 1,
      step: 1,
      message: createAssistantMessage({ content: [{ type: 'text', text: 'child answer' }], source: { provider: 'fixture', model: 'fixture' } }),
      stream: [],
      usage: { inputTokens: 2, outputTokens: 1 },
    },
    surfaceOp: 'append',
  })
  events.push({ type: 'step/end', seq: seq(), time: events.length, data: { turn: 1, step: 1 } })
  events.push({ type: 'turn/end', seq: seq(), time: events.length, data: { turn: 1, reason: { kind: 'completed' } } })
  return { events, inheritedEventCount: 4 }
}

/** Boot the test-only configuration through the real Loader. */
async function load(): Promise<Context> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-context-report-loader-')))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: 'cordis:@deepseek-ai/dsh-session-projection'",
    "- name: 'cordis:@deepseek-ai/dsh-system-prompt'",
    "- name: 'cordis:@deepseek-ai/dsh-tools'",
    "- name: 'cordis:@deepseek-ai/dsh-tool-executor-native'",
    "- name: 'cordis:@deepseek-ai/dsh-session-persistence-jsonl'",
    '  config:',
    `    root: ${JSON.stringify(join(root, 'sessions'))}`,
    "- name: 'cordis:@deepseek-ai/dsh-context-report'",
    "- name: 'cordis:@deepseek-ai/dsh-context-report/tools'",
    '',
  ].join('\n'))
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-executor-native', NativeToolExecutor],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlPersistence],
    ['@deepseek-ai/dsh-context-report', ContextReportService],
    ['@deepseek-ai/dsh-context-report/tools', ContextReportTools],
  ])
  const ctx = context = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) ctx.loader.builtins[specifier] = plugin
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return ctx
}

/** Persist the top-level pair and one subagent child. */
async function seed(ctx: Context): Promise<void> {
  await storeSession(ctx.sessionPersistence, fixtureHeader('loader-top-a', 1_000), fixtureEvents())
  await storeSession(ctx.sessionPersistence, fixtureHeader('loader-top-b', 2_000), fixtureEvents())
  const child = childSession()
  await storeSession(
    ctx.sessionPersistence,
    {
      version: SESSION_FORMAT_VERSION,
      id: SessionId('loader-child'),
      createdAt: 1_000,
      isSeeded: true,
      parentSession: SessionId('loader-top-a'),
      origin: 'subagent',
      delegationDepth: 1,
    },
    child.events,
    child.inheritedEventCount,
  )
}

/** The model-facing tool result this spec inspects. */
interface ToolResult {
  readonly isError?: boolean
  readonly content: readonly { type: string; text?: string }[]
  readonly error?: { message: string }
}

/** Execute one `context_report` call through the mounted tool runtime. */
async function call(ctx: Context, args: unknown): Promise<ToolResult> {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('loader-report'), name: 'context_report', arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('context_report produced no outcome')
  return outcome.result
}

describe('context-report through a real cordis.yml Loader composition', () => {
  it('analyzes the corpus, groups subagents by depth, and leaves persisted Sessions unchanged', async () => {
    const ctx = await load()
    expect(ctx.get('contextReport')).toBeDefined()
    await seed(ctx)
    const listedBefore = (await ctx.sessionPersistence.list()).map(entry => String(entry.header.id)).sort()
    expect(listedBefore).toEqual(['loader-child', 'loader-top-a', 'loader-top-b'])

    const all = await ctx.contextReport.corpus({ includeSubagents: true })
    expect(all.scope).toMatchObject({ includeSubagents: true, limit: null, matchedSessions: 3, analyzedSessions: 3 })
    expect(all.aggregate.requests).toBe(3)
    expect(all.byDelegationDepth.map(entry => [entry.depth, entry.aggregate.sessions])).toEqual([[0, 2], [1, 1]])
    expect(all.byDelegationDepth[1]?.aggregate.contextBytes).toBe(0)
    expect(all.byDelegationDepth[1]?.aggregate.tokens.inputTokens).toBe(2)

    const topOnly = await ctx.contextReport.corpus({ includeSubagents: false })
    expect(topOnly.scope).toMatchObject({ includeSubagents: false, matchedSessions: 2, analyzedSessions: 2 })
    expect(topOnly.sessions.map(profile => String(profile.sessionId))).toEqual(['loader-top-a', 'loader-top-b'])

    const rendered = ctx.contextReport.render(all)
    expect(rendered).toContain('Subagent Sessions included')
    expect(rendered).toContain('loader-child')
    expect(ctx.contextReport.render(all)).toBe(rendered)

    const result = await call(ctx, { limit: 5, includeSubagents: true })
    expect(result.isError).toBe(false)
    const text = result.content.map(block => block.text ?? '').join('')
    const value = JSON.parse(text) as ReportValue
    expect(value).toMatchObject({ sessions: 3, includeSubagents: true, limit: 5, refused: 0, requests: 3 })
    expect(value.meanRequestsPerSession).toBe(1)

    const listedAfter = (await ctx.sessionPersistence.list()).map(entry => String(entry.header.id)).sort()
    expect(listedAfter).toEqual(listedBefore)
    const reopened = await ctx.sessionPersistence.open(SessionId('loader-top-a'), 'read')
    try {
      const { events } = await reopened.read()
      expect(events.map(event => event.type)).toEqual(fixtureEvents().map(event => event.type))
    } finally {
      await reopened.close()
    }
  }, 60_000)

  it('removes the tool registration when its plugin fiber disposes', async () => {
    const ctx = await load()
    expect(ctx.tools.schemas().some(schema => schema.name === 'context_report')).toBe(true)
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:@deepseek-ai/dsh-context-report/tools')
    await entry?.fiber?.dispose()
    expect(ctx.tools.schemas().some(schema => schema.name === 'context_report')).toBe(false)
    expect(ctx.get('contextReport')).toBeDefined()
  }, 60_000)
})
