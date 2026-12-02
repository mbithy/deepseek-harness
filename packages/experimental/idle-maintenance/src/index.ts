/**
 * Scheduler-driven idle maintenance pass (`ctx.idleMaintenance`).
 *
 * A pass runs only while the agent that owns it is idle, and it first compares
 * the current persistence listing against a persisted watermark. When the
 * corpus holds too little new material it stops there, having read no log and
 * spawned nothing. Otherwise it spawns the repetition miner as a child process,
 * validates the bounded summary the child prints, compares that summary with
 * the digest the last successful pass stored, and injects one bounded notice
 * when something changed. The pass reports; it creates and modifies no
 * artifact.
 * @module @deepseek-ai/dsh-idle-maintenance
 */

import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { runScanChild } from './child.ts'
import { diffGatedPatterns } from './diff.ts'
import type { DigestChanges } from './diff.ts'
import { maintenanceNoticeSummary, renderMaintenanceNotice } from './notice.ts'
import { DIGEST_KEY, idleMaintenanceDomain, PASS_HISTORY_LIMIT, WATERMARK_KEY } from './spec.ts'
import type { DigestRecord, PassRecord, WatermarkRecord } from './types.ts'
import { materialOf, measureNewMaterial } from './watermark.ts'

export type * from './types.ts'
export { FAILURE_RATE_ALERT } from './diff.ts'
export type { DigestChanges } from './diff.ts'
export { GATED_ROW_LIMIT, PROMOTION_MIN_OCCURRENCES, PROMOTION_MIN_SESSIONS } from './protocol.ts'
export { NOTICE_ROW_LIMIT, NOTICE_TEXT_MAX_CHARS } from './notice.ts'
export { PASS_HISTORY_LIMIT } from './spec.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'idle-maintenance': { kind: 'idle-maintenance' } & ContextFormed
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Scheduler-driven idle maintenance pass over the persisted corpus. */
    idleMaintenance: IdleMaintenanceService
  }
}

/** Interval between automatic passes applied when the deployment states none. */
const DEFAULT_INTERVAL_MS = 900_000

/** New events a pass needs before it spawns a scan; the affordability floor. */
const DEFAULT_MIN_NEW_EVENTS = 200

/** Wall clock one child scan may consume before it is terminated. */
const DEFAULT_MAX_WALL_CLOCK_MS = 120_000

/** The child program, resolved beside the emitting entry: `lib/types/scan-child.js` for the published bundle. */
const DEFAULT_SCAN_ENTRY = fileURLToPath(new URL('./types/scan-child.js', import.meta.url))

/**
 * Configuration for the idle maintenance pass.
 *
 * The pass is off by default: an experimental capability must be selected
 * explicitly. Turning it on requires the three deployment values the pass
 * cannot infer — the agent that owns it, and the roots its child process reads
 * and writes — so a half-configured pass fails at load instead of silently
 * idling.
 */
export interface Config {
  /** Whether the interval timer runs passes; defaults to `false`. */
  enabled?: boolean
  /** Interval between automatic passes in milliseconds; defaults to 900000. */
  intervalMs?: number
  /**
   * Stored events a pass needs before it scans; defaults to 200. A pass whose
   * corpus holds fewer new events stops after the listing, so quiet periods
   * cost nothing.
   */
  minNewEvents?: number
  /**
   * Wall clock one child scan may consume before the provider terminates it;
   * defaults to 120000. A pass that exceeds it is reported as failed.
   */
  maxWallClockMs?: number
  /**
   * Session id of the agent that owns the pass. Its live `Agent.status` is the
   * idle predicate, and it receives the change notice. Required when
   * {@link Config.enabled} is true.
   */
  agent?: string
  /**
   * Directory the JSONL persistence backend stores Sessions under; the child
   * mounts that backend over it. Required when {@link Config.enabled} is true.
   */
  sessionsRoot?: string
  /**
   * Directory the JSON storage backend holds the miner's domain under; the
   * child mounts that backend over it. Required when {@link Config.enabled} is true.
   */
  storageRoot?: string
  /**
   * Complete child argument vector, replacing the default
   * `[node, <package>/lib/types/scan-child.js]`; the pass appends
   * `--sessions-root` and `--storage-root`. Omit to run the packaged child, and
   * set it only for a deployment whose backends need a different child program
   * that prints the same summary.
   */
  scanArgv?: string[]
}

/** The domain tables one pass reads and writes. */
interface MaintenanceTables {
  readonly watermark: KvTable<string, WatermarkRecord>
  readonly digest: KvTable<string, DigestRecord>
  readonly passes: KvTable<string, PassRecord>
}

/** Deployment values a pass needs; every one is required to run it at all. */
interface PassSettings {
  readonly agent: SessionIdType
  readonly sessionsRoot: string
  readonly storageRoot: string
  readonly scanArgv: readonly string[]
}

/** Describe an unfamiliar thrown value without losing its message. */
function describeThrown(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Resolve one read bound.
 * @param limit - caller-supplied bound.
 * @returns the validated bound.
 * @throws {TypeError} when the bound is not a positive safe integer.
 */
function resolveLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError(`idle-maintenance: limit must be a positive safe integer, got ${String(limit)}`)
  }
  return limit
}

/**
 * The idle maintenance pass.
 *
 * One `runPass` call is one pass: it serializes on the service, so two callers
 * cannot scan the same corpus twice. A pass reaches the child only when the
 * owner is idle and the corpus holds new material past the watermark — at least
 * `minNewEvents` where the backend reports exact event counts — and it advances
 * the watermark only after the child produced a summary that satisfies the
 * protocol. A failed pass therefore retries on the next interval with the same
 * watermark. The pass never creates or modifies an artifact: its only durable
 * writes are its own `idle_maintenance` records and the notice it injects into
 * the owner's next step.
 */
export default class IdleMaintenanceService extends Service {
  /** The roster supplies the idle predicate; persistence the free change signal; storage the records; subprocess the child. */
  static inject = ['agents', 'sessionPersistence', 'storageDomain', 'subprocess']

  static Config: z<Config> = z.object({
    enabled: z.boolean().default(false),
    intervalMs: z.number().step(1).min(1_000).max(86_400_000).default(DEFAULT_INTERVAL_MS),
    minNewEvents: z.number().step(1).min(1).max(10_000_000).default(DEFAULT_MIN_NEW_EVENTS),
    maxWallClockMs: z.number().step(1).min(1).max(3_600_000).default(DEFAULT_MAX_WALL_CLOCK_MS),
    agent: z.string().default(''),
    sessionsRoot: z.string().default(''),
    storageRoot: z.string().default(''),
    scanArgv: z.array(z.string()).default([]),
  })

  private tables?: MaintenanceTables

  private queue: Promise<void> = Promise.resolve()

  /** Whether the interval timer runs passes. */
  private readonly enabled: boolean

  /** Interval between automatic passes in milliseconds. */
  private readonly intervalMs: number

  /** New stored events a pass needs before it spawns a scan. */
  private readonly minNewEvents: number

  /** Wall clock one child scan may consume. */
  private readonly maxWallClockMs: number

  /** Configured deployment values, before validation. */
  private readonly configured: Config

  /**
   * @param ctx - context carrying the agent roster, persistence, storage domain, and subprocess provider.
   * @param config - enablement, cadence, material floor, wall clock, and the deployment values a pass needs.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'idleMaintenance')
    // Schemastery validates and fills the defaults before constructing the service.
    const resolved = config as Required<Config>
    this.enabled = resolved.enabled
    this.intervalMs = resolved.intervalMs
    this.minNewEvents = resolved.minNewEvents
    this.maxWallClockMs = resolved.maxWallClockMs
    this.configured = config
  }

  /** Open the `idle_maintenance` domain and start the interval when the pass is enabled. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(idleMaintenanceDomain)
    this.ctx.effect(() => () => domain.close(), 'idleMaintenance.domainClose')
    this.tables = {
      watermark: domain.table('watermark'),
      digest: domain.table('digest'),
      passes: domain.table('passes'),
    }
    if (!this.enabled) return
    // A pass that cannot name its owner or its roots must fail at load rather
    // than fail on every interval.
    this.settings()
    this.ctx.effect(() => {
      const timer = setInterval(() => {
        void this.runPass().catch((error: unknown) => {
          this.ctx.logger.warn(`idle-maintenance: automatic pass failed: ${describeThrown(error)}`)
        })
      }, this.intervalMs)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'idleMaintenance.interval')
  }

  /**
   * Run one pass now.
   *
   * Serialized on the service: a second call starts after the first settles, so
   * two callers cannot scan the same corpus twice. The idle predicate, the
   * material floor, and the wall clock apply exactly as they do for an
   * automatic pass; this method is the manual trigger, so it runs whether or
   * not the interval is enabled.
   *
   * @returns the pass record as stored in the bounded history.
   * @throws when the deployment did not configure the values a pass needs.
   */
  async runPass(): Promise<PassRecord> {
    const settings = this.settings()
    const run = this.queue.then(() => this.passOnce(settings))
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Read the stored pass history, newest start first.
   * @param limit - how many records to return.
   * @returns up to `limit` pass records.
   * @throws {TypeError} when `limit` is not a positive safe integer.
   */
  // oxlint-disable-next-line typescript/require-await -- reads come from memory; the method stays async for callers.
  async history(limit: number): Promise<PassRecord[]> {
    const bound = resolveLimit(limit)
    return [...this.requireTables().passes.entries()]
      .map(([, record]) => record)
      .toSorted((left, right) => right.startedAt - left.startedAt || right.id.localeCompare(left.id))
      .slice(0, bound)
  }

  /** One pass, executed under the caller's queue slot. */
  private async passOnce(settings: PassSettings): Promise<PassRecord> {
    const startedAt = Date.now()
    const owner = this.ctx.agents.get(settings.agent)
    if (owner === undefined) {
      return this.record(startedAt, { outcome: 'skipped', skipReason: 'agent-unknown' })
    }
    if (owner.status !== 'idle') {
      return this.record(startedAt, { outcome: 'skipped', skipReason: 'agent-busy' })
    }

    const tables = this.requireTables()
    const current = materialOf(await this.ctx.sessionPersistence.list())
    const measured = measureNewMaterial(tables.watermark.get(WATERMARK_KEY)?.sessions ?? {}, current)
    if (!measured.unmeasured && measured.events === 0) {
      return this.record(startedAt, { outcome: 'skipped', skipReason: 'no-new-events', newEvents: 0 })
    }
    if (!measured.unmeasured && measured.events < this.minNewEvents) {
      return this.record(startedAt, {
        outcome: 'skipped',
        skipReason: 'below-min-new-events',
        newEvents: measured.events,
      })
    }

    const scan = await runScanChild(this.ctx.subprocess, {
      argv: [...settings.scanArgv, '--sessions-root', settings.sessionsRoot, '--storage-root', settings.storageRoot],
      cwd: process.cwd(),
      timeoutMs: this.maxWallClockMs,
    })
    if (scan.kind === 'failed') {
      this.ctx.logger.warn(`idle-maintenance: pass failed: ${scan.failure}`)
      return this.record(startedAt, {
        outcome: 'failed',
        newEvents: measured.events,
        ...measured.unmeasured ? { unmeasuredMaterial: true } : {},
        failure: scan.failure,
      })
    }

    const changes = diffGatedPatterns(tables.digest.get(DIGEST_KEY)?.rows ?? [], scan.summary.gated.rows)
    const changed = changes.newPatterns.length > 0 || changes.failureCrossings.length > 0
    const finishedAt = Date.now()
    const id = `pass_${randomUUID()}`
    // The scan result is the pass's durable outcome: record it before the
    // notice, so a delivery failure can never look like a scan failure.
    await tables.watermark.put(WATERMARK_KEY, { sessions: Object.fromEntries(current), scannedAt: finishedAt })
    await tables.digest.put(DIGEST_KEY, {
      passId: id,
      finishedAt,
      truncated: scan.summary.gated.truncated,
      rows: scan.summary.gated.rows,
    })
    const notified = changed && this.notify(owner, changes)
    return this.record(startedAt, {
      outcome: changed ? 'reported' : 'unchanged',
      newEvents: measured.events,
      ...measured.unmeasured ? { unmeasuredMaterial: true } : {},
      scan: scan.summary.run,
      refused: scan.summary.refused,
      newPatterns: changes.newPatterns.length,
      failureCrossings: changes.failureCrossings.length,
      ...changed ? { notified } : {},
    })
  }

  /**
   * Deliver one bounded change notice to the owner's next step.
   *
   * `Agent.inject` is the same non-waking context channel the Schedule plugin
   * uses for its change notices: it joins the next model step instead of
   * opening a turn, so an idle pass spends no tokens. A delivery failure is
   * logged and reported in the pass record; it does not undo the scan.
   *
   * @param owner - the idle agent that owns the pass.
   * @param changes - new and newly failing patterns.
   * @returns whether the notice joined the owner's next step.
   */
  private notify(owner: Agent, changes: DigestChanges): boolean {
    try {
      owner.inject(createUserMessage({
        content: [{ type: 'text', text: renderMaintenanceNotice(changes) }],
        source: { kind: 'idle-maintenance', form: 'notice', summary: maintenanceNoticeSummary(changes) },
      }))
      return true
    } catch (error: unknown) {
      this.ctx.logger.warn(`idle-maintenance: could not deliver the notice to agent "${owner.id}": ${describeThrown(error)}`)
      return false
    }
  }

  /** Store one pass record, then keep the history bounded. */
  private async record(startedAt: number, fields: Omit<PassRecord, 'id' | 'startedAt' | 'finishedAt'>): Promise<PassRecord> {
    const tables = this.requireTables()
    const record: PassRecord = { id: `pass_${randomUUID()}`, startedAt, finishedAt: Date.now(), ...fields }
    await tables.passes.put(record.id, record)
    const retained = [...tables.passes.entries()]
      .map(([key, stored]) => ({ key, record: stored }))
      .toSorted((left, right) => right.record.startedAt - left.record.startedAt || right.key.localeCompare(left.key))
    // The record just written is the newest by construction, so a clock tie or
    // an id ordering can never evict it; it takes the first retained slot.
    const stale = retained
      .filter(entry => entry.key !== record.id)
      .slice(PASS_HISTORY_LIMIT - 1)
      .map(entry => entry.key)
    if (stale.length > 0) await tables.passes.deleteMany(stale)
    return record
  }

  /** Resolve the deployment values a pass needs, failing loud on the first absent one. */
  private settings(): PassSettings {
    /* v8 ignore next -- the plugin schema fills every deployment value with a string before construction */
    const missing = (['agent', 'sessionsRoot', 'storageRoot'] as const).filter(field => (this.configured[field] ?? '').length === 0)
    if (missing.length > 0) {
      throw new Error(
        `idle-maintenance: a pass requires ${missing.join(', ')}; set ${missing.length === 1 ? 'it' : 'them'} in the plugin config`,
      )
    }
    return {
      /* v8 ignore next -- the plugin schema fills this value before construction */
      agent: SessionId(this.configured.agent ?? ''),
      /* v8 ignore next -- the plugin schema fills this value before construction */
      sessionsRoot: this.configured.sessionsRoot ?? '',
      /* v8 ignore next -- the plugin schema fills this value before construction */
      storageRoot: this.configured.storageRoot ?? '',
      scanArgv: this.configured.scanArgv !== undefined && this.configured.scanArgv.length > 0
        ? this.configured.scanArgv
        : [process.execPath, DEFAULT_SCAN_ENTRY],
    }
  }

  /** The open domain tables, or a loud failure when the domain did not open. */
  private requireTables(): MaintenanceTables {
    /* v8 ignore next -- Service.init assigns the tables before the service becomes injectable */
    if (this.tables === undefined) throw new Error('idle-maintenance is not initialized')
    return this.tables
  }
}
