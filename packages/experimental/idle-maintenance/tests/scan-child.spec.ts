/**
 * The scan child in process: argument parsing, one real mining pass over a
 * temporary corpus through the JSONL session backend and the JSON storage
 * backend, the incremental second pass, and the program's exit codes.
 */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main, parseScanArgs, runScan } from '../src/scan-child.ts'
import type { ScanChildIo } from '../src/scan-child.ts'
import type { ScanSummary } from '../src/types.ts'
import { seedScanCorpus } from './support.ts'

let root: string | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** One captured child write. */
interface CapturedIo extends ScanChildIo {
  readonly written: string[]
  readonly failed: string[]
}

/** Build an I/O pair that records instead of writing to the test process's streams. */
function captureIo(): CapturedIo {
  const written: string[] = []
  const failed: string[] = []
  return {
    written,
    failed,
    write: (text) => { written.push(text) },
    fail: (text) => { failed.push(text) },
  }
}

describe('scan child arguments', () => {  it('parses both roots and refuses every malformed form', () => {
    expect(parseScanArgs(['--sessions-root', '/sessions', '--storage-root', '/storage']))
      .toEqual({ sessionsRoot: '/sessions', storageRoot: '/storage' })
    expect(() => parseScanArgs(['--sessions-root'])).toThrow(/requires a path/)
    expect(() => parseScanArgs(['--bogus', 'value'])).toThrow(/unknown argument "--bogus"/)
    expect(() => parseScanArgs(['--storage-root', '/storage'])).toThrow(/--sessions-root is required/)
    expect(() => parseScanArgs(['--sessions-root', '/sessions'])).toThrow(/--storage-root is required/)
  })
})

describe('scan child run', () => {
  it('mines the corpus into the gated summary and keeps the miner incremental', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-scan-')))
    const sessionsRoot = join(root, 'sessions')
    const storageRoot = join(root, 'storage')
    await seedScanCorpus(sessionsRoot, storageRoot)

    const first = await runScan({ sessionsRoot, storageRoot })
    expect(first.run.sessionsScanned).toBe(2)
    expect(first.run.eventsScanned).toBeGreaterThan(0)
    expect(first.refused).toBe(0)
    expect(first.gated.truncated).toBe(false)
    const script = first.gated.rows.find(row => row.class === 'script')
    expect(script).toBeDefined()
    expect(script?.occurrences).toBe(3)
    expect(script?.sessions).toBe(2)
    expect(script?.key.startsWith('pwsh(git status)')).toBe(true)
    // Every fixture turn completed, so the failure fraction is a recorded zero.
    expect(script?.failureRate).toBe(0)

    // The child kept the miner's watermarks, so the second pass mines no new events.
    const second = await runScan({ sessionsRoot, storageRoot })
    expect(second.run.eventsScanned).toBe(0)
    expect(second.gated.rows.find(row => row.id === script?.id)?.occurrences).toBe(3)
  }, 60_000)

  it('reports a stored pattern with no attributable failure as a null failure rate', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-scan-')))
    const sessionsRoot = join(root, 'sessions')
    const storageRoot = join(root, 'storage')
    // A pattern whose occurrences all lacked a recorded turn outcome stores no
    // failure fraction; the scan reports the absence rather than a zero.
    const patternsDir = join(storageRoot, 'repetition_miner', 'patterns')
    await mkdir(patternsDir, { recursive: true })
    await writeFile(join(patternsDir, 'pattern-seeded.json'), `${JSON.stringify({
      version: 2,
      record: {
        id: 'pattern-seeded',
        key: 'read(src/app.ts) > edit(src/app.ts)',
        class: 'skill',
        rule: 'judgement-step',
        steps: [{ name: 'read', normalised: 'src/app.ts' }, { name: 'edit', normalised: 'src/app.ts' }],
        occurrences: 3,
        score: 4,
        sessions: ['judgement-a', 'judgement-b'],
        turns: 3,
        firstSeen: 1_000,
        lastSeen: 2_000,
        failedOccurrences: 0,
        attributedOccurrences: 0,
        evidence: [],
      },
    }, null, 2)}\n`)

    const summary = await runScan({ sessionsRoot, storageRoot })
    const seeded = summary.gated.rows.find(row => row.id === 'pattern-seeded')
    expect(seeded).toBeDefined()
    expect(seeded?.occurrences).toBe(3)
    expect(seeded?.failureRate).toBeNull()
  }, 60_000)

  it('writes one summary line and exits zero through main', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-scan-')))
    const sessionsRoot = join(root, 'sessions')
    const storageRoot = join(root, 'storage')
    await seedScanCorpus(sessionsRoot, storageRoot)
    const io = captureIo()
    const code = await main(['--sessions-root', sessionsRoot, '--storage-root', storageRoot], io)
    expect(code).toBe(0)
    expect(io.failed).toEqual([])
    expect(io.written).toHaveLength(1)
    const summary = JSON.parse(io.written[0] ?? '') as ScanSummary
    expect(summary.run.sessionsScanned).toBe(2)
    expect(summary.gated.rows.length).toBeGreaterThan(0)
  }, 60_000)

  it('exits one with a diagnostic when the run cannot start', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-scan-')))
    const blockingFile = join(root, 'not-a-directory')
    await writeFile(blockingFile, 'x')
    const io = captureIo()
    const code = await main(['--sessions-root', join(root, 'sessions'), '--storage-root', blockingFile], io)
    expect(code).toBe(1)
    expect(io.written).toEqual([])
    expect(io.failed[0]).toContain('idle-maintenance scan failed')
  }, 60_000)

  it('writes the summary through the process streams when no io is supplied', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-scan-')))
    const sessionsRoot = join(root, 'sessions')
    const storageRoot = join(root, 'storage')
    await seedScanCorpus(sessionsRoot, storageRoot)
    const stdout: string[] = []
    const stderr: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk))
      return true
    })
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      stderr.push(String(chunk))
      return true
    })

    const code = await main(['--sessions-root', sessionsRoot, '--storage-root', storageRoot])

    expect(code).toBe(0)
    expect(stderr).toEqual([])
    const summary = JSON.parse(stdout.join('')) as ScanSummary
    expect(summary.run.sessionsScanned).toBe(2)
  }, 60_000)

  it('writes the failure diagnostic through the process streams when no io is supplied', async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk))
      return true
    })
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      stderr.push(String(chunk))
      return true
    })

    const code = await main([])

    expect(code).toBe(1)
    expect(stdout).toEqual([])
    expect(stderr.join('')).toContain('idle-maintenance scan failed')
  }, 60_000)
})
