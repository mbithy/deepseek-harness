/**
 * Real Loader composition: a test-only `cordis.yml` mounts the storage backends,
 * the local filesystem, the skill registry with a filesystem provider scanning
 * the store's active directory, the candidate store, and the tool. Promotion is
 * asserted through the catalog the model actually reads, and archiving is
 * asserted by its disappearance from that catalog.
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillFileSystem from '@deepseek-ai/dsh-skill-filesystem'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import CandidateStoreService from '../src/index.ts'
import * as CandidateStoreTools from '../src/tools.ts'
import { DAY, proposeRequest } from './support.ts'
import type { StackPaths } from './support.ts'
import { createPaths } from './support.ts'

let context: Context | undefined
let paths: StackPaths | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (paths !== undefined) await rm(paths.root, { recursive: true, force: true })
  paths = undefined
})

/** Boot the test-only configuration through the real Loader. */
async function load(): Promise<{ ctx: Context; paths: StackPaths }> {
  const created = paths = await createPaths()
  await mkdir(created.bodiesRoot, { recursive: true })
  await mkdir(created.skillsDir, { recursive: true })
  const configPath = join(created.root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: 'cordis:@deepseek-ai/dsh-session-projection'",
    "- name: 'cordis:@deepseek-ai/dsh-system-prompt'",
    "- name: 'cordis:@deepseek-ai/dsh-tools'",
    "- name: 'cordis:@deepseek-ai/dsh-tool-executor-native'",
    "- name: 'cordis:@deepseek-ai/dsh-storage'",
    "- name: 'cordis:@deepseek-ai/dsh-storage-json'",
    '  config:',
    `    root: ${JSON.stringify(created.storageRoot)}`,
    "- name: 'cordis:@deepseek-ai/dsh-storage-domain'",
    '  config:',
    '    backend: json',
    "- name: 'cordis:@deepseek-ai/dsh-fs-local'",
    "- name: 'cordis:@deepseek-ai/dsh-skill'",
    '  config:',
    '    collectCacheMaxEntries: 1',
    "- name: 'cordis:@deepseek-ai/dsh-skill-filesystem'",
    '  config:',
    '    includeDefaultRoots: false',
    '    watch: false',
    '    customSkillDirs:',
    `      - ${JSON.stringify(created.skillsDir)}`,
    "- name: 'cordis:@deepseek-ai/dsh-candidate-store'",
    '  config:',
    `    root: ${JSON.stringify(created.bodiesRoot)}`,
    `    activeSkillsDir: ${JSON.stringify(created.skillsDir)}`,
    '    activeProjectRoots:',
    `      - ${JSON.stringify(created.workspace)}`,
    '    toolVersions:',
    "      node: '22.0.0'",
    "- name: 'cordis:@deepseek-ai/dsh-candidate-store/tools'",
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
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-skill', SkillRegistry],
    ['@deepseek-ai/dsh-skill-filesystem', SkillFileSystem],
    ['@deepseek-ai/dsh-candidate-store', CandidateStoreService],
    ['@deepseek-ai/dsh-candidate-store/tools', CandidateStoreTools],
  ])
  const ctx = context = new Context()
  ctx.baseUrl = pathToFileURL(created.root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) ctx.loader.builtins[specifier] = plugin
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return { ctx, paths: created }
}

/** Execute one `candidate_store` call and parse its JSON value. */
async function call(ctx: Context, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('loader-candidate-store'), name: 'candidate_store', arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('candidate_store produced no outcome')
  expect(outcome.result.isError).toBe(false)
  const text = outcome.result.content.map((block: ContentBlock) => (block.type === 'text' ? block.text : '')).join('')
  return JSON.parse(text) as Record<string, unknown>
}

/** Extract one nested object from a tool value. */
function objectOf(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const nested = value[key]
  if (typeof nested !== 'object' || nested === null) throw new Error(`expected object field ${key}`)
  return nested as Record<string, unknown>
}

/**
 * A fresh catalog view key. The registry caches a completed catalog per cwd, and
 * a live deployment invalidates that cache through the skill filesystem watcher;
 * this composition disables the watcher for determinism, so each assertion reads
 * under a new key instead. The provider roots are the configured custom
 * directory, so the cwd value does not change what is scanned.
 */
let scanCounter = 0
function freshCwd(paths: StackPaths): string {
  scanCounter += 1
  return join(paths.workspace, `scan-${String(scanCounter)}`)
}

describe('candidate-store through a real cordis.yml Loader composition', () => {
  it('enters the scanned skill catalog on promotion and leaves it on archive', async () => {
    const booted = await load()
    const { ctx } = booted
    const store = ctx.candidateStore
    expect(store).toBeDefined()
    expect(ctx.tools.schemas().some(schema => schema.name === 'candidate_store')).toBe(true)

    // The catalog starts empty: a proposal is a file no provider scans.
    expect(await ctx.skills.list({ cwd: freshCwd(booted.paths) })).toEqual([])
    const request = proposeRequest(booted.paths)
    const proposed = await call(ctx, {
      operation: 'propose',
      patternId: request.patternId,
      klass: request.klass,
      name: request.name,
      description: request.description,
      whenToUse: request.whenToUse,
      body: request.body,
      projectRoot: request.projectRoot,
      occurrences: request.evidence.occurrences,
      sessions: request.evidence.sessions,
      commandShapes: request.evidence.commandShapes,
    })
    const candidateId = objectOf(proposed, 'candidate').id as string
    expect(await ctx.skills.list({ cwd: freshCwd(booted.paths) })).toEqual([])

    const promoted = await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    expect(promoted.ok).toBe(true)
    expect(existsSync(join(booted.paths.skillsDir, request.name, 'SKILL.md'))).toBe(true)
    const catalogCwd = freshCwd(booted.paths)
    const catalog = await ctx.skills.list({ cwd: catalogCwd })
    expect(catalog.map(entry => entry.name)).toEqual([request.name])
    const loaded = await ctx.skills.get(request.name, { cwd: freshCwd(booted.paths) })
    expect(loaded?.description).toBe(request.description)
    expect(loaded?.whenToUse).toBe('Use before a release.')
    expect(loaded?.content).toContain('Deploy check')
    expect(loaded?.provider).toBe('filesystem')
    expect(loaded?.source).toBe('custom')

    // Two sweeps archive the candidate: the file and its catalog entry are gone, the body is not.
    const now = Date.now()
    await store.sweep(now + 31 * DAY)
    await store.sweep(now + 32 * DAY)
    expect(store.get(candidateId)?.state).toBe('archived')
    expect(await ctx.skills.list({ cwd: freshCwd(booted.paths) })).toEqual([])
    expect(await ctx.skills.get(request.name, { cwd: freshCwd(booted.paths) })).toBeUndefined()
    expect(existsSync(join(booted.paths.bodiesRoot, candidateId, 'body.md'))).toBe(true)
    expect(existsSync(join(booted.paths.storageRoot, 'candidate_store', 'candidates', `${candidateId}.json`))).toBe(true)
    const stored = JSON.parse(await readFile(join(booted.paths.storageRoot, 'candidate_store', 'candidates', `${candidateId}.json`), 'utf8')) as { record: { state: string } }
    expect(stored.record.state).toBe('archived')
  })

  it('removes the tool registration when its plugin fiber disposes and keeps the service', async () => {
    const booted = await load()
    const { ctx } = booted
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:@deepseek-ai/dsh-candidate-store/tools')
    await entry?.fiber?.dispose()
    expect(ctx.tools.schemas().some(schema => schema.name === 'candidate_store')).toBe(false)
    expect(ctx.get('candidateStore')).toBeDefined()
    expect(ctx.candidateStore.list()).toEqual([])
  })
})
