/**
 * The scratch-root transport overlay and the child argument vector. The
 * transport overlay is applied after the revision overlay because a later
 * `--patch` wins for the same row: that ordering is the tamper guard which keeps
 * a candidate from redirecting the child's session and storage roots.
 * @module @deepseek-ai/dsh-harness-trial/transport
 */

import { stringify as stringifyYaml } from 'yaml'
import { mergeConfig } from './overlay.ts'
import type { ResolvedEntry } from './types.ts'

/** Row whose `root` holds the child's session log tree. */
const SESSION_ROOT_ROW = 'session-persistence-jsonl'

/** Row whose `root` holds the child's non-session storage tree. */
const STORAGE_ROOT_ROW = 'storage-json'

/** Input to {@link trialArgv}. */
export interface TrialArgvRequest {
  /**
   * `dsh` launcher program, or the resolved launcher argument prefix (a source
   * launch runs the CLI entry through Node, so it carries more than one token).
   */
  readonly dshBin: string | readonly string[]
  /** Profile the child boots. */
  readonly profile: string
  /** Absolute path of the revision overlay. */
  readonly revisionPath: string
  /** Absolute path of the transport overlay. */
  readonly transportPath: string
  /** Task instruction handed to the child. */
  readonly instruction: string
}

/**
 * Resolve the patch entry of one row, keeping any other resolved config field so
 * the child's isolation override does not silently drop a configured value.
 * @param trialDir - absolute trial directory holding the scratch roots.
 * @param rowId - row whose `root` is redirected.
 * @param subdirectory - scratch subdirectory under `trialDir`.
 * @param base - resolved composition entries, when the caller has them.
 * @returns the patch entry for that row.
 */
function rootRow(
  trialDir: string,
  rowId: string,
  subdirectory: string,
  base: readonly ResolvedEntry[],
): Record<string, unknown> {
  const root = `${trialDir.replaceAll('\\', '/')}/${subdirectory}`
  const resolved = base.find(entry => entry.id === rowId)
  return { id: rowId, config: mergeConfig(resolved?.config ?? {}, { root }) }
}

/**
 * Emit the transport overlay: the two rows whose `root` decides where the child
 * writes sessions and non-session storage, both pointed at the trial's scratch
 * directory.
 * @param trialDir - absolute trial directory owned by this trial.
 * @param base - resolved composition entries, so other configured fields survive.
 * @returns the transport patch-list YAML.
 */
export function emitTransportYaml(trialDir: string, base: readonly ResolvedEntry[] = []): string {
  return stringifyYaml([
    rootRow(trialDir, SESSION_ROOT_ROW, 'sessions', base),
    rootRow(trialDir, STORAGE_ROOT_ROW, 'storages', base),
  ], { lineWidth: 0 })
}

/**
 * Build the child argument vector for one task.
 *
 * The transport overlay is passed SECOND and both overlays precede the app's own
 * flags: the `dsh` launcher stops parsing at the first token it does not own, so
 * `--json` before `--patch` would hand the overlays to the headless app, which
 * rejects them. `--patch` accepts repetition and the later overlay wins for the
 * same row, so the revision/transport order — not a formatting detail — is what
 * prevents a candidate that patches the session or storage rows from redirecting
 * the child's roots.
 * @param request - launcher, profile, overlay paths, and instruction.
 * @returns the child `argv`, never shell-interpreted.
 */
export function trialArgv(request: TrialArgvRequest): string[] {
  const launcher = typeof request.dshBin === 'string' ? [request.dshBin] : request.dshBin
  return [
    ...launcher,
    '--profile', request.profile,
    '--patch', request.revisionPath,
    '--patch', request.transportPath,
    '--json',
    request.instruction,
  ]
}
