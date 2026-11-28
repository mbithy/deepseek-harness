/**
 * The real child path, keylessly: a recorded `llm-replay` fixture drives the
 * shipped headless profile in a child `dsh`, and the world verifier decides the
 * task. This is the end-to-end path the mechanism exists for, with no model key.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FROZEN_ROW_IDS, materializeRevision } from '../src/index.ts'
import type { ResolvedEntry } from '../src/types.ts'
import {
  createHarnessTrialTestContext,
  createTempRoot,
  disposeHarnessTrialFixtures,
  FIXTURES,
} from './support.ts'
import type { HarnessTrialTestContext } from './support.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const OVERRIDE = join(FIXTURES, 'replay-override.json')
const VERIFIER = join(FIXTURES, 'tasks', 'answer-verifier', 'verify.mjs')

afterEach(disposeHarnessTrialFixtures)

/** The `tsx` ESM hook the source launch needs, resolved from the repository root. */
function tsxHook(): string {
  return pathToFileURL(createRequire(join(REPO_ROOT, 'package.json')).resolve('tsx/esm')).href
}

/** Two-task suite whose world verifier checks the file the recorded replay writes. */
async function createReplaySuite(): Promise<{ suiteRoot: string; dshHome: string }> {
  const root = await createTempRoot()
  const suiteRoot = join(root, 'suite')
  const dshHome = join(root, 'home')
  await mkdir(dshHome, { recursive: true })
  const env = {
    DSH_HOME: dshHome,
    TSX_TSCONFIG_PATH: join(REPO_ROOT, 'tsconfig.host.json'),
    DSH_PERMISSION_MODE: 'danger-full-access',
  }
  await mkdir(suiteRoot, { recursive: true })
  await writeFile(join(suiteRoot, 'suite.yaml'), 'version: 1\nid: replay-suite\ndescription: Recorded replay probe\ndefaultTimeoutMs: 180000\n')
  for (const id of ['alpha', 'beta']) {
    const taskRoot = join(suiteRoot, 'tasks', id)
    await mkdir(join(taskRoot, 'fixture'), { recursive: true })
    await writeFile(join(taskRoot, 'task.md'), 'Write the file the verifier checks.\n')
    await writeFile(join(taskRoot, 'fixture', 'note.txt'), `${id}\n`)
    await writeFile(join(taskRoot, 'task.yaml'), [
      'version: 1',
      `title: Replay ${id}`,
      'verify:',
      '  argv:',
      `    - ${JSON.stringify(process.execPath)}`,
      `    - ${JSON.stringify(VERIFIER)}`,
      'timeoutMs: 180000',
      'env:',
      ...Object.entries(env).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`),
      '',
    ].join('\n'))
  }
  return { suiteRoot, dshHome }
}

/**
 * Materialise the revision that swaps the live provider for the recorded replay.
 * @param dshHome - temporary Harness home the child profile initializes under.
 * @returns the revision handed to `--patch`.
 */
function replayRevision(dshHome: string) {
  const base: readonly ResolvedEntry[] = [
    { id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek-api-key', disabled: false, config: {} },
    { id: 'plugin-package-inventory-deepseek', name: '@deepseek-ai/dsh-plugin-package-inventory-deepseek', disabled: false, config: {} },
    { id: 'session-title-llm', name: '@deepseek-ai/dsh-session-title-llm', disabled: false, config: {} },
    { id: 'session-title-first-prompt-llm', name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled: false, config: {} },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', disabled: false, config: {} },
  ]
  return materializeRevision({
    base,
    frozenRowIds: FROZEN_ROW_IDS,
    overlay: {
      summary: 'recorded replay child',
      ops: [
        { kind: 'disable', rowId: 'llm-deepseek' },
        { kind: 'disable', rowId: 'plugin-package-inventory-deepseek' },
        { kind: 'disable', rowId: 'session-title-llm' },
        { kind: 'disable', rowId: 'session-title-first-prompt-llm' },
        { kind: 'config', rowId: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
        {
          kind: 'insert',
          entry: {
            id: 'llm-replay',
            name: '@deepseek-ai/dsh-llm-replay',
            config: {
              file: join(dshHome, 'no-recorded-session.jsonl'),
              overrideFile: OVERRIDE,
              providers: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4-flash' }] }],
            },
          },
        },
      ],
    },
  })
}

describe('real child with llm-replay', () => {
  it('runs a task through the shipped headless profile and verifies the world', async () => {
    const { suiteRoot, dshHome } = await createReplaySuite()
    const context: HarnessTrialTestContext = await createHarnessTrialTestContext({
      config: {
        dshBin: process.execPath,
        dshArgs: ['--import', tsxHook(), join(REPO_ROOT, 'apps', 'cli', 'src', 'bin.ts')],
        taskTimeoutMs: 180_000,
        graceMs: 5_000,
        maxChildOutputBytes: 4_000_000,
      },
    })
    const suite = await context.ctx.harnessSuite.load(suiteRoot)
    const split = context.ctx.harnessSuite.split(suite, { heldOutRatio: 0.5, salt: 'replay' })
    const result = await context.ctx.harnessTrial.run({
      suite,
      split,
      which: 'evolve',
      revision: replayRevision(dshHome),
      profile: 'headless',
      rolloutsPerTask: 1,
      session: context.createSession(),
    })
    expect(result.tasks[0]?.verifierExitCode).toBe(0)
    expect(result.tasks[0]?.passRate).toBe(1)
    // Deterministic: the recorded script reports a fixed token count.
    expect(result.totalUsage).toEqual({ inputTokens: 180, outputTokens: 30, totalTokens: 210 })
    expect(result.score).toBe(1)
  }, 240_000)
})
