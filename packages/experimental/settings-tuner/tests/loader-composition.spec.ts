/**
 * The settings tuner through a real Loader composition: a test-only `cordis.yml`
 * mounts the agent spine, the suite loader, the tuner, and its tool. Only the
 * trial service and the corpus report are stubs, because both would otherwise
 * spend real tokens on a real model.
 */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import HarnessSuiteService from '@deepseek-ai/dsh-harness-suite'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SettingsTunerService from '../src/index.ts'
import * as SettingsTunerTools from '../src/tools.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { contextReportStub, ENTRIES, SUITE_PATH, TrialStub, tunerNotices } from './support.ts'
import type { ScriptedRun } from './support.ts'

/** One scripted arm of 1,000 tokens with the given outcome and context. */
function run(score: number, contextBytes: number): ScriptedRun {
  return { score, totalTokens: 1_000, contextBytes, requests: 10 }
}

/** A booted composition and its temporary root. */
interface BootedComposition {
  /** The booted context. */
  readonly ctx: Context
  /** The scripted trial service the composition resolved. */
  readonly trial: TrialStub
  /** Temporary root holding the composition file. */
  readonly root: string
}

let booted: BootedComposition | undefined

afterEach(async () => {
  if (booted !== undefined) await booted.ctx.fiber.dispose()
  if (booted !== undefined) await rm(booted.root, { recursive: true, force: true })
  booted = undefined
})

/** The composition's rows, in mount order. */
const COMPOSITION = [
  '- id: llm\n  name: cordis:@deepseek-ai/dsh-llm\n',
  '- id: session\n  name: cordis:@deepseek-ai/dsh-session\n',
  '- id: session-projections\n  name: cordis:@deepseek-ai/dsh-session-projection\n',
  '- id: system-prompt\n  name: cordis:@deepseek-ai/dsh-system-prompt\n',
  '- id: tools\n  name: cordis:@deepseek-ai/dsh-tools\n',
  '- id: tool-executor-native\n  name: cordis:@deepseek-ai/dsh-tool-executor-native\n',
  '- id: fs\n  name: cordis:@deepseek-ai/dsh-fs-local\n',
  '- id: agent\n  name: cordis:@deepseek-ai/dsh-agent\n',
  '- id: agent-loop\n  name: cordis:@deepseek-ai/dsh-agent-loop\n  config:\n    agents: []\n',
  '- id: harness-suite\n  name: cordis:@deepseek-ai/dsh-harness-suite\n',
  '- id: settings-tuner\n  name: cordis:@deepseek-ai/dsh-settings-tuner\n  config:\n    heldOutRatio: 0.5\n    salt: settings-tuner-loader-spec\n',
  '- id: settings-tuner-tools\n  name: cordis:@deepseek-ai/dsh-settings-tuner/tools\n',
].join('')

/**
 * Boot the composition through a generated `cordis.yml` and the real Loader.
 * @param script - one scripted arm per planned run of the specs that tune.
 * @returns the booted composition; the caller disposes it.
 */
async function bootComposition(script: readonly ScriptedRun[]): Promise<BootedComposition> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-settings-tuner-loader-')))
  const trial = new TrialStub(ENTRIES, script)
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, COMPOSITION)

  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  // The two paid services are external to this composition: the trial would
  // spawn real children and the report would fold the real corpus.
  ctx.provide('harnessTrial', trial)
  ctx.provide('contextReport', contextReportStub(trial))
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['@deepseek-ai/dsh-session', SessionStore],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-executor-native', NativeToolExecutor],
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-agent-loop', AgentLoop],
    ['@deepseek-ai/dsh-harness-suite', HarnessSuiteService],
    ['@deepseek-ai/dsh-settings-tuner', SettingsTunerService],
    ['@deepseek-ai/dsh-settings-tuner/tools', SettingsTunerTools],
  ])
  for (const [specifier, plugin] of modules) ctx.loader.builtins[specifier] = plugin
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return { ctx, trial, root }
}

describe('settings-tuner through a real cordis.yml Loader composition', () => {
  it('resolves the service and the settings_tuner tool', async () => {
    booted = await bootComposition([])
    expect(booted.ctx.get('settingsTuner')).toBeDefined()
    expect(booted.ctx.get('harnessSuite')).toBeDefined()
    expect(booted.ctx.tools.get('settings_tuner')).toBeDefined()
  })

  it('proposes a winner and delivers one notice to the owning agent', async () => {
    booted = await bootComposition([run(1, 40_000), run(1, 12_000)])
    // The fixture model route is what lets an Agent exist here; no spec drives it.
    booted.ctx.llm.registerAdapter(['mock'], new MockAdapter(['hang']))
    const agent = await booted.ctx.agentLoop.create(
      SessionId('tuner-loader-owner'),
      { provider: 'mock', model: 'mock' },
    )

    const report = await booted.ctx.settingsTuner.tune({
      rowId: 'tool-fs',
      configPath: 'readMaxBytes',
      candidates: [24_576],
      suitePath: SUITE_PATH,
      profile: 'headless',
      budget: { maxTokens: 10_000 },
      agent,
    })

    expect(report.status).toBe('tuned')
    expect(report.winner?.value).toBe(24_576)
    expect(report.proposal?.overlayYaml).toContain('readMaxBytes: 24576')
    const notices = tunerNotices(agent)
    expect(notices).toHaveLength(1)
    expect(notices[0]?.text).toContain('proposed: 24576')
  })

  it('removes the service and the tool when their rows are disposed', async () => {
    booted = await bootComposition([])
    const entries = [...booted.ctx.loader.entries()]
    const toolsRow = entries.find(entry => entry.options.id === 'settings-tuner-tools')
    await toolsRow?.fiber?.dispose()
    expect(booted.ctx.tools.get('settings_tuner')).toBeUndefined()
    const serviceRow = entries.find(entry => entry.options.id === 'settings-tuner')
    await serviceRow?.fiber?.dispose()
    expect(booted.ctx.get('settingsTuner')).toBeUndefined()
  })
})
