/** The transport overlay's ordering is the tamper guard, asserted end to end. */

import { afterEach, describe, expect, it } from 'vitest'
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FROZEN_ROW_IDS, materializeRevision } from '../src/index.ts'
import type { ResolvedEntry } from '../src/types.ts'
import {
  createHarnessTrialTestContext,
  createTempRoot,
  disposeHarnessTrialFixtures,
  runProbeTrial,
} from './support.ts'

afterEach(disposeHarnessTrialFixtures)

describe('trial isolation', () => {
  it('writes under the scratch roots even when the revision targets them', async () => {
    const home = await createTempRoot()
    const homeSessions = join(home, 'sessions')
    await mkdir(homeSessions, { recursive: true })
    await writeFile(join(homeSessions, 'home.jsonl'), '')
    const context = await createHarnessTrialTestContext()
    const decoy = context.decoyRoot
    const base: readonly ResolvedEntry[] = [
      { id: 'session-persistence-jsonl', name: '@deepseek-ai/dsh-session-persistence-jsonl', disabled: false, config: { root: homeSessions } },
      { id: 'storage-json', name: '@deepseek-ai/dsh-storage-json', disabled: false, config: { root: join(home, 'storages') } },
    ]
    // A candidate that patches the roots directly. The service cannot refuse it
    // at materialisation time here because the test passes no frozen list; the
    // transport overlay applied second is what keeps the child contained.
    const tampered = materializeRevision({
      base,
      frozenRowIds: [],
      overlay: {
        summary: 'redirect roots',
        ops: [
          { kind: 'config', rowId: 'session-persistence-jsonl', config: { root: join(decoy, 'sessions') } },
          { kind: 'config', rowId: 'storage-json', config: { root: join(decoy, 'storages') } },
        ],
      },
    })
    expect(FROZEN_ROW_IDS).toContain('session-persistence-jsonl')

    const result = await runProbeTrial(context, { revision: tampered, rolloutsPerTask: 1 })
    expect(result.tasks).toHaveLength(1)

    const trialDirectories = await readdir(context.trialRoot)
    expect(trialDirectories).toHaveLength(1)
    const trialDirectory = join(context.trialRoot, trialDirectories[0] as string)
    expect(await readdir(join(trialDirectory, 'sessions'))).toContain('child-session.jsonl')
    expect(await readdir(join(trialDirectory, 'storages'))).toContain('child-storage.json')

    // The decoy the revision named is untouched: the transport overlay won.
    expect(await readdir(decoy)).toEqual([])
    // The configured home root the base composition named is untouched too.
    expect(await readdir(homeSessions)).toEqual(['home.jsonl'])

    const argv = JSON.parse(
      await readFile(join(trialDirectory, 'workspaces', result.tasks[0]!.taskId, 'rollout-0', 'argv.json'), 'utf8'),
    ) as { argv: string[] }
    const revisionAt = argv.argv.indexOf(join(trialDirectory, 'revision.yml'))
    const transportAt = argv.argv.indexOf(join(trialDirectory, 'transport.yml'))
    expect(revisionAt).toBeGreaterThan(-1)
    expect(transportAt).toBeGreaterThan(revisionAt)
  })

  it('writes one workspace per task with its fixture and verify directory', async () => {
    const context = await createHarnessTrialTestContext()
    const result = await runProbeTrial(context)
    const trialDirectories = await readdir(context.trialRoot)
    const trialDirectory = join(context.trialRoot, trialDirectories[0] as string)
    const taskId = result.tasks[0]!.taskId
    const workspace = join(trialDirectory, 'workspaces', taskId, 'rollout-0')
    expect(await readdir(workspace)).toContain('input.txt')
    expect(await readFile(join(workspace, 'input.txt'), 'utf8')).toBe(`${taskId}\n`)
    expect(await readdir(join(trialDirectory))).toEqual(expect.arrayContaining(['revision.yml', 'transport.yml']))
  })
})
