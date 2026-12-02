/**
 * The scan child's program entry as a spawned process: the module guard, the
 * process streams, and the two exit codes a deployment observes.
 */

import { spawnSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type { SpawnSyncReturns } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { ScanSummary } from '../src/types.ts'
import { seedScanCorpus } from './support.ts'

const CHILD_ENTRY = fileURLToPath(new URL('../src/scan-child.ts', import.meta.url))
const REPOSITORY_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))

let root: string | undefined

afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Run the child entry as a program through the source launcher.
 * @param args - the child arguments after the program path.
 * @returns the settled process result.
 */
function runChild(args: readonly string[]): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ['--import', 'tsx/esm', CHILD_ENTRY, ...args], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  })
}

describe('scan child program entry', () => {
  it('prints one summary line and exits zero from a spawned process', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-program-')))
    const sessionsRoot = join(root, 'sessions')
    const storageRoot = join(root, 'storage')
    await seedScanCorpus(sessionsRoot, storageRoot)

    const result = runChild(['--sessions-root', sessionsRoot, '--storage-root', storageRoot])

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    const lines = result.stdout.trimEnd().split('\n')
    expect(lines).toHaveLength(1)
    const summary = JSON.parse(lines[0] ?? '') as ScanSummary
    expect(summary.run.sessionsScanned).toBe(2)
    expect(summary.gated.rows.length).toBeGreaterThan(0)
  }, 120_000)

  it('exits one with a diagnostic when it was spawned without its roots', () => {
    const result = runChild([])

    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('idle-maintenance scan failed')
  }, 120_000)
})
