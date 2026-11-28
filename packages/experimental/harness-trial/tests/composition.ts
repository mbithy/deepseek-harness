/**
 * A real Loader composition for the harness-trial specs: the service, the tool,
 * and every frozen row id the composition is required to resolve. Only the
 * `dsh` launcher is a stub, and it is a real child process.
 */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import HarnessSuiteService from '@deepseek-ai/dsh-harness-suite'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import HarnessTrialService from '../src/index.ts'
import * as HarnessTrialTools from '../src/tools.ts'
import { createProbeSuite, createTempRoot, FAKE_DSH } from './support.ts'

/** Frozen row ids this composition declares with a real or placeholder row. */
const PLACEHOLDER_FROZEN_ROWS = ['sandbox', 'sandbox-policy', 'permission', 'approval'] as const

/** A booted composition and its temporary roots. */
export interface BootedComposition {
  /** The booted context. */
  readonly ctx: Context
  /** Temporary root the composition's profile lives under. */
  readonly root: string
  /** Root every trial directory is created under. */
  readonly trialRoot: string
  /** A two-task probe suite. */
  readonly suitePath: string
}

/** Options for {@link bootComposition}. */
export interface BootCompositionOptions {
  /** Frozen row id to leave out, so the load-time guard can be exercised. */
  readonly omitFrozenRow?: string
  /** Stub-child behavior. */
  readonly fakeMode?: string
}

/**
 * Write the composition's `cordis.yml`.
 * @param options - omitted frozen row and stub-child mode.
 * @param trialRoot - trial directory root for the trial service.
 * @returns the YAML document.
 */
function compositionYaml(options: BootCompositionOptions, trialRoot: string): string {
  const rows = [
    '- id: llm\n  name: cordis:@deepseek-ai/dsh-llm\n',
    '- id: session\n  name: cordis:@deepseek-ai/dsh-session\n',
    '- id: session-projections\n  name: cordis:@deepseek-ai/dsh-session-projection\n',
    '- id: system-prompt\n  name: cordis:@deepseek-ai/dsh-system-prompt\n',
    '- id: tools\n  name: cordis:@deepseek-ai/dsh-tools\n',
    '- id: tool-executor-native\n  name: cordis:@deepseek-ai/dsh-tool-executor-native\n',
    '- id: fs\n  name: cordis:@deepseek-ai/dsh-fs-local\n',
    '- id: subprocess\n  name: cordis:@deepseek-ai/dsh-subprocess-local\n',
    '- id: storage\n  name: cordis:@deepseek-ai/dsh-storage\n',
    `- id: storage-json\n  name: cordis:@deepseek-ai/dsh-storage-json\n  config:\n    root: ${JSON.stringify(join(trialRoot, 'storage'))}\n`,
    '- id: storage-domain\n  name: cordis:@deepseek-ai/dsh-storage-domain\n  config:\n    backend: json\n',
    '- id: agent\n  name: cordis:@deepseek-ai/dsh-agent\n',
    '- id: agent-loop\n  name: cordis:@deepseek-ai/dsh-agent-loop\n  config:\n    agents: []\n',
    '- id: session-persistence-jsonl\n  name: cordis:group\n  group: true\n  config: []\n',
    '- id: harness-suite\n  name: cordis:@deepseek-ai/dsh-harness-suite\n',
    [
      '- id: harness-trial',
      '  name: cordis:@deepseek-ai/dsh-harness-trial',
      '  config:',
      `    dshBin: ${JSON.stringify(process.execPath)}`,
      '    dshArgs:',
      `      - ${JSON.stringify(FAKE_DSH)}`,
      `      - ${JSON.stringify(options.fakeMode ?? 'ok')}`,
      '    trialsRoot: !!js process.env.DSH_TRIAL_TEST_ROOT',
      '    sandboxMode: danger-full-access',
      '    rolloutsPerTask: 1',
      '    maxChildOutputBytes: 200000',
      '    maxEvidenceChars: 2000',
      '',
    ].join('\n'),
    '- id: harness-trial-tools\n  name: cordis:@deepseek-ai/dsh-harness-trial/tools\n',
    ...PLACEHOLDER_FROZEN_ROWS
      .filter(id => id !== options.omitFrozenRow)
      .map(id => `- id: ${id}\n  name: cordis:group\n  group: true\n  config: []\n`),
  ]
  return rows.join('')
}

/**
 * Boot the composition through a generated `cordis.yml` and the real Loader.
 * @param options - omitted frozen row and stub-child mode.
 * @returns the booted context and its roots; the caller disposes it.
 */
export async function bootComposition(options: BootCompositionOptions = {}): Promise<BootedComposition> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-harness-trial-loader-')))
  const trialRoot = await createTempRoot()
  await mkdir(join(trialRoot, 'storage'), { recursive: true })
  const suitePath = await createProbeSuite()
  process.env.DSH_TRIAL_TEST_ROOT = trialRoot
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['@deepseek-ai/dsh-session', SessionStore],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-executor-native', NativeToolExecutor],
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-subprocess-local', LocalSubprocessRuntime],
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJson],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-agent-loop', AgentLoop],
    ['@deepseek-ai/dsh-harness-suite', HarnessSuiteService],
    ['@deepseek-ai/dsh-harness-trial', HarnessTrialService],
    ['@deepseek-ai/dsh-harness-trial/tools', HarnessTrialTools],
  ])
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, compositionYaml(options, trialRoot))

  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) ctx.loader.builtins[specifier] = plugin
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return { ctx, root, trialRoot, suitePath }
}

/**
 * Dispose one booted composition and remove its temporary roots.
 * @param composition - the composition to tear down.
 */
export async function disposeComposition(composition: BootedComposition): Promise<void> {
  await composition.ctx.fiber.dispose()
  delete process.env.DSH_TRIAL_TEST_ROOT
  await rm(composition.root, { recursive: true, force: true })
}
