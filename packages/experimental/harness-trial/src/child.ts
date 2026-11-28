/**
 * One child `dsh` run and one world check. Both spawn through the subprocess
 * seam with an exact argument vector, so neither the task instruction nor the
 * verifier command is ever interpreted by a host shell.
 * @module @deepseek-ai/dsh-harness-trial/child
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { SubprocessHandle, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import type { HarnessTask } from '@deepseek-ai/dsh-harness-suite'

/** Input to {@link runChild}. */
export interface ChildRunRequest {
  /** Executable and arguments; never shell-interpreted. */
  readonly argv: readonly string[]
  /** Working directory for the child. */
  readonly cwd: string
  /** Wall-clock deadline for the whole child run. */
  readonly timeoutMs: number
  /** Termination grace the subprocess provider may use after `terminate()`. */
  readonly graceMs: number
  /** In-memory cap applied to each collected stream. */
  readonly maxBytes: number
  /** Extra environment entries layered over the provider's scrubbed parent base. */
  readonly env?: Readonly<Record<string, string>>
  /** Cancels the whole run; the seam terminates the child when it fires. */
  readonly signal?: AbortSignal | undefined
}

/** Facts of one finished child run. */
export interface ChildRun {
  /** Exit code; null when the child failed to start or died from a signal. */
  readonly exitCode: number | null
  /** Collected stdout, possibly a bounded tail. */
  readonly stdout: string
  /** Collected stderr, possibly a bounded tail. */
  readonly stderr: string
  /** True when this run's own deadline expired and it was terminated. */
  readonly timedOut: boolean
}

/** Input to {@link verifyTask}. */
export interface VerifyRequest {
  /** Task whose verifier command decides the outcome. */
  readonly task: Pick<HarnessTask, 'verify' | 'timeoutMs'>
  /** Workspace the child ran in and the verifier runs in. */
  readonly workspaceDir: string
  /** File-effect policy for the verifier; a confined mode requires the sandbox seam. */
  readonly policy: SandboxExecutionPolicy
  /** In-memory cap applied to each collected stream. */
  readonly maxBytes: number
  /** Character cap on the returned evidence. */
  readonly maxEvidenceChars: number
  /** Termination grace the subprocess provider may use. */
  readonly graceMs: number
  /** Cancels the verifier; the seam terminates the child when it fires. */
  readonly signal?: AbortSignal | undefined
}

/** Outcome of one world check. */
export interface VerifyOutcome {
  /** True only when the verifier exited zero. */
  readonly passed: boolean
  /** Verifier exit code; null when it could not be spawned or died from a signal. */
  readonly exitCode: number | null
  /** Bounded combined output plus any harness diagnostic; never the verdict. */
  readonly evidence: string
}

/** Last `maxChars` characters of `text`, so a diagnostic tail survives the bound. */
function tail(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(text.length - maxChars)
}

/**
 * Join both collected streams and any spawn diagnostic into one evidence text.
 * @param stdout - collected stdout.
 * @param stderr - collected stderr.
 * @param diagnostic - harness-level failure text, when one applies.
 * @returns the combined text with non-empty members only.
 */
function joinEvidence(stdout: string, stderr: string, diagnostic?: string): string {
  return [diagnostic, stdout, stderr].filter((part): part is string => part !== undefined && part !== '').join('\n')
}

/**
 * Read one collected stream from its start after settlement.
 * @param handle - the settled child handle.
 * @param stream - which collected stream to read.
 * @returns the stream text, or an empty string when the stream was not collected.
 */
function collectedText(handle: SubprocessHandle, stream: 'stdout' | 'stderr'): string {
  return handle.collected[stream]?.readFrom(0).text ?? ''
}

/**
 * Spawn one child and collect its output under a deadline, terminating it on
 * expiry and waiting for the managed range so nothing outlives the call.
 * @param ctx - context providing the subprocess seam.
 * @param request - argv, cwd, deadline, byte cap, environment, and cancellation.
 * @returns the settled exit facts and collected output; a spawn failure is
 *   reported as `exitCode: null` with its diagnostic in `stderr`.
 */
export async function runChild(ctx: Context, request: ChildRunRequest): Promise<ChildRun> {
  let handle: SubprocessHandle
  try {
    handle = ctx.subprocess.spawn({
      argv: request.argv,
      cwd: request.cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: request.maxBytes },
        stderr: { maxBytes: request.maxBytes },
      },
      graceMs: request.graceMs,
      ...request.env === undefined ? {} : { env: { ...request.env } },
      ...request.signal === undefined ? {} : { signal: request.signal },
    })
  } catch (error) {
    return { exitCode: null, stdout: '', stderr: `HARNESS_CHILD_SPAWN_FAILED: ${String(error)}`, timedOut: false }
  }

  const deadline = { expired: false }
  const timer = setTimeout(() => {
    deadline.expired = true
    handle.terminate()
  }, request.timeoutMs)
  let outcome: SubprocessOutcome
  try {
    outcome = await handle.done
  } catch (error) {
    const stdout = collectedText(handle, 'stdout')
    const stderr = collectedText(handle, 'stderr')
    return {
      exitCode: null,
      stdout,
      stderr: joinEvidence('', stderr, `HARNESS_CHILD_SPAWN_FAILED: ${String(error)}`),
      timedOut: deadline.expired,
    }
  } finally {
    clearTimeout(timer)
  }
  try {
    await handle.waitForExit()
  } catch {
    // The provider can no longer observe the managed range; the exit facts are
    // already settled, so there is nothing left to wait for or recover.
  }
  const stdout = collectedText(handle, 'stdout')
  const stderr = collectedText(handle, 'stderr')
  return {
    exitCode: outcome.exitCode,
    stdout,
    stderr: deadline.expired ? joinEvidence('', stderr, `HARNESS_CHILD_TIMEOUT: exceeded ${String(request.timeoutMs)}ms`) : stderr,
    timedOut: deadline.expired,
  }
}

/**
 * Run one task's verifier in the workspace and decide the task by its exit code.
 *
 * `verify.argv` is spawned as an argument vector. The child's own text is
 * evidence and never an input to the verdict: a verifier that prints `PASS` and
 * exits 1 fails.
 * @param ctx - context providing the subprocess seam and, for a confined mode, the sandbox seam.
 * @param request - verifier argv, workspace, policy, bounds, and cancellation.
 * @returns the verdict, its exit code, and the bounded evidence tail.
 * @throws {@link HarnessError} `HARNESS_VERIFIER_MISSING` is never thrown: a
 *   verifier that cannot be spawned is returned as a failed outcome with that
 *   code in its evidence, so the trial continues and the task fails.
 */
export async function verifyTask(ctx: Context, request: VerifyRequest): Promise<VerifyOutcome> {
  let argv: readonly string[] = request.task.verify.argv
  const mode = request.policy.mode
  if (mode !== 'danger-full-access') {
    const sandbox = ctx.get('sandbox')
    if (sandbox === undefined) {
      return {
        passed: false,
        exitCode: null,
        evidence: `SANDBOX_UNAVAILABLE: verifier mode "${mode}" is requested but no sandbox provider is mounted`,
      }
    }
    try {
      argv = (await sandbox.confine(argv, { ...request.policy, mode }, request.signal)).argv
    } catch (error) {
      return {
        passed: false,
        exitCode: null,
        evidence: `SANDBOX_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  const run = await runChild(ctx, {
    argv,
    cwd: request.workspaceDir,
    timeoutMs: request.task.timeoutMs,
    graceMs: request.graceMs,
    maxBytes: request.maxBytes,
    signal: request.signal,
  })
  const combined = joinEvidence(run.stdout, run.stderr)
  if (run.exitCode === null) {
    return {
      passed: false,
      exitCode: null,
      evidence: tail(joinEvidence(combined, 'HARNESS_VERIFIER_MISSING: the verifier could not be spawned'), request.maxEvidenceChars),
    }
  }
  return { passed: run.exitCode === 0, exitCode: run.exitCode, evidence: tail(combined, request.maxEvidenceChars) }
}
