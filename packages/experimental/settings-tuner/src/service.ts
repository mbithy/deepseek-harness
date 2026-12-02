/**
 * `ctx.settingsTuner`: measures a small ladder of values for one Config field of
 * one composition row and proposes the Pareto winner.
 *
 * Every arm is a real harness trial on the evolve split, so every arm spends real
 * tokens; the run refuses to start without an explicit token budget. Each arm is
 * also folded through the context report, so a value is judged on its outcome and
 * on its context together. The run emits a proposal and, when the winner differs,
 * exactly one change notice. It applies nothing.
 * @module @deepseek-ai/dsh-settings-tuner/service
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CorpusReport, SessionFocusProfile } from '@deepseek-ai/dsh-context-report'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { FROZEN_ROW_IDS, materializeRevision } from '@deepseek-ai/dsh-harness-trial'
import type { HarnessSuite, ResolvedEntry, SuiteSplit, TrialResult } from '@deepseek-ai/dsh-harness-trial'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { configPathSegments, configValueAt, sameJsonValue } from './config-path.ts'
import { renderProposalReason, renderTuneNotice, tuneNoticeSummary } from './notice.ts'
import type { TuneComparison } from './notice.ts'
import { armOverlay, markAdmissible, selectWinner } from './tune.ts'
import type { TuneArm, TuneNotice, TuneProposal, TuneReport, TuneRequest } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'settings-tuner': { kind: 'settings-tuner' } & ContextFormed
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Measures a Config ladder and proposes a Pareto winner without applying it. */
    settingsTuner: SettingsTunerService
  }
}

/** Service key this plugin provides. */
export const SERVICE_KEY = 'settingsTuner'

/** Configuration of `@deepseek-ai/dsh-settings-tuner`. */
export interface Config {
  /** Fraction of the suite's tasks held out from every arm; the tuner never measures the held-out side. */
  heldOutRatio: number
  /** Stable split salt, so two runs on one suite measure the same task set. */
  salt: string
}

/** Runtime schema of {@link Config}. */
export const Config: z<Config> = z.object({
  heldOutRatio: z.number().min(0).max(1).default(0.5),
  salt: z.string().min(1).default('settings-tuner'),
})

/** One arm's measurement input, resolved once per `tune` call. */
interface ArmRequest {
  /** The tuning request the arm belongs to. */
  readonly request: TuneRequest
  /** Loaded suite every arm runs. */
  readonly suite: HarnessSuite
  /** Evolve/held-out split every arm runs. */
  readonly split: SuiteSplit
  /** Resolved composition the arm's overlay patches. */
  readonly base: readonly ResolvedEntry[]
  /** Resolved row the arm patches. */
  readonly row: ResolvedEntry
  /** Value this arm sets. */
  readonly value: JsonValue
  /** Value the composition already holds, which decides `isCurrent`. */
  readonly current: JsonValue
  /** One lazily read corpus shared by every arm of the run. */
  readonly corpus: () => Promise<CorpusReport>
}

/** The context measurement of one arm, aggregated over its child Sessions. */
interface ArmContext {
  /** Mean exact message-text bytes of one request surface. */
  readonly bytesPerRequest: number
  /** Request observations the mean covers. */
  readonly requests: number
}

/**
 * Resolve one read bound, rejecting a value the run cannot honour.
 * @param maxTokens - caller-supplied token allowance.
 * @returns the validated allowance.
 * @throws {@link HarnessError} `SETTINGS_TUNER_INVALID_ARGUMENT` when the value is not a positive safe integer.
 */
function resolveTokenBudget(maxTokens: number): number {
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) {
    throw new HarnessError(
      `budget.maxTokens must be a positive safe integer, got ${String(maxTokens)}`,
      'SETTINGS_TUNER_INVALID_ARGUMENT',
    )
  }
  return maxTokens
}

/**
 * Aggregate one arm's context over the child Sessions its trial reported.
 * @param arm - the arm being measured, for diagnostics.
 * @param result - the trial the arm ran.
 * @param corpus - the run's shared corpus report.
 * @returns the arm's context bytes per request and its request count.
 * @throws {@link HarnessError} `SETTINGS_TUNER_SESSION_MISSING` when the trial
 *   reported no child Session, or a reported Session is absent from the corpus.
 */
function armContext(arm: string, result: TrialResult, corpus: CorpusReport): ArmContext {
  const reported = [...new Set(result.tasks.flatMap(task => task.sessionId === undefined ? [] : [task.sessionId]))]
  if (reported.length === 0) {
    throw new HarnessError(
      `${arm} reported no child Session, so its context cannot be measured`,
      'SETTINGS_TUNER_SESSION_MISSING',
    )
  }
  const profiles = new Map<string, SessionFocusProfile>(
    corpus.sessions.map(profile => [String(profile.sessionId), profile]),
  )
  let bytes = 0
  let requests = 0
  for (const sessionId of reported) {
    const profile = profiles.get(sessionId)
    if (profile === undefined) {
      throw new HarnessError(
        `${arm} child Session "${sessionId}" is not in the persisted corpus, so its context cannot be measured; `
        + 'the tuner reads child Sessions through the context report and does not estimate a missing one',
        'SETTINGS_TUNER_SESSION_MISSING',
      )
    }
    bytes += profile.contextBytes * profile.requests
    requests += profile.requests
  }
  if (requests === 0) {
    throw new HarnessError(
      `${arm} child Session(s) recorded no request, so their context per request is undefined`,
      'SETTINGS_TUNER_SESSION_MISSING',
    )
  }
  return { bytesPerRequest: bytes / requests, requests }
}

/** Describe an unfamiliar thrown value without losing its message. */
function describeThrown(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Measures a Config ladder and proposes the Pareto winner.
 *
 * The service holds no state between runs: one `tune` call loads the suite,
 * resolves the current value, runs one trial and one context fold per arm, and
 * returns the report. Nothing is written to a profile, a composition, or a
 * stored Session by this package; the only durable effect is the trial events
 * `harness-trial` appends to the calling Session.
 */
export class SettingsTunerService extends Service {
  /** The trial runs each arm, the suite loader resolves the split, the context report measures each arm. */
  static inject = ['harnessTrial', 'harnessSuite', 'contextReport']

  static Config: z<Config> = Config

  private readonly settings: Config

  /**
   * @param ctx - context carrying the trial service, the suite loader, and the context report.
   * @param config - the split fraction and salt every run uses.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, SERVICE_KEY)
    this.settings = config
  }

  /**
   * Measure one Config ladder and propose its Pareto winner.
   *
   * The current value is always the first arm, so a value the ladder repeats is
   * not measured twice and an arm that measures exactly like the current value
   * cannot win. Arms run in ladder order; an arm that pushes the total spend past
   * `budget.maxTokens` is reported and no further arm starts, which makes the run
   * `budget-limited` and proposal-free rather than silently partial.
   *
   * @param request - row, field, ladder, suite, profile, budget, and owning agent.
   * @returns the measured arms, and the proposal and notice the winner produced.
   * @throws {@link HarnessError} `SETTINGS_TUNER_INVALID_ARGUMENT` for an empty
   *   ladder, an unusable budget, or an empty config path; `SETTINGS_TUNER_UNKNOWN_ROW`
   *   when the row is not in the resolved composition; `SETTINGS_TUNER_UNKNOWN_FIELD`
   *   when the row's resolved config has no leaf at the path;
   *   `SETTINGS_TUNER_SESSION_MISSING` when an arm's child Session cannot be measured.
   */
  async tune(request: TuneRequest): Promise<TuneReport> {
    configPathSegments(request.configPath)
    const maxTokens = resolveTokenBudget(request.budget.maxTokens)
    if (request.candidates.length === 0) {
      throw new HarnessError(
        `tuning ${request.configPath} needs at least one candidate value`,
        'SETTINGS_TUNER_INVALID_ARGUMENT',
      )
    }

    const base = await this.ctx.harnessTrial.resolvedEntries()
    const row = base.find(entry => entry.id === request.rowId)
    if (row === undefined) {
      throw new HarnessError(
        `row "${request.rowId}" is not in the resolved composition`,
        'SETTINGS_TUNER_UNKNOWN_ROW',
      )
    }
    const current = configValueAt(row.config, request.configPath)
    if (current === undefined) {
      throw new HarnessError(
        `row "${request.rowId}" resolved config has no value at "${request.configPath}"`,
        'SETTINGS_TUNER_UNKNOWN_FIELD',
      )
    }

    const suite = await this.ctx.harnessSuite.load(request.suitePath)
    const split = this.ctx.harnessSuite.split(suite, {
      heldOutRatio: this.settings.heldOutRatio,
      salt: this.settings.salt,
    })
    let corpus: CorpusReport | undefined
    const corpusOnce = async (): Promise<CorpusReport> => {
      corpus ??= await this.ctx.contextReport.corpus({ includeSubagents: true })
      return corpus
    }

    const values: JsonValue[] = [current]
    for (const candidate of request.candidates) {
      if (!values.some(known => sameJsonValue(known, candidate))) values.push(candidate)
    }

    const measured: TuneArm[] = []
    let spentTokens = 0
    for (const value of values) {
      // The current value is measured so there is a baseline at all; after that a
      // spent budget stops the ladder instead of starting another paid arm.
      if (measured.length > 0 && spentTokens > maxTokens) break
      const arm = await this.measureArm({ request, suite, split, base, row, value, current, corpus: corpusOnce })
      measured.push(arm)
      spentTokens += arm.totalTokens
    }

    const arms = markAdmissible(measured)
    const report = {
      rowId: request.rowId,
      configPath: request.configPath,
      current,
      arms,
      maxTokens,
      spentTokens,
    }
    if (arms.length < values.length) {
      return { ...report, status: 'budget-limited', winner: undefined, proposal: undefined, notice: 'not-needed' }
    }

    const baseline = arms[0]
    /* v8 ignore next -- the current value is always the first arm of a completed run. */
    if (baseline === undefined) {
      throw new HarnessError('a completed run measured no arm', 'SETTINGS_TUNER_INVALID_ARGUMENT')
    }
    const winner = selectWinner(arms)
    /* v8 ignore next 3 -- the baseline arm is admissible against itself, so a completed run always has a winner. */
    if (winner === undefined) {
      throw new HarnessError('a completed run produced no admissible arm', 'SETTINGS_TUNER_INVALID_ARGUMENT')
    }
    const comparison: TuneComparison = { ...report, baseline, winner }
    const changed = !sameJsonValue(winner.value, current)
    const proposal: TuneProposal | undefined = changed
      ? {
        rowId: request.rowId,
        configPath: request.configPath,
        value: winner.value,
        overlayYaml: winner.overlayYaml,
        reason: renderProposalReason(comparison),
      }
      : undefined
    const notice: TuneNotice = changed
      ? this.notify(request.agent, renderTuneNotice(comparison), tuneNoticeSummary(comparison)) ? 'emitted' : 'failed'
      : 'not-needed'
    return { ...report, status: 'tuned', winner, proposal, notice }
  }

  /**
   * Run one arm's trial and measure its context.
   * @param arm - the resolved arm input.
   * @returns the arm's measurement, judged later against the current value.
   * @throws {@link HarnessError} `SETTINGS_TUNER_SESSION_MISSING` when the arm's
   *   child Sessions cannot be measured.
   */
  private async measureArm(arm: ArmRequest): Promise<TuneArm> {
    const overlay = armOverlay(arm.row.id, arm.request.configPath, arm.value, arm.row.config)
    const revision = materializeRevision({ overlay, base: arm.base, frozenRowIds: FROZEN_ROW_IDS })
    const result = await this.ctx.harnessTrial.run({
      suite: arm.suite,
      split: arm.split,
      which: 'evolve',
      revision,
      profile: arm.request.profile,
      session: arm.request.agent.session,
      ...arm.request.signal === undefined ? {} : { signal: arm.request.signal },
    })
    const label = `${arm.row.id}.${arm.request.configPath}=${JSON.stringify(arm.value)}`
    const context = armContext(label, result, await arm.corpus())
    return {
      value: arm.value,
      isCurrent: sameJsonValue(arm.value, arm.current),
      trialId: result.id,
      revisionId: revision.revisionId,
      overlayYaml: revision.yaml,
      score: result.score,
      totalTokens: result.totalUsage.totalTokens,
      contextBytesPerRequest: context.bytesPerRequest,
      contextRequests: context.requests,
      admissible: false,
    }
  }

  /**
   * Deliver one change notice to the agent's next step.
   *
   * `Agent.inject` is the non-waking context channel the idle-maintenance pass
   * uses for its own notice: it joins the next model step instead of opening a
   * turn, so a proposal spends no tokens of its own. A delivery failure is logged
   * and reported in the run; it does not undo the measurement.
   *
   * @param agent - agent that owns the run.
   * @param text - the bounded notice body.
   * @param summary - the bounded one-line account.
   * @returns whether the notice joined the agent's next step.
   */
  private notify(agent: Agent, text: string, summary: string): boolean {
    try {
      agent.inject(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'settings-tuner', form: 'notice', summary },
      }))
      return true
    } catch (error: unknown) {
      this.ctx.logger.warn(`settings-tuner: could not deliver the notice to agent "${agent.id}": ${describeThrown(error)}`)
      return false
    }
  }
}

export default SettingsTunerService
