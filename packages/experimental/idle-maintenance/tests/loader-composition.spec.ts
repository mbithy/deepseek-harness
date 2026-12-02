/**
 * Real Loader composition: a test-only `cordis.yml` mounts the agent spine, the
 * JSONL persistence backend, the storage backends, the local subprocess
 * provider, and the pass. The pass runs a real child process, the durable
 * records land in the `idle_maintenance` domain, and the notice reaches the
 * owning agent's next step through the shipped paths.
 *
 * The child program is a fixture that prints the protocol summary, because the
 * scan itself is the expensive, corpus-dependent boundary; everything around it
 * — the Loader composition, the spawn, the stdout read, the schema validation,
 * the digest comparison, and the storage write — is the shipped implementation.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import IdleMaintenanceService from '../src/index.ts'
import { fixtureHeader, sessionEvents, SHELL_SEQUENCE, storeSession } from './support.ts'

/** Session id of the agent the composition names as the pass owner. */
const OWNER = 'loader-owner'

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** The fixture child's summary: one gated row, as the protocol defines it. */
const FIXTURE_SUMMARY = {
  run: {
    startedAt: 10,
    finishedAt: 20,
    sessionsScanned: 1,
    eventsScanned: 7,
    newPatterns: 1,
    updatedPatterns: 0,
    prunedPatterns: 0,
  },
  refused: 0,
  gated: {
    rows: [{
      id: 'pattern-loader',
      class: 'script',
      key: 'pwsh(git status) > pwsh(git add) > pwsh(git commit)',
      occurrences: 3,
      sessions: 2,
      score: 5.2,
      failureRate: null,
    }],
    truncated: false,
  },
}

/**
 * Write the fixture child and return its absolute path.
 * @param directory - directory the fixture lives in.
 * @returns the fixture program path.
 */
async function writeFixtureChild(directory: string): Promise<string> {
  const path = join(directory, 'fixture-scan.mjs')
  await writeFile(path, [
    "import { writeFileSync } from 'node:fs'",
    `writeFileSync(${JSON.stringify(join(directory, 'spawned.marker'))}, 'spawned')`,
    `process.stdout.write(${JSON.stringify(`${JSON.stringify(FIXTURE_SUMMARY)}\n`)})`,
    '',
  ].join('\n'))
  return path
}

/**
 * Boot the test-only configuration through the real Loader.
 * @param scanArgv - complete child argv the composition configures.
 * @param storageRoot - storage root the JSON backend writes under.
 * @param sessionsRoot - session root the JSONL backend writes under.
 * @returns the booted context.
 */
async function load(scanArgv: readonly string[], storageRoot: string, sessionsRoot: string): Promise<Context> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-loader-')))
  const configPath = join(root, 'cordis.yml')
  const rows: [string, unknown, readonly string[]][] = [
    ['@deepseek-ai/dsh-agent', AgentRegistry, []],
    ['@deepseek-ai/dsh-session', SessionStore, []],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry, []],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt, []],
    ['@deepseek-ai/dsh-llm', LlmRuntime, []],
    ['@deepseek-ai/dsh-tools', ToolRuntime, []],
    ['@deepseek-ai/dsh-tool-executor-native', NativeToolExecutor, []],
    ['@deepseek-ai/dsh-agent-loop', AgentLoop, ['agents: []']],
    ['@deepseek-ai/dsh-storage', Storage, []],
    ['@deepseek-ai/dsh-storage-json', StorageJson, [`root: ${JSON.stringify(storageRoot)}`]],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain, ['backend: json']],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlPersistence, [`root: ${JSON.stringify(sessionsRoot)}`]],
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime, []],
    ['@deepseek-ai/dsh-idle-maintenance', IdleMaintenanceService, [
      'enabled: true',
      'intervalMs: 3600000',
      'minNewEvents: 1',
      'maxWallClockMs: 30000',
      `agent: ${JSON.stringify(OWNER)}`,
      `sessionsRoot: ${JSON.stringify(sessionsRoot)}`,
      `storageRoot: ${JSON.stringify(storageRoot)}`,
      'scanArgv:',
      ...scanArgv.map(entry => `  - ${JSON.stringify(entry)}`),
    ]],
  ]
  await writeFile(configPath, rows.flatMap(([name, , config]) => [
    `- name: 'cordis:${name}'`,
    ...config.length === 0 ? [] : ['  config:', ...config.map(line => `    ${line}`)],
  ]).join('\n') + '\n')
  const ctx = context = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  for (const [specifier, plugin] of rows) ctx.loader.builtins[specifier] = plugin
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return ctx
}

describe('idle-maintenance through a real cordis.yml Loader composition', () => {
  it('scans in a real child and stores the pass, the digest, and the notice', async () => {
    const bootRoot = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-loader-roots-')))
    const sessionsRoot = join(bootRoot, 'sessions')
    const storageRoot = join(bootRoot, 'storage')
    await mkdir(sessionsRoot, { recursive: true })
    await mkdir(storageRoot, { recursive: true })
    const child = await writeFixtureChild(bootRoot)
    const ctx = await load([process.execPath, child], storageRoot, sessionsRoot)
    try {
      expect(ctx.get('idleMaintenance')).toBeDefined()
      await ctx.agentLoop.create(SessionId(OWNER), {})
      await storeSession(ctx.sessionPersistence, fixtureHeader('loader-a', bootRoot), sessionEvents([SHELL_SEQUENCE]))

      const record = await ctx.idleMaintenance.runPass()
      expect(record).toMatchObject({ outcome: 'reported', newPatterns: 1, failureCrossings: 0, notified: true })
      expect(record.scan?.sessionsScanned).toBe(1)

      // The child really ran through the mounted subprocess provider.
      expect(existsSync(join(bootRoot, 'spawned.marker'))).toBe(true)

      // The notice reached the owner's next step, not a new turn.
      const owner = ctx.agents.get(SessionId(OWNER))
      expect(owner?.status).toBe('idle')
      const notice = owner?.inbox.nextStep.find(message => message.source.kind === 'idle-maintenance')
      expect(notice).toBeDefined()
      const text = notice?.content.map(block => (block.type === 'text' ? block.text : '')).join('') ?? ''
      expect(text).toContain('new_patterns: 1')
      expect(text).toContain('pattern_json="pwsh(git status) > pwsh(git add) > pwsh(git commit)"')

      // The single-layout JSON backend holds the whole domain in one document.
      const stored = join(storageRoot, 'idle_maintenance.json')
      expect(existsSync(stored)).toBe(true)
      const document = await readFile(stored, 'utf8')
      expect(document).toContain('pattern-loader')
      expect(document).toContain('pass_')

      // Nothing was appended to the Session log: the pass reports, it does not act.
      const reopened = await ctx.sessionPersistence.open(SessionId('loader-a'), 'read')
      try {
        const { events } = await reopened.read()
        expect(events).toHaveLength(sessionEvents([SHELL_SEQUENCE]).length)
      } finally {
        await reopened.close()
      }

      // A second pass over the unchanged corpus spawns nothing further.
      const quiet = await ctx.idleMaintenance.runPass()
      expect(quiet).toMatchObject({ outcome: 'skipped', skipReason: 'no-new-events' })
    } finally {
      // Release the persistence and storage handles before removing the tree
      // they write under, so the removal never races a live handle.
      await ctx.fiber.dispose()
      if (context === ctx) context = undefined
      await rm(bootRoot, { recursive: true, force: true })
    }
  }, 120_000)
})
