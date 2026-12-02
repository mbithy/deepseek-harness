/**
 * Incremental repetition miner over persisted Sessions (`ctx.repetitionMiner`).
 *
 * The miner is a read-only analysis of Session logs: it appends no session
 * event and mutates no composition, and its only durable writes are the
 * `repetition_miner` storage records that make the next run incremental. The
 * configured `source` chooses the repeated unit: the human request paired with
 * the tool calls that answered it (`user-request`, the default), or contiguous
 * tool calls inside a turn (`tool-sequence`). Each run mines the events after
 * every Session's watermark, folds what it finds into accumulated records, then
 * advances the watermarks, so no event is mined twice unless a `full` run
 * re-derives the tables from zero.
 * @module @deepseek-ai/dsh-repetition-miner
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { readColdSessionLog } from '@deepseek-ai/dsh-session-query'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-working-directory'
import { failureRateOf, observeSession, prefixPatternIds, readableKey } from './mine.ts'
import type { MinedWindow } from './mine.ts'
import {
  applyRequestOccurrence,
  clusterRequests,
  compareShapeEviction,
  compareShapeRecency,
  createRequestAccumulator,
  observeRequests,
  toRequestAccumulator,
  toRequestShapeRecord,
} from './request.ts'
import type { RequestShapeAccumulator } from './request.ts'
import { patternScore } from './score.ts'
import { repetitionMinerDomain } from './spec.ts'
import type {
  MineRequest,
  MineResult,
  PatternClass,
  PatternPage,
  PatternQuery,
  PatternRecord,
  PatternSource,
  PatternStep,
  RefusedSession,
  RequestPatternRecord,
  RequestShapeRecord,
  RunRecord,
  ToolSequencePatternRecord,
  ToolSequenceRule,
  WatermarkRecord,
} from './types.ts'
import type { RequestCluster } from './request.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Incremental repetition miner over persisted Sessions. */
    repetitionMiner: RepetitionMinerService
  }
}

/** Occurrence references one pattern record keeps. */
const EVIDENCE_LIMIT = 5

/** Occurrences a request or window needs before it is a repetition worth recording. */
const MIN_OCCURRENCES = 2

/** Default cap on accumulated records; the whole table is resident while the domain is open. */
const DEFAULT_MAX_PATTERNS = 20000

/** Default cap on the distinct entries one Session may add to the running table. */
const DEFAULT_MAX_WINDOWS_PER_SESSION = 50000

/**
 * Configuration for the repetition miner.
 *
 * `source` selects the repeated unit. A stored record is resident memory for as
 * long as the domain is open, so the accumulated table is capped. A full scan
 * that would exceed the cap evicts records before writing, and the run reports
 * how many it evicted. The entries a scan accumulates are also bounded per
 * Session, because one long Session can otherwise add an unbounded number of
 * distinct entries to the running table before any of them is stored.
 */
export interface Config {
  /**
   * Repeated unit to mine: `user-request` (the default) mines the human prompt
   * and pairs it with the tool calls that answered it; `tool-sequence` mines
   * contiguous tool calls inside a turn.
   */
  source?: PatternSource
  /**
   * Maximum accumulated records; omission defaults to 20000. Under
   * `tool-sequence` this caps stored patterns; under `user-request` it caps the
   * request shapes the clusters derive from, so clusters never outnumber them.
   */
  maxPatterns?: number
  /**
   * Eviction order once the table would exceed {@link Config.maxPatterns}.
   * `true` (the default) evicts the lowest-scoring records, `note` before
   * anything else; `false` evicts the least recently seen records, for a
   * deployment that would rather retain current work than the highest rank.
   */
  pruneLowestScore?: boolean
  /**
   * Maximum distinct entries one Session may add to the running table; omission
   * defaults to 50000. A Session that produces more is mined only up to the cap:
   * its further unseen entries are dropped and the run reports the count in
   * `droppedWindows`, so one pathological log cannot grow the scan without
   * bound.
   */
  maxWindowsPerSession?: number
}

/** The domain tables the miner writes. */
interface MinerTables {
  readonly watermarks: KvTable<string, WatermarkRecord>
  readonly patterns: KvTable<string, ToolSequencePatternRecord>
  readonly requests: KvTable<string, RequestShapeRecord>
  readonly clusters: KvTable<string, RequestPatternRecord>
  readonly runs: KvTable<string, RunRecord>
}

/** Mutable accumulation of one tool-sequence pattern during one run. */
interface ToolPatternAccumulator {
  readonly id: string
  readonly class: PatternClass
  readonly rule: ToolSequenceRule
  readonly ambiguity?: 'rules' | undefined
  readonly steps: PatternStep[]
  occurrences: number
  readonly sessions: SessionId[]
  turns: number
  firstSeen: number
  lastSeen: number
  failedOccurrences: number
  attributedOccurrences: number
  readonly evidence: { sessionId: SessionId; seq: number; turn: number }[]
  /** Session of the last occurrence folded in, so distinct turns are counted once each. */
  turnSession?: SessionId | undefined
  /** Turn of the last occurrence folded in, alongside {@link ToolPatternAccumulator.turnSession}. */
  turn?: number | undefined
}

/** One stored Session selected for mining. */
interface SelectedSession {
  /** Stored header from the persistence listing. */
  readonly header: SessionHeader
}

/** What one mining branch contributes to the run record. */
interface MiningSummary {
  /** Events mined by this run. */
  readonly eventsScanned: number
  /** Patterns created by this run. */
  readonly newPatterns: number
  /** Existing patterns this run added occurrences to. */
  readonly updatedPatterns: number
  /** Records this run evicted to keep the accumulated table at the cap. */
  readonly prunedPatterns: number
  /** Sessions this run could not read. */
  readonly refused: readonly RefusedSession[]
  /** Occurrences this run dropped because one Session hit its entry cap. */
  readonly droppedWindows: number
}

/**
 * Resolve a request bound, rejecting a value the miner cannot honor.
 * @param limit - caller-supplied bound, or undefined for no bound.
 * @param subject - request field the bound belongs to, for the diagnostic.
 * @returns the validated bound, or undefined.
 * @throws {TypeError} when the bound is not a positive safe integer.
 */
function resolveLimit(limit: number | undefined, subject: string): number | undefined {
  if (limit === undefined) return undefined
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError(`repetition-miner: ${subject} must be a positive safe integer, got ${String(limit)}`)
  }
  return limit
}

/** Describe a per-Session read refusal without losing an unfamiliar thrown value. */
function describeRefusal(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The Session's effective working directory: the header's, moved by every recorded directory change. */
function effectiveCwd(header: SessionHeader, events: readonly SessionEvent[]): string | undefined {
  let cwd = header.cwd
  for (const event of events) {
    if (event.type === 'workspace-root/change' || event.type === 'working-directory/change') cwd = event.data.cwd
  }
  return cwd
}

/**
 * The turn a subagent child Session's inherited cut falls inside.
 *
 * A seeded child log is cut inside the parent turn that delegated to it, so the
 * child's first owned events continue that turn; the last `turn/start` before
 * the cut names it.
 *
 * @param events - the child Session's events, inherited prefix included.
 * @param cut - exact inherited event count.
 * @returns the open turn number, or undefined when the prefix records no turn.
 */
function openTurnBefore(events: readonly SessionEvent[], cut: number): number | undefined {
  let open: number | undefined
  for (const event of events.slice(0, cut)) {
    if (event.type === 'turn/start') open = event.data.turn
  }
  return open
}

/** Project one accumulated tool-sequence pattern onto its stored record. */
function toToolRecord(accumulator: ToolPatternAccumulator): ToolSequencePatternRecord {
  const failureRate = failureRateOf(accumulator.failedOccurrences, accumulator.attributedOccurrences)
  return {
    source: 'tool-sequence',
    id: accumulator.id,
    key: readableKey(accumulator.steps),
    class: accumulator.class,
    rule: accumulator.rule,
    ...accumulator.ambiguity === undefined ? {} : { ambiguity: accumulator.ambiguity },
    steps: [...accumulator.steps],
    occurrences: accumulator.occurrences,
    score: patternScore({
      class: accumulator.class,
      steps: accumulator.steps.length,
      occurrences: accumulator.occurrences,
      sessions: accumulator.sessions.length,
      failureRate,
    }),
    sessions: [...accumulator.sessions],
    turns: accumulator.turns,
    firstSeen: accumulator.firstSeen,
    lastSeen: accumulator.lastSeen,
    failedOccurrences: accumulator.failedOccurrences,
    attributedOccurrences: accumulator.attributedOccurrences,
    ...failureRate === undefined ? {} : { failureRate },
    evidence: accumulator.evidence.map(entry => ({ ...entry })),
  }
}

/** Copy one stored tool-sequence pattern into a mutable accumulator for the next run. */
function toToolAccumulator(record: ToolSequencePatternRecord): ToolPatternAccumulator {
  return {
    id: record.id,
    class: record.class,
    rule: record.rule,
    ...record.ambiguity === undefined ? {} : { ambiguity: record.ambiguity },
    steps: [...record.steps],
    occurrences: record.occurrences,
    sessions: [...record.sessions],
    turns: record.turns,
    firstSeen: record.firstSeen,
    lastSeen: record.lastSeen,
    failedOccurrences: record.failedOccurrences,
    attributedOccurrences: record.attributedOccurrences,
    evidence: record.evidence.map(entry => ({ ...entry })),
  }
}

/** Create the accumulator for a tool-sequence pattern seen for the first time. */
function createToolAccumulator(window: MinedWindow): ToolPatternAccumulator {
  return {
    id: window.id,
    class: window.class,
    rule: window.rule,
    ...window.ambiguity === undefined ? {} : { ambiguity: window.ambiguity },
    steps: [...window.steps],
    occurrences: 0,
    sessions: [],
    turns: 0,
    firstSeen: window.firstTime,
    lastSeen: window.lastTime,
    failedOccurrences: 0,
    attributedOccurrences: 0,
    evidence: [],
  }
}

/**
 * Fold one tool-sequence occurrence into its pattern.
 *
 * A turn is counted once per Session, so the occurrence contributes to `turns`
 * only when it is the first one seen for its `(Session, turn)` pair. Windows of
 * one Session arrive grouped by turn in call order, so comparing against the
 * last folded occurrence counts distinct turns without a per-Session turn map
 * that would be as large as the Session's window set.
 *
 * @param accumulator - the pattern the occurrence belongs to.
 * @param window - the occurrence to fold in.
 */
function applyWindow(accumulator: ToolPatternAccumulator, window: MinedWindow): void {
  accumulator.occurrences += 1
  if (!accumulator.sessions.includes(window.sessionId)) accumulator.sessions.push(window.sessionId)
  if (window.firstTime < accumulator.firstSeen) accumulator.firstSeen = window.firstTime
  if (window.lastTime > accumulator.lastSeen) accumulator.lastSeen = window.lastTime
  /* v8 ignore next -- a validated stored log closes every turn, so a mined window always carries its outcome */
  if (window.outcome !== undefined) {
    accumulator.attributedOccurrences += 1
    if (window.outcome === 'failed') accumulator.failedOccurrences += 1
  }
  if (accumulator.evidence.length < EVIDENCE_LIMIT) {
    accumulator.evidence.push({ sessionId: window.sessionId, seq: window.seq, turn: window.turn })
  }
  if (accumulator.turnSession !== window.sessionId || accumulator.turn !== window.turn) {
    accumulator.turns += 1
    accumulator.turnSession = window.sessionId
    accumulator.turn = window.turn
  }
}

/** Order patterns by estimated payoff, then the evidence behind the score. */
function comparePatterns(left: PatternRecord, right: PatternRecord): number {
  return right.score - left.score
    || right.occurrences - left.occurrences
    || right.sessions.length - left.sessions.length
    || right.lastSeen - left.lastSeen
    || left.id.localeCompare(right.id)
}

/** Rank a class for eviction: a note goes before any script, tool, or skill. */
function evictionRank(klass: PatternClass): number {
  return klass === 'note' ? 0 : 1
}

/** Eviction order when score pruning is on: notes first, then the lowest score. */
function compareLowestScore(left: PatternRecord, right: PatternRecord): number {
  return evictionRank(left.class) - evictionRank(right.class)
    || left.score - right.score
    || left.id.localeCompare(right.id)
}

/** Eviction order when score pruning is off: the least recently seen record goes first. */
function compareLeastRecent(left: PatternRecord, right: PatternRecord): number {
  return left.lastSeen - right.lastSeen || left.id.localeCompare(right.id)
}

/**
 * Ids of candidate patterns that are a strict prefix of another candidate.
 *
 * The longer window carries the information; storing every prefix of it only
 * inflates the table, which is resident memory for as long as the domain is
 * open.
 *
 * @param candidates - the patterns that would be stored by this run.
 * @returns ids to drop from the table, possibly repeated.
 */
function suppressedPrefixIds(candidates: ReadonlyMap<string, ToolSequencePatternRecord>): string[] {
  const suppressed: string[] = []
  for (const record of candidates.values()) {
    for (const prefix of prefixPatternIds(record.steps)) {
      if (candidates.has(prefix)) suppressed.push(prefix)
    }
  }
  return suppressed
}

/**
 * Incremental miner for repeated work in persisted Sessions.
 *
 * Every run reads the selected stored logs through `ctx.sessionPersistence`,
 * mines only the events after each Session's watermark, and accumulates them in
 * the `repetition_miner` domain. Under `user-request` (the default) a human
 * prompt becomes a normalised request shape, its turn's tool calls become the
 * handling, and near-identical shapes derive into clusters. Under
 * `tool-sequence` contiguous runs of `tool/call` inside a turn become patterns.
 *
 * A record is stored once it repeats, because one occurrence is not yet a
 * repetition. A tool-sequence window that is a strict prefix of a longer stored
 * window is not stored, because the longer window carries the information. The
 * accumulated table is capped at {@link Config.maxPatterns}, and a run that
 * would exceed it evicts records before writing. Those records are resident
 * memory for as long as the domain is open, so the cap bounds the service, not
 * only the disk. Accumulated records are written before the watermarks advance,
 * so a failed write leaves the watermarks behind the log rather than ahead of
 * it; a `full` run re-derives the tables from zero and repairs any residue.
 * Queries rank by estimated payoff (`score`) rather than raw frequency.
 *
 * A run holds one Session at a time: each stored log is decoded, folded into the
 * accumulators entry by entry, and released before the next log is decoded, so
 * peak memory follows the largest single Session plus the accumulated records
 * rather than the whole corpus.
 *
 * Runs are serialized: a second `mine` call starts after the first settles, so
 * two callers cannot mine the same events twice.
 */
export default class RepetitionMinerService extends Service {
  /** Persistence supplies the stored logs; storage supplies the durable domain. */
  static inject = ['sessionPersistence', 'storageDomain']

  static Config: z<Config> = z.object({
    source: z.union([z.const('user-request'), z.const('tool-sequence')]).default('user-request'),
    maxPatterns: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_PATTERNS),
    pruneLowestScore: z.boolean().default(true),
    maxWindowsPerSession: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_WINDOWS_PER_SESSION),
  })

  private tables?: MinerTables

  private queue: Promise<void> = Promise.resolve()

  /** Repeated unit this deployment mines. */
  private readonly source: PatternSource

  /** Cap on accumulated records, after schemastery filled the default. */
  private readonly maxPatterns: number

  /** Whether an over-cap table evicts by score rather than by recency. */
  private readonly pruneLowestScore: boolean

  /** Cap on the distinct entries one Session may add to the running table. */
  private readonly maxWindowsPerSession: number

  /**
   * @param ctx - context carrying the mounted `sessionPersistence` and `storageDomain` services.
   * @param config - source, table cap, eviction order, and per-Session entry cap, with schemastery defaults filled.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'repetitionMiner')
    // Schemastery validates and fills the defaults before constructing the service.
    const resolved = config as Required<Config>
    this.source = resolved.source
    this.maxPatterns = resolved.maxPatterns
    this.pruneLowestScore = resolved.pruneLowestScore
    this.maxWindowsPerSession = resolved.maxWindowsPerSession
  }

  /** Open the `repetition_miner` domain and keep its handles for the service lifetime. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(repetitionMinerDomain)
    this.ctx.effect(() => () => domain.close(), 'repetitionMiner.domainClose')
    this.tables = {
      watermarks: domain.table('watermarks'),
      patterns: domain.table('patterns'),
      requests: domain.table('requests'),
      clusters: domain.table('clusters'),
      runs: domain.table('runs'),
    }
  }

  /**
   * Mine the selected Sessions.
   *
   * The default run mines only the events after each Session's watermark, so a
   * second run over an unchanged corpus mines nothing. A record is recorded
   * only after it repeats, so a sequence or request seen once is not a pattern
   * yet and, because its events are then behind the watermark, a recurrence in
   * a later run starts a fresh count under `tool-sequence`; request shapes keep
   * accumulating. A `full` run ignores and replaces the accumulated tables and
   * re-mines every selected Session from zero; it refuses a partial selection
   * because re-deriving from a subset would drop the records of every Session
   * the request left out. Whichever kind of run, the accumulated table never
   * grows past {@link Config.maxPatterns}: a run that would exceed it evicts
   * records before writing and reports the count in `prunedPatterns`. A single
   * Session contributes at most {@link Config.maxWindowsPerSession} unseen
   * entries to the running table; the rest are dropped and counted in
   * `droppedWindows`.
   *
   * @param request - selection, bound, and whether to re-derive from zero.
   * @returns the run record and what it covered.
   * @throws {TypeError} for an invalid bound, or for `full` combined with a partial selection.
   */
  async mine(request: MineRequest = {}): Promise<MineResult> {
    const run = this.queue.then(() => this.mineOnce(request))
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Query the accumulated patterns of the configured source.
   * @param request - class, occurrence and Session floors, and an optional page bound.
   * @returns the matching patterns ordered by score, plus the total before the bound.
   * @throws {TypeError} when `limit` is not a positive safe integer.
   */
  // oxlint-disable-next-line typescript/require-await -- reads come from memory; the method stays async for callers.
  async patterns(request: PatternQuery = {}): Promise<PatternPage> {
    const limit = resolveLimit(request.limit, 'limit')
    const table = this.requireTables()
    const records: readonly PatternRecord[] = this.source === 'user-request'
      ? [...table.clusters.entries()].map(([, record]) => record)
      : [...table.patterns.entries()].map(([, record]) => record)
    const matched = records
      .filter(record => request.klass === undefined || record.class === request.klass)
      .filter(record => request.minOccurrences === undefined || record.occurrences >= request.minOccurrences)
      .filter(record => request.minSessions === undefined || record.sessions.length >= request.minSessions)
      .toSorted(comparePatterns)
    return {
      total: matched.length,
      patterns: limit === undefined ? matched : matched.slice(0, limit),
    }
  }

  /**
   * List the most recent mining runs.
   * @param limit - how many runs to return, newest first.
   * @returns the run records, newest start first.
   * @throws {TypeError} when `limit` is not a positive safe integer.
   */
  // oxlint-disable-next-line typescript/require-await -- reads come from memory; the method stays async for callers.
  async runs(limit: number): Promise<RunRecord[]> {
    const bound = resolveLimit(limit, 'limit')
    /* v8 ignore next -- resolveLimit only returns undefined for an omitted bound, and limit is required here */
    if (bound === undefined) throw new TypeError('repetition-miner: runs requires a limit')
    return [...this.requireTables().runs.entries()]
      .map(([id, record]) => ({ id, record }))
      .toSorted((left, right) => right.record.startedAt - left.record.startedAt || right.id.localeCompare(left.id))
      .slice(0, bound)
      .map(entry => entry.record)
  }

  /** One mining run, executed under the caller's queue slot. */
  private async mineOnce(request: MineRequest): Promise<MineResult> {
    const limit = resolveLimit(request.limit, 'limit')
    const full = request.full === true
    if (full && (limit !== undefined || request.sessionIds !== undefined)) {
      throw new TypeError(
        'repetition-miner: full re-derives the pattern table from every Session, so it cannot be combined with limit or sessionIds',
      )
    }
    const tables = this.requireTables()
    const startedAt = Date.now()
    const selected = await this.selectSessions(request)
    const summary = this.source === 'user-request'
      ? await this.mineRequests(tables, selected, full)
      : await this.mineToolSequences(tables, selected, full)
    const finishedAt = Date.now()
    const sessionsScanned = selected.length - summary.refused.length
    const runId = `run_${randomUUID()}`
    await tables.runs.put(runId, {
      startedAt,
      finishedAt,
      source: this.source,
      sessionsScanned,
      eventsScanned: summary.eventsScanned,
      newPatterns: summary.newPatterns,
      updatedPatterns: summary.updatedPatterns,
      prunedPatterns: summary.prunedPatterns,
    })
    return {
      full,
      source: this.source,
      runId,
      startedAt,
      finishedAt,
      sessionsScanned,
      eventsScanned: summary.eventsScanned,
      newPatterns: summary.newPatterns,
      updatedPatterns: summary.updatedPatterns,
      prunedPatterns: summary.prunedPatterns,
      refused: summary.refused,
      droppedWindows: summary.droppedWindows,
    }
  }

  /**
   * The `tool-sequence` branch: mine per-turn n-gram windows after each watermark.
   * @param tables - the open domain tables.
   * @param selected - the Sessions to read.
   * @param full - whether to re-derive from zero.
   * @returns what the branch contributed to the run record.
   */
  private async mineToolSequences(
    tables: MinerTables,
    selected: readonly SelectedSession[],
    full: boolean,
  ): Promise<MiningSummary> {
    const accumulators = new Map<string, ToolPatternAccumulator>()
    if (!full) {
      for (const [id, record] of tables.patterns.entries()) accumulators.set(id, toToolAccumulator(record))
    }
    const created = new Set<string>()
    const touched = new Set<string>()
    const advanced = new Map<string, WatermarkRecord>()
    const refused: RefusedSession[] = []
    let eventsScanned = 0
    let droppedWindows = 0

    for (const entry of selected) {
      const sessionId = entry.header.id
      try {
        // The decoded log, its windows, and this Session's own counters live for one iteration only;
        // only the accumulators survive it, so the scan never holds two Sessions' events at once.
        const cold = await readColdSessionLog(this.ctx.sessionPersistence, sessionId)
        const events = cold.header.origin === 'subagent'
          ? cold.events.slice(cold.inheritedEventCount)
          : cold.events
        const cwd = effectiveCwd(cold.header, events)
        const watermark = this.watermarkSeq(tables, sessionId, full)
        let contributed = 0
        const observed = observeSession(cold.header.id, events, cwd, watermark, (window) => {
          const existing = accumulators.get(window.id)
          if (existing !== undefined) {
            if (!created.has(window.id)) touched.add(window.id)
            applyWindow(existing, window)
            return
          }
          // A Session's unseen windows are its own addition to the running table, so they are the
          // ones the per-Session cap bounds; a window another Session already contributed costs nothing.
          if (contributed >= this.maxWindowsPerSession) {
            droppedWindows += 1
            return
          }
          const accumulator = createToolAccumulator(window)
          accumulators.set(window.id, accumulator)
          created.add(window.id)
          contributed += 1
          applyWindow(accumulator, window)
        })
        eventsScanned += observed.scanned
        if (observed.maxSeq > watermark) {
          advanced.set(String(sessionId), { seq: observed.maxSeq, minedAt: Date.now(), source: 'tool-sequence' })
        }
      } catch (error: unknown) {
        refused.push({ sessionId: String(sessionId), reason: describeRefusal(error) })
      }
    }

    // A sequence counts as a pattern once it repeats: a window seen only once has no repetition to
    // record, so it is not stored and its events stay behind the advanced watermark.
    const candidates = new Map<string, ToolSequencePatternRecord>()
    for (const [id, accumulator] of accumulators) {
      if (accumulator.occurrences >= MIN_OCCURRENCES) candidates.set(id, toToolRecord(accumulator))
    }
    for (const id of suppressedPrefixIds(candidates)) candidates.delete(id)
    const prunedPatterns = this.enforceToolCap(candidates)
    const survivingIds = new Set(candidates.keys())
    const newPatterns = [...created].filter(id => survivingIds.has(id)).length
    const updatedPatterns = [...touched].filter(id => survivingIds.has(id)).length
    for (const id of [...created, ...touched]) {
      if (!survivingIds.has(id)) continue
      const record = candidates.get(id)
      /* v8 ignore next -- surviving ids come from the candidate map, so its lookup always finds the record */
      if (record !== undefined) await tables.patterns.put(id, record)
    }
    // A full run drops every pattern it did not re-derive; any run drops the prefixes it suppressed
    // and the records the cap evicted.
    const removed = [...tables.patterns.keys()].filter(id => !survivingIds.has(id))
    if (removed.length > 0) await tables.patterns.deleteMany(removed)
    for (const [id, watermark] of advanced) await tables.watermarks.put(id, watermark)
    return { eventsScanned, newPatterns, updatedPatterns, prunedPatterns, refused, droppedWindows }
  }

  /**
   * The `user-request` branch: accumulate request shapes after each watermark,
   * then derive and store their clusters.
   * @param tables - the open domain tables.
   * @param selected - the Sessions to read.
   * @param full - whether to re-derive from zero.
   * @returns what the branch contributed to the run record.
   */
  private async mineRequests(
    tables: MinerTables,
    selected: readonly SelectedSession[],
    full: boolean,
  ): Promise<MiningSummary> {
    const accumulators = new Map<string, RequestShapeAccumulator>()
    if (!full) {
      for (const [id, record] of tables.requests.entries()) accumulators.set(id, toRequestAccumulator(record))
    }
    const created = new Set<string>()
    const touched = new Set<string>()
    const advanced = new Map<string, WatermarkRecord>()
    const refused: RefusedSession[] = []
    let eventsScanned = 0
    let droppedWindows = 0

    for (const entry of selected) {
      const sessionId = entry.header.id
      try {
        const cold = await readColdSessionLog(this.ctx.sessionPersistence, sessionId)
        const events = cold.header.origin === 'subagent'
          ? cold.events.slice(cold.inheritedEventCount)
          : cold.events
        const cwd = effectiveCwd(cold.header, events)
        // A child Session's cut can fall inside the inherited turn, so the turn it already has open is restored.
        const inheritedTurn = cold.header.origin === 'subagent'
          ? openTurnBefore(cold.events, cold.inheritedEventCount)
          : undefined
        const watermark = this.watermarkSeq(tables, sessionId, full)
        let contributed = 0
        const observed = observeRequests(cold.header.id, events, cwd, watermark, (occurrence) => {
          const existing = accumulators.get(occurrence.id)
          if (existing !== undefined) {
            touched.add(occurrence.id)
            applyRequestOccurrence(existing, occurrence)
            return
          }
          if (contributed >= this.maxWindowsPerSession) {
            droppedWindows += 1
            return
          }
          const accumulator = createRequestAccumulator(occurrence)
          accumulators.set(occurrence.id, accumulator)
          created.add(occurrence.id)
          touched.add(occurrence.id)
          contributed += 1
          applyRequestOccurrence(accumulator, occurrence)
        }, inheritedTurn)
        eventsScanned += observed.scanned
        if (observed.maxSeq > watermark) {
          advanced.set(String(sessionId), { seq: observed.maxSeq, minedAt: Date.now(), source: 'user-request' })
        }
      } catch (error: unknown) {
        refused.push({ sessionId: String(sessionId), reason: describeRefusal(error) })
      }
    }

    // The cap bounds the accumulated request shapes, which is what a run adds to memory; clusters
    // derive from what survives, so they can never outnumber the cap.
    const evictedShapes = this.enforceShapeCap(accumulators)
    for (const id of evictedShapes) touched.delete(id)
    for (const id of touched) {
      const accumulator = accumulators.get(id)
      /* v8 ignore next -- every touched id is still accumulated, because evicted ids leave the touched set */
      if (accumulator === undefined) continue
      await tables.requests.put(id, toRequestShapeRecord(accumulator))
    }
    // A full run drops every shape it did not re-derive; any run drops the shapes the cap evicted.
    const removedShapes = [...tables.requests.keys()].filter(id => !accumulators.has(id))
    if (removedShapes.length > 0) await tables.requests.deleteMany(removedShapes)

    const previous = new Set(tables.clusters.keys())
    const candidates = new Map<string, RequestCluster>()
    for (const cluster of clusterRequests([...accumulators.values()].map(toRequestShapeRecord))) {
      if (cluster.record.occurrences >= MIN_OCCURRENCES) candidates.set(cluster.record.id, cluster)
    }
    let newPatterns = 0
    let updatedPatterns = 0
    for (const [id, cluster] of candidates) {
      const stored = previous.has(id)
      // A full run re-derives every record; otherwise only a changed cluster is rewritten.
      const changed = full || !stored || cluster.memberIds.some(member => touched.has(member))
      // An eviction changes the clusters around it, so every surviving record is rewritten once.
      if (!changed && removedShapes.length === 0) continue
      await tables.clusters.put(id, cluster.record)
      if (full) newPatterns += 1
      else if (!stored) newPatterns += 1
      else if (changed) updatedPatterns += 1
    }
    const removedClusters = [...tables.clusters.keys()].filter(id => !candidates.has(id))
    if (removedClusters.length > 0) await tables.clusters.deleteMany(removedClusters)
    for (const [id, watermark] of advanced) await tables.watermarks.put(id, watermark)
    return { eventsScanned, newPatterns, updatedPatterns, prunedPatterns: evictedShapes.length, refused, droppedWindows }
  }

  /**
   * Evict tool-sequence patterns until the candidate table fits the cap.
   * @param candidates - records that would be written, mutated in place.
   * @returns how many records were evicted.
   */
  private enforceToolCap(candidates: Map<string, ToolSequencePatternRecord>): number {
    const excess = candidates.size - this.maxPatterns
    if (excess <= 0) return 0
    const evicted = [...candidates.values()]
      .toSorted(this.pruneLowestScore ? compareLowestScore : compareLeastRecent)
      .slice(0, excess)
    for (const record of evicted) candidates.delete(record.id)
    return evicted.length
  }

  /**
   * Evict request shapes until the accumulator table fits the cap.
   * @param accumulators - the shapes that would be stored, mutated in place.
   * @returns ids of the evicted shapes.
   */
  private enforceShapeCap(accumulators: Map<string, RequestShapeAccumulator>): string[] {
    const excess = accumulators.size - this.maxPatterns
    if (excess <= 0) return []
    const evicted = [...accumulators.values()]
      .toSorted(this.pruneLowestScore ? compareShapeEviction : compareShapeRecency)
      .slice(0, excess)
    for (const accumulator of evicted) accumulators.delete(accumulator.id)
    return evicted.map(accumulator => accumulator.id)
  }

  /** The watermark this run may start after, or -1 when the stored one belongs to another source. */
  private watermarkSeq(tables: MinerTables, sessionId: SessionId, full: boolean): number {
    if (full) return -1
    const stored = tables.watermarks.get(String(sessionId))
    if (stored === undefined) return -1
    const source = stored.source ?? 'tool-sequence'
    return source === this.source ? stored.seq : -1
  }

  /** Resolve the request's Session selection, newest created first. */
  private async selectSessions(request: MineRequest): Promise<SelectedSession[]> {
    const includeSubagents = request.includeSubagents === true
    const wanted = request.sessionIds === undefined
      ? undefined
      : new Set(request.sessionIds.map(String))
    const limit = resolveLimit(request.limit, 'limit')
    const selected = (await this.ctx.sessionPersistence.list())
      .filter(snapshot => includeSubagents || snapshot.header.origin !== 'subagent')
      .filter(snapshot => wanted === undefined || wanted.has(String(snapshot.header.id)))
      .map(snapshot => ({ header: snapshot.header }))
      .toSorted((left, right) => right.header.createdAt - left.header.createdAt || left.header.id.localeCompare(right.header.id))
    return limit === undefined ? selected : selected.slice(0, limit)
  }

  /** The open domain tables, or a loud failure when the domain did not open. */
  private requireTables(): MinerTables {
    /* v8 ignore next -- Service.init assigns the tables before the service becomes injectable */
    if (this.tables === undefined) throw new Error('repetition miner is not initialized')
    return this.tables
  }
}
