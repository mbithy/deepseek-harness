/**
 * Lifecycle store for induced artifacts (`ctx.candidateStore`).
 *
 * The store owns what happens to a candidate after someone else authors it:
 * a draft body on disk that no skill loader scans, a recorded measurement, an
 * activation into a skills directory the `skill-filesystem` provider scans, and
 * the stale, archived, deleted, and recalled transitions that follow. It never
 * writes an artifact body of its own and never decides that an artifact is good:
 * promotion needs a qualifying trial result or a recorded human approval, and a
 * recalled candidate has to be measured again before it can return to the
 * catalog.
 * @module @deepseek-ai/dsh-candidate-store
 */

import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-fs'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import {
  bodyPathOf,
  EVIDENCE_FILE,
  evidenceFileContent,
  skillFileContent,
  skillPathOf,
  withTrailingNewline,
} from './artifact.ts'
import type { EvidenceFile } from './artifact.ts'
import { describeEnvironmentDiff, diffEnvironment } from './environment.ts'
import { candidateStoreDomain } from './spec.ts'
import type {
  CandidateEnvironment,
  CandidateEvidence,
  CandidateMeasurement,
  CandidateQuery,
  CandidateRecord,
  CurrentEnvironment,
  MeasurementInput,
  PromotionReason,
  ProposeRequest,
  RecallRecord,
  SweepFailure,
  SweepRecord,
  SweepRequest,
  SweepResult,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Lifecycle store for induced artifacts. */
    candidateStore: CandidateStoreService
  }
}

/** Milliseconds in one age day. */
const DAY_MS = 24 * 60 * 60 * 1000

/** Default days without use before an active candidate is stale. */
const DEFAULT_STALE_AFTER_DAYS = 30

/** Default days without use before an archived candidate may be deleted. */
const DEFAULT_DELETE_AFTER_DAYS = 365

/**
 * Stable failure classes this package reports. A tool consumer surfaces the
 * code; a programmatic caller routes on it and never parses the message.
 */
export type CandidateStoreErrorCode =
  | 'CANDIDATE_INVALID_ARGUMENT'
  | 'CANDIDATE_NOT_FOUND'
  | 'CANDIDATE_STATE'
  | 'CANDIDATE_CLASS_UNSUPPORTED'
  | 'CANDIDATE_NAME_IN_USE'
  | 'CANDIDATE_UNMEASURED'
  | 'CANDIDATE_MEASUREMENT_REGRESSED'
  | 'CANDIDATE_APPROVAL_MISSING'
  | 'CANDIDATE_DRAFT_FAILED'
  | 'CANDIDATE_ACTIVATION_FAILED'
  | 'CANDIDATE_BODY_UNAVAILABLE'
  | 'CANDIDATE_RECALL_FAILED'

/** A coded candidate-store failure whose `code` is one closed taxonomy member. */
export class CandidateStoreError extends HarnessError {
  declare readonly code: CandidateStoreErrorCode

  // The base stores the value; this signature narrows its open string code.
  // oxlint-disable-next-line typescript/no-useless-constructor
  constructor(message: string, code: CandidateStoreErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

/**
 * Configuration for the candidate store.
 *
 * The body root and the active skills directory are deployment choices, not
 * defaults: the store must write drafts where no loader scans them and activate
 * into the directory a `skill-filesystem` provider is configured with. The two
 * ages bound the automatic retirement, and `activeProjectRoots` is the
 * deployment's declaration of which projects are currently in use, because the
 * store cannot infer that from a directory.
 */
export interface Config {
  /**
   * Absolute root for draft bodies and evidence, one directory per candidate.
   * Required: a missing root would silently place drafts in the process
   * directory.
   */
  root: string
  /**
   * Absolute skills directory a `skill-filesystem` provider scans. An active
   * candidate is written as `<name>/SKILL.md` here. Required: activation without
   * a scanned directory would make the artifact invisible while claiming it is
   * in the catalog.
   */
  activeSkillsDir: string
  /** Days without use before an active candidate is marked stale; defaults to 30. */
  staleAfterDays?: number
  /** Days without use before an archived candidate is eligible for deletion; defaults to 365. */
  deleteAfterDays?: number
  /**
   * Absolute project roots the deployment currently uses. Only a candidate of
   * an active project is swept from active to stale to archived; a candidate
   * whose project is not listed is left in place. Omitted means no project is
   * active.
   */
  activeProjectRoots?: string[]
  /**
   * Tool versions this deployment currently runs, by tool name. Merged over the
   * versions a proposal recorded; a recall diffs the recorded versions against
   * this map and reports every drift.
   */
  toolVersions?: Record<string, string>
}

/** The domain tables the store writes. */
interface StoreTables {
  readonly candidates: KvTable<string, CandidateRecord>
  readonly sweeps: KvTable<string, SweepRecord>
  readonly recalls: KvTable<string, RecallRecord>
}

/** Compose one argument failure. */
function invalidArgument(message: string): CandidateStoreError {
  return new CandidateStoreError(`candidate-store: ${message}`, 'CANDIDATE_INVALID_ARGUMENT')
}

/** Describe a thrown value without losing an unfamiliar error. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Require a non-empty string. */
function requireText(value: string, subject: string): string {
  if (value.trim().length === 0) throw invalidArgument(`${subject} must be a non-empty string`)
  return value
}

/** Require a valid skill name. */
function requireName(value: string): string {
  const name = requireText(value, 'name')
  if (!isSkillName(name)) throw invalidArgument(`name "${name}" must be a lowercase hyphenated skill name`)
  return name
}

/** Require a score in `[0, 1]`. */
function requireScore(value: number, subject: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw invalidArgument(`${subject} must be a number from 0 to 1`)
  }
  return value
}

/** Validate and copy a tool-version map. */
function parseToolVersions(value: Readonly<Record<string, string>>, subject: string): Record<string, string> {
  const versions: Record<string, string> = {}
  for (const [name, version] of Object.entries(value)) versions[name] = requireText(version, `${subject}.${name}`)
  return versions
}

/** Validate and copy the caller's evidence. */
function parseEvidence(value: CandidateEvidence): CandidateEvidence {
  if (!Number.isSafeInteger(value.occurrences) || value.occurrences < 1) {
    throw invalidArgument('evidence.occurrences must be a positive integer')
  }
  if (value.sessions.length === 0) throw invalidArgument('evidence.sessions must name at least one Session')
  const toolVersions = value.toolVersions === undefined ? undefined : parseToolVersions(value.toolVersions, 'evidence.toolVersions')
  const note = value.note === undefined ? undefined : requireText(value.note, 'evidence.note')
  return {
    occurrences: value.occurrences,
    sessions: value.sessions.map(session => requireText(session, 'evidence.sessions[]')),
    commandShapes: value.commandShapes.map(shape => requireText(shape, 'evidence.commandShapes[]')),
    ...toolVersions === undefined ? {} : { toolVersions },
    ...note === undefined ? {} : { note },
  }
}

/** Validate and copy a caller-supplied current environment. */
function parseCurrentEnvironment(value: CurrentEnvironment): CurrentEnvironment {
  const projectRoot = value.projectRoot === null ? null : requireText(value.projectRoot, 'current.projectRoot')
  if (projectRoot !== null && !isAbsolute(projectRoot)) throw invalidArgument('current.projectRoot must be absolute')
  return {
    projectRoot,
    commandShapes: value.commandShapes.map(shape => requireText(shape, 'current.commandShapes[]')),
    toolVersions: parseToolVersions(value.toolVersions, 'current.toolVersions'),
  }
}

/** Stamp one attached measurement with the store's clock. */
function parseMeasurement(value: MeasurementInput, now: number): CandidateMeasurement {
  if (value.kind === 'trial') {
    return {
      kind: value.kind,
      trialId: requireText(value.trialId, 'measurement.trialId'),
      suiteId: requireText(value.suiteId, 'measurement.suiteId'),
      revisionId: requireText(value.revisionId, 'measurement.revisionId'),
      baselineScore: requireScore(value.baselineScore, 'measurement.baselineScore'),
      candidateScore: requireScore(value.candidateScore, 'measurement.candidateScore'),
      measuredAt: now,
    }
  }
  const note = value.note === undefined ? undefined : requireText(value.note, 'measurement.note')
  return {
    kind: value.kind,
    approvedBy: requireText(value.approvedBy, 'measurement.approvedBy'),
    ...note === undefined ? {} : { note },
    approvedAt: now,
  }
}

/** Resolve one optional positive list bound. */
function resolveLimit(limit: number | undefined, subject: string): number | undefined {
  if (limit === undefined) return undefined
  if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError(`candidate-store: ${subject} must be a positive safe integer, got ${String(limit)}`)
  return limit
}

/**
 * Order two records by recency, most recent first.
 *
 * The durable `sequence` decides, never the timestamps and never the id: one
 * sweep stamps every candidate it archives with the same `now`, so time cannot
 * order two transitions of the same run. A record written before the field
 * existed has no sequence and orders behind every sequenced record — it was
 * last written by the version 1 code, before any sequenced transition — and two
 * such records fall back to their last write time and then their id so the
 * order stays total.
 * @param left - first record to compare.
 * @param right - second record to compare.
 * @returns a negative number when `left` is more recent, positive when `right` is.
 */
function newestFirst(left: CandidateRecord, right: CandidateRecord): number {
  const bySequence = (right.sequence ?? -1) - (left.sequence ?? -1)
  if (bySequence !== 0) return bySequence
  return right.updatedAt - left.updatedAt || right.id.localeCompare(left.id)
}

/** Refuse a promotion the attached measurement does not support. */
function assertQualifies(record: CandidateRecord, reason: PromotionReason): void {
  const measurement = record.measurement
  if (measurement === undefined) {
    throw new CandidateStoreError(
      `candidate "${record.id}" has no measurement: promotion needs a trial result or a recorded human approval`,
      'CANDIDATE_UNMEASURED',
    )
  }
  if (reason === 'measured') {
    if (measurement.kind !== 'trial') {
      throw new CandidateStoreError(
        `candidate "${record.id}" has no trial result; a human approval does not satisfy a measured promotion`,
        'CANDIDATE_UNMEASURED',
      )
    }
    if (measurement.candidateScore < measurement.baselineScore) {
      throw new CandidateStoreError(
        `candidate "${record.id}" scored ${String(measurement.candidateScore)} against a baseline of ${String(measurement.baselineScore)}`,
        'CANDIDATE_MEASUREMENT_REGRESSED',
      )
    }
    return
  }
  if (measurement.kind !== 'human-approval') {
    throw new CandidateStoreError(
      `candidate "${record.id}" has no recorded human approval; a trial result does not satisfy a human-approved promotion`,
      'CANDIDATE_APPROVAL_MISSING',
    )
  }
}

/**
 * Lifecycle store for induced artifacts.
 *
 * A candidate is proposed with a caller-supplied body and evidence; the body and
 * an `evidence.json` are written into their own directory under
 * {@link Config.root}, and a lifecycle record is stored in the `candidate_store`
 * domain. Nothing is visible to the model until `promote` writes
 * `<name>/SKILL.md` into {@link Config.activeSkillsDir}, which is visible only
 * because a `skill-filesystem` provider scans that directory. `archive` removes
 * the file and keeps the body, and `recallRequest` proposes the archived body
 * again with an environment diff and without a measurement, so a recall cannot
 * skip revalidation.
 */
export default class CandidateStoreService extends Service {
  /** Storage supplies the durable records; `fs` owns every disk read and write. */
  static inject = ['storageDomain', 'fs']

  static Config: z<Config> = z.object({
    root: z.string().required(),
    activeSkillsDir: z.string().required(),
    staleAfterDays: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_STALE_AFTER_DAYS),
    deleteAfterDays: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_DELETE_AFTER_DAYS),
    activeProjectRoots: z.array(z.string()).default([]),
    toolVersions: z.dict(z.string()).default({}),
  })

  private tables?: StoreTables

  /** Absolute root for draft bodies and evidence. */
  private readonly bodyRoot: string

  /** Absolute skills directory activation writes into. */
  private readonly activeSkillsDir: string

  /** Days without use before an active candidate is stale. */
  private readonly staleAfterDays: number

  /** Days without use before an archived candidate is eligible for deletion. */
  private readonly deleteAfterDays: number

  /** Absolute project roots the deployment declares active. */
  private readonly activeProjectRoots: ReadonlySet<string>

  /** Tool versions this deployment currently runs. */
  private readonly toolVersions: Readonly<Record<string, string>>

  /**
   * Highest transition sequence this process has issued. Recovered from the
   * stored records on first use, so a restart continues above every record the
   * medium already holds instead of reusing a value.
   */
  private lastSequence?: number

  /**
   * @param ctx - context carrying the mounted `storageDomain` and `fs` services.
   * @param config - body root, active skills directory, ages, active projects, and current tool versions, with schemastery defaults filled.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'candidateStore')
    // Schemastery validates and fills the defaults before constructing the service.
    const resolved = config as Required<Config>
    this.bodyRoot = resolve(resolved.root)
    this.activeSkillsDir = resolve(resolved.activeSkillsDir)
    this.staleAfterDays = resolved.staleAfterDays
    this.deleteAfterDays = resolved.deleteAfterDays
    this.activeProjectRoots = new Set(resolved.activeProjectRoots.map(root => resolve(root)))
    this.toolVersions = { ...resolved.toolVersions }
  }

  /** Open the `candidate_store` domain and keep its handles for the service lifetime. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(candidateStoreDomain)
    this.ctx.effect(() => () => domain.close(), 'candidateStore.domainClose')
    this.tables = {
      candidates: domain.table('candidates'),
      sweeps: domain.table('sweeps'),
      recalls: domain.table('recalls'),
    }
  }

  /**
   * Propose a candidate from a caller-supplied body.
   *
   * The draft body and its `evidence.json` are written before the record, so a
   * failed write leaves no candidate behind. The record starts `proposed` and is
   * invisible to the model: it lives under {@link Config.root}, never in a
   * directory the skill loader scans.
   *
   * @param request - class, name, description, body, project root, and evidence.
   * @returns the stored candidate record.
   * @throws {CandidateStoreError} `CANDIDATE_INVALID_ARGUMENT` for a malformed
   * request, `CANDIDATE_DRAFT_FAILED` when a draft file cannot be written.
   */
  async propose(request: ProposeRequest): Promise<CandidateRecord> {
    const klass = request.klass
    const name = requireName(request.name)
    const description = requireText(request.description, 'description')
    const whenToUse = request.whenToUse === undefined ? undefined : requireText(request.whenToUse, 'whenToUse')
    const body = requireText(request.body, 'body')
    if (!isAbsolute(request.projectRoot)) throw invalidArgument('projectRoot must be absolute')
    const patternId = request.patternId === undefined ? undefined : requireText(request.patternId, 'patternId')
    const evidence = parseEvidence(request.evidence)
    const now = Date.now()
    const id = `candidate_${randomUUID()}`
    const environment: CandidateEnvironment = {
      projectRoot: resolve(request.projectRoot),
      commandShapes: [...evidence.commandShapes],
      toolVersions: { ...this.toolVersions, ...evidence.toolVersions ?? {} },
    }
    await this.writeDraft(id, body, {
      proposedAt: now,
      ...patternId === undefined ? {} : { patternId },
      klass,
      name,
      projectRoot: environment.projectRoot,
      environment,
      evidence,
    })
    const record: CandidateRecord = {
      id,
      ...patternId === undefined ? {} : { patternId },
      klass,
      name,
      description,
      ...whenToUse === undefined ? {} : { whenToUse },
      state: 'proposed',
      projectRoot: environment.projectRoot,
      bodyPath: bodyPathOf(id),
      evidence,
      environment,
      recallCount: 0,
      sequence: this.nextSequence(),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: now,
    }
    try {
      await this.requireTables().candidates.put(id, record)
    } catch (error) {
      await this.discardDraft(id)
      throw error
    }
    return record
  }

  /**
   * Attach a trial result or a human approval to a candidate.
   *
   * The record moves to `measured`. The measurement is stored as reported: a
   * trial that scored below its baseline is kept and refuses promotion later,
   * because hiding a bad result would defeat the gate. Attaching again replaces
   * the measurement; the store's clock stamps the attachment time.
   *
   * @param candidateId - candidate to measure.
   * @param measurement - trial result or human approval.
   * @returns the updated record.
   * @throws {CandidateStoreError} `CANDIDATE_NOT_FOUND` for an unknown id,
   * `CANDIDATE_STATE` when the candidate is already active,
   * `CANDIDATE_INVALID_ARGUMENT` for a malformed measurement.
   */
  async attachMeasurement(candidateId: string, measurement: MeasurementInput): Promise<CandidateRecord> {
    const record = this.requireRecord(candidateId)
    if (record.state !== 'proposed' && record.state !== 'measured') {
      throw new CandidateStoreError(
        `candidate "${record.id}" is ${record.state}; only a proposed or measured candidate can be measured`,
        'CANDIDATE_STATE',
      )
    }
    const now = Date.now()
    const stamped = parseMeasurement(measurement, now)
    const next: CandidateRecord = {
      ...record,
      measurement: stamped,
      state: 'measured',
      measuredAt: now,
      updatedAt: now,
      sequence: this.nextSequence(),
    }
    await this.requireTables().candidates.put(record.id, next)
    return next
  }

  /**
   * Promote a measured candidate into the active skills directory.
   *
   * Promotion refuses unless the attached measurement qualifies for the
   * requested reason: a trial whose score is not below its baseline, or a
   * recorded human approval. The `SKILL.md` is written before the record is
   * committed, so a failed write leaves the record unchanged; when an unrelated
   * file already occupies `<name>/SKILL.md`, or another active candidate holds
   * the name, the promotion is refused rather than overwriting it. A candidate
   * that is already active or stale is returned unchanged.
   *
   * @param candidateId - candidate to activate.
   * @param reason - which source allows activation.
   * @returns the active record.
   * @throws {CandidateStoreError} `CANDIDATE_UNMEASURED`,
   * `CANDIDATE_MEASUREMENT_REGRESSED`, `CANDIDATE_APPROVAL_MISSING`,
   * `CANDIDATE_CLASS_UNSUPPORTED`, `CANDIDATE_NAME_IN_USE`,
   * `CANDIDATE_STATE`, or `CANDIDATE_ACTIVATION_FAILED`.
   */
  async promote(candidateId: string, reason: PromotionReason): Promise<CandidateRecord> {
    const promotionReason = reason
    const record = this.requireRecord(candidateId)
    if (record.state === 'active' || record.state === 'stale') return record
    if (record.state === 'archived' || record.state === 'recalled') {
      throw new CandidateStoreError(
        `candidate "${record.id}" is ${record.state}; an archived candidate returns only through a recall`,
        'CANDIDATE_STATE',
      )
    }
    if (record.klass !== 'skill') {
      throw new CandidateStoreError(
        `candidate "${record.id}" is a ${record.klass}; this store activates only skill artifacts`,
        'CANDIDATE_CLASS_UNSUPPORTED',
      )
    }
    assertQualifies(record, promotionReason)
    const body = await this.readBodyOf(record)
    const content = skillFileContent(record, body)
    await this.assertNameAvailable(record, content)
    try {
      const target = await this.ctx.fs.resolve(join(this.activeSkillsDir, skillPathOf(record.name)))
      await this.ctx.fs.writeText(target, content)
    } catch (error) {
      throw new CandidateStoreError(
        `candidate "${record.id}" could not be written to ${skillPathOf(record.name)}: ${errorMessage(error)}`,
        'CANDIDATE_ACTIVATION_FAILED',
        { cause: error },
      )
    }
    const now = Date.now()
    const next: CandidateRecord = {
      ...record,
      state: 'active',
      promoteReason: promotionReason,
      activatedAt: now,
      updatedAt: now,
      sequence: this.nextSequence(),
    }
    try {
      await this.requireTables().candidates.put(record.id, next)
    } catch (error) {
      try {
        await this.removeActiveSkill(record.name)
      } catch (cleanupError) {
        // The record still says measured, so the leftover file is reported for
        // an operator rather than silently claimed as rolled back.
        this.ctx.logger.warn(`candidate-store: could not remove ${skillPathOf(record.name)} after a failed commit: ${errorMessage(cleanupError)}`)
      }
      throw error
    }
    return next
  }

  /**
   * Record that a candidate was just used, moving a stale candidate back to active.
   *
   * The store cannot observe a skill load itself; the consumer that loads the
   * artifact calls this so the age-based sweep measures use rather than age. A
   * candidate outside `active` or `stale` cannot be used.
   *
   * @param candidateId - candidate that was used.
   * @throws {CandidateStoreError} `CANDIDATE_NOT_FOUND` for an unknown id, or `CANDIDATE_STATE` when the candidate is not in the catalog.
   */
  async touch(candidateId: string): Promise<void> {
    const record = this.requireRecord(candidateId)
    if (record.state !== 'active' && record.state !== 'stale') {
      throw new CandidateStoreError(
        `candidate "${record.id}" is ${record.state}; only an active or stale candidate records use`,
        'CANDIDATE_STATE',
      )
    }
    const now = Date.now()
    await this.requireTables().candidates.put(record.id, {
      ...record,
      state: 'active',
      lastUsedAt: now,
      updatedAt: now,
      sequence: this.nextSequence(),
    })
  }

  /**
   * Run one retirement sweep.
   *
   * An active candidate of an active project whose `lastUsedAt` is older than
   * {@link Config.staleAfterDays} becomes stale; a stale candidate past the same
   * age is archived, which removes its `SKILL.md` and keeps its body and
   * evidence. Two sweeps separate the flag from the removal so the stale state
   * is observable and a person can react between them. Deletion happens only
   * for an archived candidate older than {@link Config.deleteAfterDays} whose
   * project is not active, and only when the request asks for it explicitly;
   * otherwise those candidates are reported in `deleteEligible`. Every
   * transition is committed on its own, and a failed archive or deletion is
   * reported in `failures` without aborting the rest of the sweep.
   *
   * @param now - sweep clock in Unix epoch milliseconds; defaults to the current time.
   * @param request - explicit deletion request.
   * @returns the sweep result, also stored as a run record.
   * @throws {TypeError} when `now` is not a finite non-negative number.
   */
  async sweep(now: number = Date.now(), request: SweepRequest = {}): Promise<SweepResult> {
    if (!Number.isFinite(now) || now < 0) throw new TypeError(`candidate-store: now must be a finite non-negative number, got ${String(now)}`)
    const tables = this.requireTables()
    const staleCutoff = now - this.staleAfterDays * DAY_MS
    const deleteCutoff = now - this.deleteAfterDays * DAY_MS
    const markedStale: string[] = []
    const archived: string[] = []
    const deleted: string[] = []
    const deleteEligible: string[] = []
    const failures: SweepFailure[] = []
    for (const [, record] of tables.candidates.entries()) {
      const projectActive = this.activeProjectRoots.has(record.projectRoot)
      if (record.state === 'active' && projectActive && record.lastUsedAt < staleCutoff) {
        await tables.candidates.put(record.id, {
          ...record,
          state: 'stale',
          staleAt: now,
          updatedAt: now,
          sequence: this.nextSequence(),
        })
        markedStale.push(record.id)
        continue
      }
      if (record.state === 'stale' && projectActive && record.lastUsedAt < staleCutoff) {
        try {
          await this.removeActiveSkill(record.name)
          await tables.candidates.put(record.id, {
            ...record,
            state: 'archived',
            archivedAt: now,
            updatedAt: now,
            sequence: this.nextSequence(),
          })
          archived.push(record.id)
        } catch (error) {
          failures.push({ candidateId: record.id, operation: 'archive', reason: errorMessage(error) })
        }
        continue
      }
      if (record.state === 'archived' && !projectActive && record.lastUsedAt < deleteCutoff) {
        if (request.deleteArchived !== true) {
          deleteEligible.push(record.id)
          continue
        }
        try {
          await tables.candidates.delete(record.id)
          deleted.push(record.id)
          await this.discardBody(record)
        } catch (error) {
          failures.push({ candidateId: record.id, operation: 'delete', reason: errorMessage(error) })
        }
      }
    }
    const stored: SweepRecord = { sweptAt: now, markedStale, archived, deleted, deleteEligible, failures }
    const sweepId = `sweep_${randomUUID()}`
    await tables.sweeps.put(sweepId, stored)
    return { sweepId, ...stored }
  }

  /**
   * Re-propose an archived candidate whose pattern recurred.
   *
   * The most recently archived candidate for the pattern is diffed against the
   * current environment; the diff is stored on the recall and becomes the
   * revalidation brief. "Most recently archived" is the record whose durable
   * transition sequence is highest, so a pattern with several candidates
   * archived by one sweep resolves deterministically instead of by archive time
   * or record id. The archived candidate is marked `recalled` and a new
   * record starts `proposed` with the retained body and evidence, one higher
   * `recallCount`, and no measurement, so promotion refuses until the new
   * candidate is measured again.
   *
   * @param patternId - pattern whose archived candidate should return.
   * @param current - observed current environment; omitted derives it from the recorded root and the configured tool versions.
   * @returns the stored recall, or `undefined` when the pattern has no archived candidate.
   * @throws {CandidateStoreError} `CANDIDATE_BODY_UNAVAILABLE` for a missing
   * archived body, or `CANDIDATE_RECALL_FAILED` when the recall cannot be committed.
   */
  async recallRequest(patternId: string, current?: CurrentEnvironment): Promise<RecallRecord | undefined> {
    const wanted = requireText(patternId, 'patternId')
    const archived = [...this.requireTables().candidates.entries()]
      .map(([, record]) => record)
      .filter(record => record.state === 'archived' && record.patternId === wanted)
      .toSorted(newestFirst)
    const match = archived[0]
    if (match === undefined) return undefined
    const now = Date.now()
    const environment = current === undefined
      ? await this.observedEnvironment(match.environment)
      : parseCurrentEnvironment(current)
    const diff = diffEnvironment(match.environment, environment)
    const brief = describeEnvironmentDiff(diff)
    const body = await this.readBodyOf(match)
    const id = `candidate_${randomUUID()}`
    const projectRoot = environment.projectRoot ?? match.projectRoot
    const next: CandidateRecord = {
      id,
      /* v8 ignore next -- the filter above matches on this pattern id, so the archived record always carries it */
      ...match.patternId === undefined ? {} : { patternId: match.patternId },
      klass: match.klass,
      name: match.name,
      description: match.description,
      ...match.whenToUse === undefined ? {} : { whenToUse: match.whenToUse },
      state: 'proposed',
      projectRoot,
      bodyPath: bodyPathOf(id),
      evidence: match.evidence,
      environment: {
        projectRoot,
        commandShapes: [...environment.commandShapes],
        toolVersions: { ...environment.toolVersions },
      },
      recallCount: match.recallCount + 1,
      recalledFrom: match.id,
      sequence: this.nextSequence(),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: now,
    }
    const recall: RecallRecord = {
      id: `recall_${randomUUID()}`,
      patternId: wanted,
      recalledCandidateId: match.id,
      candidateId: id,
      recallCount: next.recallCount,
      recalledAt: now,
      environment,
      diff,
      brief,
    }
    let proposed = false
    let recalled = false
    try {
      await this.writeDraft(id, body, {
        proposedAt: now,
        patternId: wanted,
        klass: next.klass,
        name: next.name,
        projectRoot: next.projectRoot,
        environment: next.environment,
        evidence: next.evidence,
      })
      await this.requireTables().candidates.put(id, next)
      proposed = true
      await this.requireTables().candidates.put(match.id, {
        ...match,
        state: 'recalled',
        recalledAt: now,
        updatedAt: now,
        sequence: this.nextSequence(),
      })
      recalled = true
      await this.requireTables().recalls.put(recall.id, recall)
    } catch (error) {
      if (recalled) await this.restoreRecord(match)
      if (proposed) await this.discardRecord(id)
      await this.discardDraft(id)
      throw new CandidateStoreError(
        `recall of "${match.id}" could not be committed: ${errorMessage(error)}`,
        'CANDIDATE_RECALL_FAILED',
        { cause: error },
      )
    }
    return recall
  }

  /**
   * Read one stored candidate.
   * @param id - candidate id.
   * @returns the record, or `undefined` when the store holds none.
   */
  get(id: string): CandidateRecord | undefined {
    return this.requireTables().candidates.get(id)
  }

  /**
   * List candidates matching a query.
   * @param query - state, pattern, project, and bound filters.
   * @returns matching records, most recently created or transitioned first by their durable sequence.
   * @throws {TypeError} when `limit` is not a positive safe integer.
   */
  list(query: CandidateQuery = {}): readonly CandidateRecord[] {
    const limit = resolveLimit(query.limit, 'limit')
    const matched = [...this.requireTables().candidates.entries()]
      .map(([, record]) => record)
      .filter(record => query.state === undefined || record.state === query.state)
      .filter(record => query.patternId === undefined || record.patternId === query.patternId)
      .filter(record => query.projectRoot === undefined || record.projectRoot === resolve(query.projectRoot))
      .toSorted(newestFirst)
    return limit === undefined ? matched : matched.slice(0, limit)
  }

  /**
   * Read the draft body of one stored candidate.
   * @param candidateId - candidate whose body to read.
   * @returns the draft body text.
   * @throws {CandidateStoreError} `CANDIDATE_NOT_FOUND` for an unknown id, or `CANDIDATE_BODY_UNAVAILABLE` when the file cannot be read.
   */
  async readBody(candidateId: string): Promise<string> {
    return await this.readBodyOf(this.requireRecord(candidateId))
  }

  /** The open domain tables, or a loud failure when the domain did not open. */
  private requireTables(): StoreTables {
    /* v8 ignore next -- Service.init assigns the tables before the service becomes injectable */
    if (this.tables === undefined) throw new Error('candidate store is not initialized')
    return this.tables
  }

  /**
   * Allocate the next durable transition sequence.
   *
   * It is one above the highest value this process has issued, or above the
   * highest stored record on the first call after a restart. It never reads the
   * clock, so two transitions of one sweep are strictly ordered, and a value is
   * persisted with the record it belongs to, so the order survives a reopen.
   */
  private nextSequence(): number {
    this.lastSequence ??= this.highestStoredSequence()
    this.lastSequence += 1
    return this.lastSequence
  }

  /** The highest sequence among the stored candidate records, or `0` when none carries one. */
  private highestStoredSequence(): number {
    let highest = 0
    for (const [, record] of this.requireTables().candidates.entries()) {
      const sequence = record.sequence
      if (sequence !== undefined && sequence > highest) highest = sequence
    }
    return highest
  }

  /** One stored record, or a coded failure for an unknown id. */
  private requireRecord(id: string): CandidateRecord {
    const record = this.requireTables().candidates.get(id)
    if (record === undefined) throw new CandidateStoreError(`candidate "${id}" is not in the store`, 'CANDIDATE_NOT_FOUND')
    return record
  }

  /** Write one candidate's draft body and evidence file. */
  private async writeDraft(id: string, body: string, evidence: EvidenceFile): Promise<void> {
    try {
      await this.writeStoreFile(bodyPathOf(id), withTrailingNewline(body))
      await this.writeStoreFile(`${id}/${EVIDENCE_FILE}`, evidenceFileContent(evidence))
    } catch (error) {
      await this.discardDraft(id)
      throw new CandidateStoreError(
        `candidate "${id}" could not be written under the body root: ${errorMessage(error)}`,
        'CANDIDATE_DRAFT_FAILED',
        { cause: error },
      )
    }
  }

  /** Write one file below the body root through the filesystem service. */
  private async writeStoreFile(relative: string, content: string): Promise<void> {
    const target = await this.ctx.fs.resolve(join(this.bodyRoot, relative))
    await this.ctx.fs.writeText(target, content)
  }

  /** Remove one candidate's draft files, best effort, after a failed proposal. */
  private async discardDraft(id: string): Promise<void> {
    await this.removeStoreFile(`${id}/${EVIDENCE_FILE}`)
    await this.removeStoreFile(bodyPathOf(id))
  }

  /** Remove one archived candidate's retained body and evidence, best effort. */
  private async discardBody(record: CandidateRecord): Promise<void> {
    await this.removeStoreFile(record.bodyPath)
    await this.removeStoreFile(`${record.id}/${EVIDENCE_FILE}`)
  }

  /** Remove one file below the body root when it is present. */
  private async removeStoreFile(relative: string): Promise<void> {
    try {
      const target = await this.ctx.fs.resolve(join(this.bodyRoot, relative))
      const info = await this.ctx.fs.stat(target)
      if (info !== undefined && info.type === 'file') await this.ctx.fs.deleteFile(target)
    } catch (error) {
      // Cleanup runs after the authoritative operation failed or the record is
      // already gone, so a leftover file is garbage rather than state.
      this.ctx.logger.warn(`candidate-store: could not remove ${relative}: ${errorMessage(error)}`)
    }
  }

  /** Read one record's draft body. */
  private async readBodyOf(record: CandidateRecord): Promise<string> {
    try {
      const target = await this.ctx.fs.resolve(join(this.bodyRoot, record.bodyPath))
      return await this.ctx.fs.readText(target)
    } catch (error) {
      throw new CandidateStoreError(
        `candidate "${record.id}" has no readable draft body at ${record.bodyPath}: ${errorMessage(error)}`,
        'CANDIDATE_BODY_UNAVAILABLE',
        { cause: error },
      )
    }
  }

  /**
   * Refuse activation when the skill name is already taken: by another active
   * candidate, or by a file the store did not write. Recovery is allowed when
   * the existing file is byte-identical to the content about to be written,
   * which is what a crash between the write and the record commit leaves.
   */
  private async assertNameAvailable(record: CandidateRecord, content: string): Promise<void> {
    for (const [, other] of this.requireTables().candidates.entries()) {
      if (other.id === record.id || other.name !== record.name) continue
      if (other.state === 'active' || other.state === 'stale') {
        throw new CandidateStoreError(
          `skill name "${record.name}" is already active for candidate "${other.id}"`,
          'CANDIDATE_NAME_IN_USE',
        )
      }
    }
    let existing: string | undefined
    try {
      const target = await this.ctx.fs.resolve(join(this.activeSkillsDir, skillPathOf(record.name)))
      const info = await this.ctx.fs.stat(target)
      if (info !== undefined) {
        if (info.type !== 'file') {
          throw new CandidateStoreError(`an entry that is not a file occupies ${skillPathOf(record.name)}`, 'CANDIDATE_NAME_IN_USE')
        }
        existing = await this.ctx.fs.readText(target)
      }
    } catch (error) {
      if (error instanceof CandidateStoreError) throw error
      throw new CandidateStoreError(
        `the active skills directory could not be inspected for "${record.name}": ${errorMessage(error)}`,
        'CANDIDATE_ACTIVATION_FAILED',
        { cause: error },
      )
    }
    if (existing !== undefined && existing !== content) {
      throw new CandidateStoreError(
        `${skillPathOf(record.name)} already holds content this store did not write`,
        'CANDIDATE_NAME_IN_USE',
      )
    }
  }

  /** Remove one `<name>/SKILL.md` from the active skills directory, tolerating its absence. */
  private async removeActiveSkill(name: string): Promise<void> {
    const target = await this.ctx.fs.resolve(join(this.activeSkillsDir, skillPathOf(name)))
    const info = await this.ctx.fs.stat(target)
    if (info === undefined) return
    if (info.type !== 'file') throw new Error(`${skillPathOf(name)} is not a regular file`)
    await this.ctx.fs.deleteFile(target)
  }

  /** Observe the current environment for a recall whose caller supplied none. */
  private async observedEnvironment(recorded: CandidateEnvironment): Promise<CurrentEnvironment> {
    const visible = await this.projectRootVisible(recorded.projectRoot)
    return {
      projectRoot: visible ? recorded.projectRoot : null,
      commandShapes: [...recorded.commandShapes],
      toolVersions: { ...this.toolVersions },
    }
  }

  /** Whether one recorded project root still resolves to a directory. */
  private async projectRootVisible(path: string): Promise<boolean> {
    try {
      const target = await this.ctx.fs.resolve(path)
      const info = await this.ctx.fs.stat(target)
      return info?.type === 'directory'
    } catch (error) {
      // An unreadable root is not proof of an active project; the diff reports
      // the root as unresolved and the environment change stays visible.
      this.ctx.logger.warn(`candidate-store: could not inspect project root ${path}: ${errorMessage(error)}`)
      return false
    }
  }

  /** Put one archived record back after a failed recall. */
  private async restoreRecord(record: CandidateRecord): Promise<void> {
    try {
      await this.requireTables().candidates.put(record.id, record)
    } catch (error) {
      // The recall already failed; a failed compensation is logged so the
      // archived record's true state is not silently assumed.
      this.ctx.logger.error(`candidate-store: could not restore candidate ${record.id} after a failed recall: ${errorMessage(error)}`)
    }
  }

  /** Remove one candidate record after a failed recall, best effort. */
  private async discardRecord(id: string): Promise<void> {
    try {
      await this.requireTables().candidates.delete(id)
    } catch (error) {
      // The recall already failed; a leftover proposed record is logged rather
      // than reported as a second failure.
      this.ctx.logger.error(`candidate-store: could not remove candidate ${id} after a failed recall: ${errorMessage(error)}`)
    }
  }
}
