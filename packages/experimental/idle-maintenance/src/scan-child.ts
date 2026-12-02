/**
 * The scan child: a plain Node program that mines the stored corpus with the
 * repetition miner, over the JSONL session backend and the JSON storage
 * backend, and prints one bounded summary to stdout.
 *
 * The Host spawns this file so the decoded Session logs, which dominate a full
 * scan's peak memory, are allocated in the child rather than in the long-lived
 * Host. It is not a model-facing tool and has no authority beyond its stdout
 * contract.
 * @module @deepseek-ai/dsh-idle-maintenance/scan-child
 */

import { Context } from '@deepseek-ai/cordis'
import RepetitionMinerService from '@deepseek-ai/dsh-repetition-miner'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import {
  boundPatternKey,
  GATED_ROW_LIMIT,
  PROMOTION_MIN_OCCURRENCES,
  PROMOTION_MIN_SESSIONS,
} from './protocol.ts'
import type { ScanSummary } from './types.ts'

/** The two storage roots one child run needs. */
export interface ScanChildOptions {
  /** Directory the JSONL persistence backend stores Sessions under. */
  readonly sessionsRoot: string
  /** Directory the JSON storage backend holds the miner's `repetition_miner` domain under. */
  readonly storageRoot: string
}

/** Where a child run writes its summary and its diagnostics. */
export interface ScanChildIo {
  /**
   * Write the summary line.
   * @param text - complete line, newline included.
   */
  write(text: string): void
  /**
   * Write a failure diagnostic.
   * @param text - complete line, newline included.
   */
  fail(text: string): void
}

/** Process-backed streams, the only I/O a spawned child uses. */
const PROCESS_IO: ScanChildIo = {
  write: (text) => { process.stdout.write(text) },
  fail: (text) => { process.stderr.write(text) },
}

/**
 * Parse the child's argument vector.
 * @param argv - arguments after the program path.
 * @returns both storage roots.
 * @throws {Error} when a flag lacks a value, an argument is unknown, or a required root is absent.
 */
export function parseScanArgs(argv: readonly string[]): ScanChildOptions {
  let sessionsRoot: string | undefined
  let storageRoot: string | undefined
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (value === undefined) {
      throw new Error(`idle-maintenance scan: ${String(flag)} requires a path`)
    }
    if (flag === '--sessions-root') sessionsRoot = value
    else if (flag === '--storage-root') storageRoot = value
    else throw new Error(`idle-maintenance scan: unknown argument ${JSON.stringify(flag)}`)
  }
  if (sessionsRoot === undefined) throw new Error('idle-maintenance scan: --sessions-root is required')
  if (storageRoot === undefined) throw new Error('idle-maintenance scan: --storage-root is required')
  return { sessionsRoot, storageRoot }
}

/**
 * Mine the corpus behind the given roots and build the bounded summary.
 *
 * The miner keeps its own watermarks in the `repetition_miner` domain at
 * {@link ScanChildOptions.storageRoot}, so a repeated pass mines only new
 * events. The promotion gate and the row bound belong to this package; the
 * pattern table and its evidence stay the miner's.
 *
 * @param options - session and storage roots.
 * @returns the bounded summary the Host validates and compares.
 * @throws when a backend or the miner fails; the Host reports a non-zero exit as a failed pass.
 */
export async function runScan(options: ScanChildOptions): Promise<ScanSummary> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: options.storageRoot })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(JsonlPersistence, { root: options.sessionsRoot })
    // The pass's digest and notice are defined over step sequences, so the scanner pins that
    // extraction instead of following the miner's request default.
    await ctx.plugin(RepetitionMinerService, { source: 'tool-sequence' })
    const run = await ctx.repetitionMiner.mine({})
    const page = await ctx.repetitionMiner.patterns({
      minOccurrences: PROMOTION_MIN_OCCURRENCES,
      minSessions: PROMOTION_MIN_SESSIONS,
      limit: GATED_ROW_LIMIT,
    })
    return {
      run: {
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        sessionsScanned: run.sessionsScanned,
        eventsScanned: run.eventsScanned,
        newPatterns: run.newPatterns,
        updatedPatterns: run.updatedPatterns,
        prunedPatterns: run.prunedPatterns,
      },
      refused: run.refused.length,
      gated: {
        rows: page.patterns.map(record => ({
          id: record.id,
          class: record.class,
          key: boundPatternKey(record.key),
          occurrences: record.occurrences,
          sessions: record.sessions.length,
          score: record.score,
          failureRate: record.failureRate ?? null,
        })),
        truncated: page.total > page.patterns.length,
      },
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

/**
 * Run the child program: parse arguments, scan, and report through `io`.
 * @param argv - arguments after the program path.
 * @param io - where the summary and diagnostics go; defaults to the process streams.
 * @returns `0` after a written summary, `1` after a written failure diagnostic.
 */
export async function main(argv: readonly string[], io: ScanChildIo = PROCESS_IO): Promise<number> {
  try {
    const summary = await runScan(parseScanArgs(argv))
    io.write(`${JSON.stringify(summary)}\n`)
    return 0
  } catch (error: unknown) {
    /* v8 ignore next -- argument parsing and every backend or miner failure report an Error */
    io.fail(`idle-maintenance scan failed: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

// Spawned as a program; imported by the scan-child spec. `process.argv[1]` is
// the program path only in the first case.
/* v8 ignore start -- this entry runs only inside the spawned child process, which the in-process coverage lane cannot instrument; program.spec.ts spawns it */
if (process.argv[1] !== undefined && import.meta.filename === process.argv[1]) {
  void main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
/* v8 ignore stop */
