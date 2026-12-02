/**
 * Real Loader composition: a test-only `cordis.yml` mounts session projections,
 * the JSONL persistence backend, the storage backends, the miner service, and
 * the report tool. The model-facing result, the durable records, the read-only
 * guarantee over persisted Sessions, and registration disposal are asserted
 * through the shipped paths.
 */

import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import RepetitionMinerService from '../src/index.ts'
import * as RepetitionMinerTools from '../src/tools.ts'
import { fixtureHeader, readCall, sessionEvents, SHELL_SEQUENCE, storeSession } from './support.ts'

/** The model-facing report fields this spec inspects. */
interface ReportValue {
  full: boolean
  source: 'user-request' | 'tool-sequence'
  run: { sessionsScanned: number }
  totalMatched: number
  patterns: { source: string; class: string; request: string | null; steps: { name: string }[] }[]
}

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Boot the test-only configuration through the real Loader.
 * @param source - miner source for the miner row; omitted keeps the shipped default.
 */
async function load(source?: 'user-request' | 'tool-sequence'): Promise<{ ctx: Context; workspace: string; storageRoot: string }> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-repetition-miner-loader-')))
  const workspace = join(root, 'workspace')
  const storageRoot = join(root, 'storage')
  await mkdir(workspace, { recursive: true })
  await mkdir(storageRoot, { recursive: true })
  const configPath = join(root, 'cordis.yml')
  const minerRow = source === undefined
    ? ["- name: 'cordis:@deepseek-ai/dsh-repetition-miner'"]
    : ["- name: 'cordis:@deepseek-ai/dsh-repetition-miner'", '  config:', `    source: ${source}`]
  await writeFile(configPath, [
    "- name: 'cordis:@deepseek-ai/dsh-session-projection'",
    "- name: 'cordis:@deepseek-ai/dsh-system-prompt'",
    "- name: 'cordis:@deepseek-ai/dsh-tools'",
    "- name: 'cordis:@deepseek-ai/dsh-tool-executor-native'",
    "- name: 'cordis:@deepseek-ai/dsh-storage'",
    "- name: 'cordis:@deepseek-ai/dsh-storage-json'",
    '  config:',
    `    root: ${JSON.stringify(storageRoot)}`,
    "- name: 'cordis:@deepseek-ai/dsh-storage-domain'",
    '  config:',
    '    backend: json',
    "- name: 'cordis:@deepseek-ai/dsh-session-persistence-jsonl'",
    '  config:',
    `    root: ${JSON.stringify(join(root, 'sessions'))}`,
    ...minerRow,
    "- name: 'cordis:@deepseek-ai/dsh-repetition-miner/tools'",
    '',
  ].join('\n'))
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-executor-native', NativeToolExecutor],
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJson],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlPersistence],
    ['@deepseek-ai/dsh-repetition-miner', RepetitionMinerService],
    ['@deepseek-ai/dsh-repetition-miner/tools', RepetitionMinerTools],
  ])
  const ctx = context = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) ctx.loader.builtins[specifier] = plugin
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return { ctx, workspace, storageRoot }
}

/** Execute one `repetition_report` call through the mounted tool runtime. */
async function call(ctx: Context, args: unknown) {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('loader-report'), name: 'repetition_report', arguments: JSON.stringify(args) }],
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

describe('repetition-miner through a real cordis.yml Loader composition', () => {
  it('mines the stored corpus as requests by default, returns the report, and leaves persisted Sessions unchanged', async () => {
    const booted = await load()
    const { ctx } = booted
    expect(ctx.get('repetitionMiner')).toBeDefined()
    expect(ctx.tools.schemas().some(schema => schema.name === 'repetition_report')).toBe(true)
    expect(ctx.tools.get('repetition_report')?.description).toContain('on disk in the repetition_miner storage domain')
    expect(ctx.tools.get('repetition_report')?.description).toContain('user-request')

    const events = sessionEvents([
      { prompt: 'run the build', calls: [...SHELL_SEQUENCE] },
      { prompt: 'read the app', calls: [readCall(booted.workspace, 'src/app.ts')] },
    ])
    await storeSession(ctx.sessionPersistence, fixtureHeader('loader-a', booted.workspace, 1_000), events)
    await storeSession(ctx.sessionPersistence, fixtureHeader('loader-b', booted.workspace, 2_000), sessionEvents([
      { prompt: 'run the build', calls: [...SHELL_SEQUENCE] },
    ], { startTime: 5_000 }))
    const listedBefore = (await ctx.sessionPersistence.list()).map(entry => String(entry.header.id)).sort()

    const result = await call(ctx, { limit: 25 })
    expect(result.isError).toBe(false)
    const value = reportOf(result)
    expect(value.source).toBe('user-request')
    expect(value.run.sessionsScanned).toBe(2)
    expect(value.full).toBe(false)
    expect(value.patterns.length).toBe(value.totalMatched)
    const script = value.patterns.find(row => row.request === 'run the build')
    expect(script?.class).toBe('script')
    expect(script?.steps.map(step => step.name)).toEqual(['pwsh', 'pwsh', 'pwsh'])

    // The tool wrote only its own domain: the stored logs are byte-identical in id and event order.
    const listedAfter = (await ctx.sessionPersistence.list()).map(entry => String(entry.header.id)).sort()
    expect(listedAfter).toEqual(listedBefore)
    const reopened = await ctx.sessionPersistence.open(SessionId('loader-a'), 'read')
    try {
      const { events: stored } = await reopened.read()
      expect(stored.map(event => event.type)).toEqual(events.map(event => event.type))
    } finally {
      await reopened.close()
    }

    // The durable records exist where the per-record JSON backend puts them.
    expect(existsSync(join(booted.storageRoot, 'repetition_miner', 'watermarks', 'loader-a.json'))).toBe(true)
    expect(existsSync(join(booted.storageRoot, 'repetition_miner', 'requests'))).toBe(true)
    expect(existsSync(join(booted.storageRoot, 'repetition_miner', 'clusters'))).toBe(true)
    const runs = await readdir(join(booted.storageRoot, 'repetition_miner', 'runs'))
    expect(runs.length).toBe(1)
  }, 60_000)

  it('keeps the tool-sequence extraction available through the configuration', async () => {
    const booted = await load('tool-sequence')
    const { ctx } = booted
    const events = sessionEvents([{ calls: [...SHELL_SEQUENCE], prompt: 'run the build' }])
    await storeSession(ctx.sessionPersistence, fixtureHeader('loader-a', booted.workspace, 1_000), events)
    await storeSession(ctx.sessionPersistence, fixtureHeader('loader-b', booted.workspace, 2_000), sessionEvents([
      { calls: [...SHELL_SEQUENCE], prompt: 'run the build' },
    ], { startTime: 5_000 }))

    const value = reportOf(await call(ctx, { limit: 25 }))
    expect(value.source).toBe('tool-sequence')
    const script = value.patterns.find(row => row.steps.map(step => step.name).join(',') === 'pwsh,pwsh,pwsh')
    expect(script?.class).toBe('script')
    expect(script?.source).toBe('tool-sequence')
    expect(script?.request).toBeNull()
    expect(existsSync(join(booted.storageRoot, 'repetition_miner', 'patterns'))).toBe(true)
  }, 60_000)

  it('removes the tool registration when its plugin fiber disposes and keeps the service', async () => {
    const { ctx } = await load()
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:@deepseek-ai/dsh-repetition-miner/tools')
    await entry?.fiber?.dispose()
    expect(ctx.tools.schemas().some(schema => schema.name === 'repetition_report')).toBe(false)
    expect(ctx.get('repetitionMiner')).toBeDefined()
    await expect(ctx.repetitionMiner.patterns()).resolves.toEqual({ total: 0, patterns: [] })
  }, 60_000)
})
