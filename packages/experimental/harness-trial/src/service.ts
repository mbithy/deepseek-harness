/**
 * `ctx.harnessTrial`: materialises a candidate against the live composition,
 * runs it task by task in child `dsh` processes, decides each task with its own
 * verifier, and stores the result in the `harness_trial` domain.
 * @module @deepseek-ai/dsh-harness-trial/service
 */

import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
// Type-only: registers the `loader` service declaration resolvedEntries() reads.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
// Type-only: registers the `sandboxPolicy` service declaration used for the host mode.
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { parseSessionId, parseUsage } from './ndjson.ts'
import { runChild, verifyTask } from './child.ts'
import { appendTrialCompleted, appendTrialStarted, appendTrialTask } from './events.ts'
import { REQUIRED_FROZEN_ROW_IDS, assertFrozenRowsResolved } from './overlay.ts'
import { harnessTrialDomain } from './spec.ts'
import { emitTransportYaml, trialArgv } from './transport.ts'
import type {
  HarnessSuite,
  HarnessTask,
  ResolvedEntry,
  TrialId,
  TrialRequest,
  TrialResult,
  TrialTaskResult,
  TrialUsage,
} from './types.ts'

/** Service key this plugin provides. */
export const SERVICE_KEY = 'harnessTrial'

/** Configuration of `@deepseek-ai/dsh-harness-trial`. */
export interface Config {
  /** `dsh` launcher program; omitted resolves the launcher from this installation. */
  dshBin?: string | undefined
  /** Leading launcher arguments before the profile flags; a source launch supplies the CLI entry here. */
  dshArgs: string[]
  /** Profile the child boots. */
  profile: string
  /** Maximum tasks run at once. Cost accounting stays comparable at `1`. */
  concurrency: number
  /** Child deadline used when a task declares none. */
  taskTimeoutMs: number
  /** Termination grace the subprocess provider may use. */
  graceMs: number
  /** Character cap on the evidence carried by one task result. */
  maxEvidenceChars: number
  /** In-memory cap applied to each collected child stream. */
  maxChildOutputBytes: number
  /** Independent attempts per task; a task's score is their mean pass rate. */
  rolloutsPerTask: number
  /** Verifier confinement level, capped at the host's current mode. */
  sandboxMode: SandboxMode
  /** Root under which a per-trial directory is created; omitted uses the host temporary directory. */
  trialsRoot?: string | undefined
}

/** Runtime schema of {@link Config}. */
export const Config: z<Config> = z.object({
  dshBin: z.union([z.string().min(1), z.const(undefined)]),
  dshArgs: z.array(z.string()).default([]),
  profile: z.string().min(1).default('headless'),
  concurrency: z.natural().min(1).default(1),
  taskTimeoutMs: z.natural().min(1).default(900_000),
  graceMs: z.natural().min(1).default(5_000),
  maxEvidenceChars: z.natural().min(1).default(4_000),
  maxChildOutputBytes: z.natural().min(1).default(1_000_000),
  rolloutsPerTask: z.natural().min(1).default(5),
  sandboxMode: z.union(['read-only', 'workspace-write', 'danger-full-access'] as const).default('workspace-write'),
  trialsRoot: z.union([z.string().min(1), z.const(undefined)]),
})

/** Confinement breadth, so a requested mode can be capped at the host mode. */
const MODE_BREADTH: Readonly<Record<SandboxMode, number>> = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
}

/** Zero usage, assigned to a rollout that produced no billable sample. */
function zeroUsage(): TrialUsage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
}

/** Sum two usage values field by field. */
function addUsage(left: TrialUsage, right: TrialUsage): TrialUsage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    totalTokens: left.totalTokens + right.totalTokens,
  }
}

/** Last `maxChars` characters of `text`. */
function tail(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(text.length - maxChars)
}

/**
 * Narrow one resolved loader config value to a JSON value, omitting entries no
 * patch can express. A schemastery config can carry a computed accessor (a
 * function-valued option default); that value cannot appear in a `--patch`
 * config and is not a field a candidate could complete, so it is dropped rather
 * than making the whole row unrepresentable.
 * @param value - post-schema config value read from the live Loader.
 * @param rowId - row the value belongs to, for the diagnostic.
 * @param path - dotted path inside the value.
 * @returns the value as JSON, or undefined when the value is not representable.
 */
function toJsonValue(value: unknown, rowId: string, path = ''): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new HarnessError(
        `row "${rowId}" config value at ${path === '' ? '<root>' : path} is not a finite number`,
        'HARNESS_CANDIDATE_UNRESOLVED',
      )
    }
    return value
  }
  if (Array.isArray(value)) {
    const items: JsonValue[] = []
    for (const [index, item] of value.entries()) {
      const converted = toJsonValue(item, rowId, `${path}[${String(index)}]`)
      if (converted !== undefined) items.push(converted)
    }
    return items
  }
  if (typeof value === 'object') {
    const record: Record<string, JsonValue> = {}
    for (const [key, item] of Object.entries(value)) {
      const converted = toJsonValue(item, rowId, path === '' ? key : `${path}.${key}`)
      if (converted !== undefined) record[key] = converted
    }
    return record
  }
  return undefined
}

/**
 * Narrow one resolved loader config object.
 * @param value - post-schema config value read from the live Loader.
 * @param rowId - row the value belongs to.
 * @returns the config as a JSON record; `{}` when the plugin declares none.
 * @throws {@link HarnessError} `HARNESS_CANDIDATE_UNRESOLVED` when the value is
 *   not a JSON object.
 */
function toJsonConfig(value: unknown, rowId: string): Readonly<Record<string, JsonValue>> {
  if (value === undefined) return {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HarnessError(`row "${rowId}" resolved config is not an object`, 'HARNESS_CANDIDATE_UNRESOLVED')
  }
  const config: Record<string, JsonValue> = {}
  for (const [key, item] of Object.entries(value)) {
    const converted = toJsonValue(item, rowId, key)
    if (converted !== undefined) config[key] = converted
  }
  return config
}

/**
 * Resolve the launcher of this installation when the deployment sets no
 * `dshBin`. A source launch runs the CLI entry through Node with the tsx hook,
 * the same way the repository's own source launches do; an installed launch
 * runs the entry directly under Node.
 * @returns the launcher argument prefix.
 */
function defaultLauncher(): string[] {
  const entry = process.argv[1]
  if (entry === undefined) return ['dsh']
  const normalized = entry.replaceAll('\\', '/')
  if (/\/src\/(?:installed-)?bin\.ts$/.test(normalized)) {
    try {
      return [process.execPath, '--import', import.meta.resolve('tsx/esm'), entry]
    } catch {
      // Without the tsx hook the TypeScript entry cannot run; fall through so a
      // failure names the bare launcher instead of a silent substitution.
      return [entry]
    }
  }
  if (/\/lib\/(?:installed-)?bin\.js$/.test(normalized)) return [process.execPath, entry]
  return ['dsh']
}

/** Per-trial paths every task of one trial shares. */
interface TrialPaths {
  readonly directory: string
  readonly revisionPath: string
  readonly transportPath: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    harnessTrial: HarnessTrialService
  }
}

/**
 * Runs candidate compositions against a task suite. The service owns the
 * `harness_trial` domain and the in-memory trial cache; every task executes in
 * its own child process and is decided by its own verifier.
 */
export class HarnessTrialService extends Service {
  static inject = ['storageDomain', 'storage', 'harnessSuite', 'subprocess']

  static Config: z<Config> = Config

  private readonly settings: Config
  private readonly launcher: readonly string[]
  private domain: Domain<typeof harnessTrialDomain> | undefined
  private readonly results = new Map<string, TrialResult>()

  /**
   * @param ctx - context providing storage, the suite loader, and the subprocess seam.
   * @param config - validated deployment configuration.
   * @throws {@link HarnessError} `HARNESS_TRIAL_CONFIG` when the resolved
   *   launcher is empty.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, SERVICE_KEY)
    this.settings = config
    this.launcher = config.dshBin === undefined
      ? [...defaultLauncher(), ...config.dshArgs]
      : [config.dshBin, ...config.dshArgs]
    if (this.launcher.length === 0) {
      throw new HarnessError('harness-trial: the resolved dsh launcher is empty', 'HARNESS_TRIAL_CONFIG')
    }
  }

  /**
   * Read the composition the live Loader resolved in this process.
   *
   * `dsh --dump-config` is not a usable source: it prints `!!js` expressions
   * unevaluated and applies no schema defaults, so a base taken from it would
   * put literal expression text into every candidate that completes a config.
   * @returns every resolved row, in Loader order, with its post-schema config.
   * @throws {@link HarnessError} `HARNESS_CANDIDATE_UNRESOLVED` when no live
   *   Loader owns this process, because no other source is resolved.
   */
  resolvedEntries(): Promise<readonly ResolvedEntry[]> {
    const loader = this.ctx.get('loader')
    if (loader === undefined) {
      throw new HarnessError(
        'no live Loader owns this process; resolvedEntries() reads the composition in-process '
        + 'and --dump-config cannot substitute for it',
        'HARNESS_CANDIDATE_UNRESOLVED',
      )
    }
    const entries: ResolvedEntry[] = []
    for (const entry of loader.entries()) {
      const id = entry.options.id
      const name = entry.options.name
      // The Loader types `EntryOptions.config` as `any`; narrowing to `unknown`
      // here is the single read of that field, and `toJsonConfig` validates it.
      const declaredConfig: unknown = entry.options.config
      const resolved = entry.fiber?.effectiveConfig ?? declaredConfig
      // A group row's config is its child list, not plugin config; it carries
      // no row config a candidate could complete.
      const config = entry.options.group === true ? {} : toJsonConfig(resolved, id)
      entries.push({
        id,
        name,
        config,
        disabled: entry.options.disabled === true,
      })
    }
    return Promise.resolve(entries)
  }

  /**
   * Profile this deployment configured for child boots.
   * @returns the configured profile name.
   */
  defaultProfile(): string {
    return this.settings.profile
  }

  /**
   * Replay a stored trial by identity.
   * @param id - trial identity.
   * @returns the stored trial result, or undefined when no such trial exists.
   */
  get(id: TrialId): TrialResult | undefined {
    const cached = this.results.get(id)
    if (cached !== undefined) return cached
    const stored = this.domain?.table('trials').get(id)
    if (stored !== undefined) this.results.set(id, stored)
    return stored
  }

  /**
   * Run one materialised revision against one suite split and store the result.
   *
   * Tasks run in split order and sequentially unless `concurrency` raises the
   * bound. Each task runs `rolloutsPerTask` independent children; the task
   * passes only when every rollout's verifier exited zero, and its score is the
   * mean pass rate.
   * @param request - suite, split, revision, profile, rollouts, and owning Session.
   * @returns the stored trial result, with tasks in split order.
   * @throws {@link HarnessError} `HARNESS_USAGE_MISSING` when a successful child
   *   reported no token accounting, and `HARNESS_TRIAL_ABORTED` when the request
   *   signal fired.
   */
  async run(request: TrialRequest): Promise<TrialResult> {
    const domain = this.requireDomain()
    const rollouts = request.rolloutsPerTask ?? this.settings.rolloutsPerTask
    if (!Number.isSafeInteger(rollouts) || rollouts < 1) {
      throw new HarnessError(
        `rolloutsPerTask must be a positive integer, got ${String(rollouts)}`,
        'HARNESS_TRIAL_CONFIG',
      )
    }
    const tasks = this.ctx.harnessSuite.select(request.split, request.which, request.taskIds)
    if (tasks.length === 0) {
      throw new HarnessError(
        `the ${request.which} split of suite "${request.suite.id}" declares no task to run`,
        'HARNESS_SUITE_INVALID',
      )
    }

    const startedAt = Date.now()
    const id = brandString<TrialId>(randomUUID())
    appendTrialStarted(request.session, {
      id,
      revisionId: request.revision.revisionId,
      suiteId: request.suite.id,
      which: request.which,
    }, tasks.map(task => task.id))

    // A composition owned by a Loader supplies the transport rows' other
    // configured fields; a hand-built context (or a test) has no composition to
    // read and emits the roots alone, which are frozen and cannot be changed by
    // a candidate.
    const base = this.ctx.get('loader') === undefined ? [] : await this.resolvedEntries()
    const paths = await this.createTrialPaths(id, request.revision.yaml, base)
    const policy = this.resolvePolicy(request.session)
    const taskResults = await this.mapLimit(tasks, this.settings.concurrency, async task =>
      this.runTask(id, request, task, paths, rollouts, policy))
    const completedAt = Date.now()
    const totalUsage = taskResults.reduce((sum, task) => addUsage(sum, task.usage), zeroUsage())
    const score = taskResults.reduce((sum, task) => sum + task.passRate, 0) / taskResults.length
    const result: TrialResult = {
      id,
      revisionId: request.revision.revisionId,
      suiteId: request.suite.id,
      which: request.which,
      tasks: taskResults,
      score,
      totalUsage,
      durationMs: completedAt - startedAt,
      startedAt,
      completedAt,
    }

    await domain.table('revisions').put(request.revision.revisionId, {
      yaml: request.revision.yaml,
      ops: [...request.revision.ops],
      summary: request.revision.summary,
      createdAt: startedAt,
    })
    await domain.table('trials').put(id, result)
    this.results.set(id, result)
    appendTrialCompleted(request.session, result)
    return result
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(harnessTrialDomain)
    this.domain = domain
    this.ctx.effect(() => async () => {
      this.domain = undefined
      this.results.clear()
      await domain.close()
    }, 'harness-trial: close harness_trial domain')
    // A Loader with no entries is not a composition (a hand-built test context
    // mounts one for service resolution); every real composition is validated.
    if ([...(this.ctx.get('loader')?.entries() ?? [])].length > 0) {
      assertFrozenRowsResolved(await this.resolvedEntries(), REQUIRED_FROZEN_ROW_IDS)
    }
  }

  /** Resolve the open domain, or fail loud when the service is not initialized. */
  private requireDomain(): Domain<typeof harnessTrialDomain> {
    if (this.domain === undefined) {
      throw new HarnessError('harness-trial service is not initialized', 'HARNESS_TRIAL_CONFIG')
    }
    return this.domain
  }

  /**
   * Resolve the verifier's file-effect policy: the requested mode capped at the
   * host's current mode.
   * @param session - Session that owns the trial, for the host policy.
   * @returns the fully specified per-call policy, rooted at the host workspace.
   */
  private resolvePolicy(session: Session): SandboxExecutionPolicy {
    const host = this.ctx.get('sandboxPolicy')?.resolve({ session })
    const requested = this.settings.sandboxMode
    const mode = host !== undefined && MODE_BREADTH[requested] > MODE_BREADTH[host.mode] ? host.mode : requested
    return {
      mode,
      workspaceRoot: host?.workspaceRoot ?? process.cwd(),
      ...host?.additionalWritableRoots === undefined ? {} : { additionalWritableRoots: host.additionalWritableRoots },
      ...host?.sessionId === undefined ? {} : { sessionId: host.sessionId },
    }
  }

  /**
   * Create this trial's private directory and write both overlays.
   *
   * The revision overlay is written FIRST and the transport overlay SECOND;
   * `--patch` is repeatable and the later overlay wins for the same row, so this
   * order is what keeps a candidate from redirecting the child's scratch roots.
   * @param id - trial identity, used in the directory name.
   * @param revisionYaml - the revision's patch-list YAML.
   * @param base - resolved composition entries, so transport rows keep other configured fields.
   * @returns the trial directory and both overlay paths.
   */
  private async createTrialPaths(
    id: TrialId,
    revisionYaml: string,
    base: readonly ResolvedEntry[],
  ): Promise<TrialPaths> {
    const root = this.settings.trialsRoot ?? tmpdir()
    await mkdir(root, { recursive: true })
    const directory = await mkdtemp(join(root, `dsh-harness-trial-${id.slice(0, 8)}-`))
    const revisionPath = join(directory, 'revision.yml')
    const transportPath = join(directory, 'transport.yml')
    await writeFile(revisionPath, revisionYaml)
    await writeFile(transportPath, emitTransportYaml(directory, base))
    return { directory, revisionPath, transportPath }
  }

  /**
   * Build one rollout's workspace from the task fixture and its optional
   * `verify/` directory, both copied in before the child runs.
   * @param suite - suite the task belongs to.
   * @param task - task whose workspace is built.
   * @param trialDirectory - this trial's directory.
   * @param rollout - zero-based rollout index.
   * @returns the absolute workspace directory.
   */
  private async prepareWorkspace(
    suite: HarnessSuite,
    task: HarnessTask,
    trialDirectory: string,
    rollout: number,
  ): Promise<string> {
    const workspace = join(trialDirectory, 'workspaces', task.id, `rollout-${String(rollout)}`)
    await mkdir(workspace, { recursive: true })
    if (task.fixtureDir !== undefined) await cp(task.fixtureDir, workspace, { recursive: true })
    const verifyDir = join(suite.root, 'tasks', task.id, 'verify')
    try {
      const info = await stat(verifyDir)
      if (info.isDirectory()) await cp(verifyDir, workspace, { recursive: true })
    } catch {
      // No `verify/` directory: the task's verifier lives outside the workspace.
    }
    return workspace
  }

  /**
   * Run every rollout of one task and aggregate the verdicts.
   * @param trialId - trial the task belongs to.
   * @param request - the trial request, for suite, revision, profile, and signal.
   * @param task - task to execute.
   * @param paths - this trial's directory and overlay paths.
   * @param rollouts - independent attempts to run.
   * @param policy - verifier file-effect policy.
   * @returns the task's aggregate result.
   */
  private async runTask(
    trialId: TrialId,
    request: TrialRequest,
    task: HarnessTask,
    paths: TrialPaths,
    rollouts: number,
    policy: SandboxExecutionPolicy,
  ): Promise<TrialTaskResult> {
    const startedAt = Date.now()
    const argv = trialArgv({
      dshBin: this.launcher,
      profile: request.profile,
      revisionPath: paths.revisionPath,
      transportPath: paths.transportPath,
      instruction: task.instruction,
    })
    let usage = zeroUsage()
    let passedRollouts = 0
    let exitCode: number | null = null
    let verifierExitCode: number | null = null
    let sessionId: string | undefined
    let evidence = ''
    for (let rollout = 0; rollout < rollouts; rollout += 1) {
      if (request.signal?.aborted === true) {
        throw new HarnessError(`trial of suite "${request.suite.id}" was aborted`, 'HARNESS_TRIAL_ABORTED')
      }
      const workspace = await this.prepareWorkspace(request.suite, task, paths.directory, rollout)
      const child = await runChild(this.ctx, {
        argv,
        cwd: workspace,
        timeoutMs: task.timeoutMs > 0 ? task.timeoutMs : this.settings.taskTimeoutMs,
        graceMs: this.settings.graceMs,
        maxBytes: this.settings.maxChildOutputBytes,
        env: { ...task.env, DSH_TRIAL: '1' },
        signal: request.signal,
      })
      const sample = parseUsage(child.stdout)
      if (sample === undefined) {
        if (child.exitCode === 0) {
          throw new HarnessError(
            `task "${task.id}" child exited 0 without reporting token usage; an unaccounted run cannot be scored`,
            'HARNESS_USAGE_MISSING',
          )
        }
      } else {
        usage = addUsage(usage, sample)
      }
      const verify = await verifyTask(this.ctx, {
        task,
        workspaceDir: workspace,
        policy: { ...policy, workspaceRoot: workspace },
        maxBytes: this.settings.maxChildOutputBytes,
        maxEvidenceChars: this.settings.maxEvidenceChars,
        graceMs: this.settings.graceMs,
        signal: request.signal,
      })
      if (verify.passed) passedRollouts += 1
      exitCode = child.exitCode
      verifierExitCode = verify.exitCode
      sessionId = parseSessionId(child.stdout) ?? sessionId
      evidence = tail(
        [child.stdout, child.stderr, verify.evidence].filter(part => part !== '').join('\n'),
        this.settings.maxEvidenceChars,
      )
    }
    const result: TrialTaskResult = {
      taskId: task.id,
      passed: passedRollouts === rollouts,
      exitCode,
      verifierExitCode,
      evidence,
      usage,
      durationMs: Date.now() - startedAt,
      sessionId,
      rollouts,
      passRate: passedRollouts / rollouts,
    }
    appendTrialTask(request.session, trialId, result)
    return result
  }

  /**
   * Map items with a bounded number of concurrent workers while preserving
   * input order in the result.
   * @param items - items to process.
   * @param limit - maximum workers in flight.
   * @param work - async work for one item.
   * @returns results in input order.
   */
  private async mapLimit<T, R>(
    items: readonly T[],
    limit: number,
    work: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < items.length) {
        const index = next
        next += 1
        const item = items[index]
        /* v8 ignore next -- loop condition bounds the index. */
        if (item === undefined) return
        results[index] = await work(item, index)
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
    return results
  }
}

export default HarnessTrialService
