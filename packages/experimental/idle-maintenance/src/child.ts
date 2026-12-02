/**
 * One out-of-process scan: spawn the miner program through the subprocess seam,
 * bound it by wall clock and collected-output size, and read back a validated
 * summary. The decoded Session logs live in the child, so the Host never pays
 * the scan's peak memory.
 * @module @deepseek-ai/dsh-idle-maintenance/child
 */

import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { scanSummarySchema } from './protocol.ts'
import type { ScanSummary } from './types.ts'

/** In-memory cap on the child's stdout; a summary beyond it fails validation. */
export const CHILD_STDOUT_MAX_BYTES = 1_048_576

/** In-memory cap on the child's stderr, which only supplies a failure tail. */
export const CHILD_STDERR_MAX_BYTES = 65_536

/** Termination grace the subprocess provider may use after the deadline terminates the child. */
export const CHILD_GRACE_MS = 2_000

/** Longest failure text one pass stores and logs. */
export const FAILURE_TEXT_MAX_CHARS = 500

/** One requested child scan. */
export interface ScanChildRequest {
  /** Complete child argument vector; never shell-interpreted. */
  readonly argv: readonly string[]
  /** Working directory for the child. */
  readonly cwd: string
  /** Wall-clock deadline after which the child is terminated. */
  readonly timeoutMs: number
}

/** What one child scan produced. */
export type ScanChildOutcome =
  | {
    /** The child exited zero and printed a summary that satisfies the protocol. */
    readonly kind: 'scanned'
    /** The validated summary. */
    readonly summary: ScanSummary
  }
  | {
    /** The scan did not produce a usable summary; nothing may be trusted. */
    readonly kind: 'failed'
    /** Bounded diagnostic naming what failed. */
    readonly failure: string
  }

/** Describe an unfamiliar thrown value without losing its message. */
function describeThrown(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Last `maxChars` characters of `text`, so a diagnostic tail survives the bound. */
function tail(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(text.length - maxChars)
}

/** First `maxChars` characters of `text`, so a failure's own account survives the bound. */
function head(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`
}

/** Read one collected stream from its start after settlement. */
function collectedText(handle: SubprocessHandle, stream: 'stdout' | 'stderr'): string {
  return handle.collected[stream]?.readFrom(0).text ?? ''
}

/** Bound on the failure account, before the stream tails. */
const FAILURE_DETAIL_CHARS = 240

/** Bound on each collected stream inside a failure text. */
const FAILURE_STREAM_CHARS = 120

/**
 * Assemble the failure text for a child that exited without a summary.
 *
 * The account stays at the head so a reader always sees what failed; each
 * collected stream contributes a bounded tail, where a process's own final
 * diagnostic sits.
 *
 * @param detail - what the run observed.
 * @param stdout - collected stdout, possibly a bounded tail.
 * @param stderr - collected stderr, possibly a bounded tail.
 * @returns one bounded diagnostic.
 */
function failureText(detail: string, stdout: string, stderr: string): string {
  const parts = [head(detail, FAILURE_DETAIL_CHARS)]
  if (stdout.trim().length > 0) parts.push(`stdout: ${tail(stdout.trim(), FAILURE_STREAM_CHARS)}`)
  if (stderr.trim().length > 0) parts.push(`stderr: ${tail(stderr.trim(), FAILURE_STREAM_CHARS)}`)
  return head(parts.join(' | '), FAILURE_TEXT_MAX_CHARS)
}

/**
 * Run one scan child to completion, terminate it on the deadline, and validate
 * its summary.
 *
 * The handle's exit facts decide the outcome, never the child's own text: a
 * child that prints a plausible summary and exits non-zero is a failure. A
 * spawn refusal, an unparsable summary, a protocol violation, and a deadline
 * expiry are all reported as `failed`, so the caller never advances its
 * watermark on a run it cannot trust.
 *
 * @param subprocess - the mounted subprocess provider.
 * @param request - child argv, directory, and wall-clock deadline.
 * @returns the validated summary, or the bounded failure that replaced it.
 */
export async function runScanChild(
  subprocess: SubprocessRuntime,
  request: ScanChildRequest,
): Promise<ScanChildOutcome> {
  let handle: SubprocessHandle
  try {
    handle = subprocess.spawn({
      argv: request.argv,
      cwd: request.cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: CHILD_STDOUT_MAX_BYTES },
        stderr: { maxBytes: CHILD_STDERR_MAX_BYTES },
      },
      graceMs: CHILD_GRACE_MS,
    })
  } catch (error: unknown) {
    return { kind: 'failed', failure: failureText(`the scan child could not be spawned: ${describeThrown(error)}`, '', '') }
  }

  const deadline = { expired: false }
  const timer = setTimeout(() => {
    deadline.expired = true
    handle.terminate()
  }, request.timeoutMs)
  let exitCode: number | null
  try {
    exitCode = (await handle.done).exitCode
  } catch (error: unknown) {
    return { kind: 'failed', failure: failureText(`the scan child failed: ${describeThrown(error)}`, collectedText(handle, 'stdout'), collectedText(handle, 'stderr')) }
  } finally {
    clearTimeout(timer)
  }
  try {
    await handle.waitForExit()
  } catch {
    // The provider can no longer observe its managed range; the exit facts have
    // already settled, so there is nothing left to wait for or recover.
  }

  const stdout = collectedText(handle, 'stdout')
  const stderr = collectedText(handle, 'stderr')
  if (deadline.expired) {
    return {
      kind: 'failed',
      failure: failureText(`the scan child exceeded ${String(request.timeoutMs)}ms and was terminated`, stdout, stderr),
    }
  }
  if (exitCode !== 0) {
    const detail = exitCode === null
      ? 'the scan child reported no exit code'
      : `the scan child exited with code ${String(exitCode)}`
    return { kind: 'failed', failure: failureText(detail, stdout, stderr) }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch (error: unknown) {
    return { kind: 'failed', failure: failureText(`the scan child printed no JSON summary: ${describeThrown(error)}`, stdout, stderr) }
  }
  const summary = scanSummarySchema.safeParse(parsed)
  if (!summary.success) {
    return { kind: 'failed', failure: failureText(`the scan child printed an invalid summary: ${summary.error.message}`, stdout, stderr) }
  }
  return { kind: 'scanned', summary: summary.data }
}
