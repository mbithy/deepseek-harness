/**
 * Read-only context focus report service. It enumerates persisted Sessions
 * through the persistence seam, folds their durable events, and renders the
 * result; it appends no session event, declares no storage domain, and mutates
 * nothing.
 * @module @deepseek-ai/dsh-context-report
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { readColdSessionLog } from '@deepseek-ai/dsh-session-query'
import { buildCorpusAggregate, foldSessionFocus } from './fold.ts'
import { renderCorpusReport } from './render.ts'
import type {
  CorpusReport,
  CorpusRequest,
  DelegationDepthAggregate,
  RefusedSession,
  SessionFocusProfile,
} from './types.ts'

export type * from './types.ts'
export { FOCUS_EXACTNESS } from './exactness.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Read-only focus profiles over persisted Sessions. */
    contextReport: ContextReportService
  }
}

/** One stored Session selected for analysis. */
interface SelectedSession {
  /** Stored header from the persistence listing. */
  readonly header: SessionHeader
}

/**
 * Resolve the request bound, rejecting a value the service cannot honor.
 * @param limit - caller-supplied maximum Session count, or undefined for all.
 * @returns the validated bound, or undefined.
 * @throws {TypeError} when the bound is not a positive safe integer.
 */
function resolveLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError(`context-report: limit must be a positive safe integer, got ${String(limit)}`)
  }
  return limit
}

/** Describe a per-Session analysis refusal without losing an unfamiliar thrown value. */
function describeRefusal(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read-only corpus analyzer for persisted Sessions.
 *
 * The service never writes: {@link ContextReportService.analyze} is a pure fold,
 * and {@link ContextReportService.corpus} only lists and reads stored logs
 * through `ctx.sessionPersistence`. A Session whose backend or format refuses a
 * read is reported in the corpus as refused instead of aborting the whole run.
 */
export default class ContextReportService extends Service {
  /** Persistence service this analyzer reads. */
  static inject = ['sessionPersistence']

  /**
   * @param ctx - context carrying the mounted `sessionPersistence` service.
   */
  constructor(ctx: Context) {
    super(ctx, 'contextReport')
  }

  /**
   * Fold one Session's events into its focus profile.
   *
   * The caller passes exactly the events to analyze: a subagent child's inherited
   * prefix is excluded by slicing at the stored inherited event count.
   *
   * @param header - stored Session header supplying identity, creation time, and delegation depth.
   * @param events - durable events in seq order.
   * @returns the Session focus profile with a measurement label per metric.
   */
  analyze(header: SessionHeader, events: readonly SessionEvent[]): SessionFocusProfile {
    return foldSessionFocus(header, events)
  }

  /**
   * Analyze the persisted corpus.
   *
   * `limit` selects the most recently created Sessions after the subagent
   * selector applies. A listed Session that the backend or format refuses to
   * read is recorded in `refused`; the remaining Sessions still produce a report.
   *
   * @param request - optional Session bound and subagent selector.
   * @returns the corpus report, including per-Session profiles and per-depth aggregates.
   * @throws {TypeError} when `limit` is not a positive safe integer.
   */
  async corpus(request: CorpusRequest = {}): Promise<CorpusReport> {
    const limit = resolveLimit(request.limit)
    const includeSubagents = request.includeSubagents === true
    const listings = await this.ctx.sessionPersistence.list()
    const selected: SelectedSession[] = listings
      .filter(snapshot => includeSubagents || snapshot.header.origin !== 'subagent')
      .map(snapshot => ({ header: snapshot.header }))
      .toSorted((left, right) => right.header.createdAt - left.header.createdAt || left.header.id.localeCompare(right.header.id))
    const bounded = limit === undefined ? selected : selected.slice(0, limit)
    const profiles: SessionFocusProfile[] = []
    const refused: RefusedSession[] = []
    for (const entry of bounded) {
      try {
        const cold = await readColdSessionLog(this.ctx.sessionPersistence, entry.header.id)
        const events = cold.header.origin === 'subagent'
          ? cold.events.slice(cold.inheritedEventCount)
          : cold.events
        profiles.push(this.analyze(cold.header, events))
      } catch (error: unknown) {
        refused.push({ sessionId: String(entry.header.id), reason: describeRefusal(error) })
      }
    }
    return {
      scope: {
        includeSubagents,
        limit: limit ?? null,
        matchedSessions: selected.length,
        analyzedSessions: profiles.length,
      },
      aggregate: buildCorpusAggregate(profiles),
      byDelegationDepth: this.groupByDepth(profiles),
      sessions: profiles.toSorted(
        (left, right) => left.createdAt - right.createdAt || left.sessionId.localeCompare(right.sessionId),
      ),
      refused,
    }
  }

  /**
   * Render one corpus report as deterministic Markdown.
   * @param report - the report to render.
   * @returns Markdown text with one measurement label beside every number.
   */
  render(report: CorpusReport): string {
    return renderCorpusReport(report)
  }

  /**
   * Group profiles by delegation depth and aggregate each group.
   * @param profiles - profiles to group.
   * @returns one aggregate per depth, ascending by depth.
   */
  private groupByDepth(profiles: readonly SessionFocusProfile[]): DelegationDepthAggregate[] {
    const groups = new Map<number, SessionFocusProfile[]>()
    for (const profile of profiles) {
      const bucket = groups.get(profile.delegationDepth)
      if (bucket === undefined) {
        groups.set(profile.delegationDepth, [profile])
      } else {
        bucket.push(profile)
      }
    }
    return [...groups.entries()]
      .map(([depth, members]) => ({ depth, aggregate: buildCorpusAggregate(members) }))
      .toSorted((left, right) => left.depth - right.depth)
  }
}
