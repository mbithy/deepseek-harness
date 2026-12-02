/** Shared fixtures and a scriptable subprocess provider for the idle-maintenance specs. */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type {
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessSpawnSpec,
  SubprocessTerminalHandle,
  SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import IdleMaintenanceService from '../src/index.ts'
import type { Config } from '../src/index.ts'
import type { GatedPatternRow, ScanSummary } from '../src/types.ts'

/** One tool call a fixture turn makes. */
export interface CallSpec {
  /** Recorded tool name. */
  readonly name: string
  /** Recorded raw `arguments` JSON. */
  readonly arguments: string
}

/** A shell call whose command shape the miner records. */
export function shellCall(command: string): CallSpec {
  return { name: 'pwsh', arguments: JSON.stringify({ command, description: `Run ${command}` }) }
}

/** The three-step shell sequence a script fixture repeats, latest call last. */
export const SHELL_SEQUENCE: readonly CallSpec[] = [
  shellCall('git status'),
  shellCall('git add .'),
  shellCall('git commit -m "fixture commit"'),
]

/** One Session a scan fixture stores. */
export interface ScanSessionFixture {
  /** Stored Session id. */
  readonly id: string
  /** Calls of each turn, in order. */
  readonly turns: readonly (readonly CallSpec[])[]
  /** Event time of the first event; defaults to 1000. */
  readonly startTime?: number
}

/**
 * Seed a scan corpus over fresh JSONL and JSON storage backends.
 * @param sessionsRoot - directory the JSONL persistence backend stores Sessions under.
 * @param storageRoot - directory the JSON storage backend writes under.
 * @param sessions - the Sessions to store, in order.
 */
export async function seedScanSessions(
  sessionsRoot: string,
  storageRoot: string,
  sessions: readonly ScanSessionFixture[],
): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: storageRoot })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(JsonlPersistence, { root: sessionsRoot })
    for (const session of sessions) {
      const startTime = session.startTime ?? 1_000
      await storeSession(
        ctx.sessionPersistence,
        fixtureHeader(session.id, sessionsRoot, startTime),
        sessionEvents(session.turns, { startTime }),
      )
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

/**
 * Seed the fixture scan corpus: two Sessions whose shared three-call sequence
 * occurs three times, so it passes the promotion gate.
 * @param sessionsRoot - directory the JSONL persistence backend stores Sessions under.
 * @param storageRoot - directory the JSON storage backend writes under.
 */
export async function seedScanCorpus(sessionsRoot: string, storageRoot: string): Promise<void> {
  await seedScanSessions(sessionsRoot, storageRoot, [
    { id: 'scan-a', turns: [SHELL_SEQUENCE, SHELL_SEQUENCE] },
    { id: 'scan-b', turns: [SHELL_SEQUENCE], startTime: 5_000 },
  ])
}

/** Where one generated turn list starts in the Session it is appended to. */
export interface SessionEventsOptions {
  /** Event time of the first event, in Unix epoch milliseconds; defaults to 1000. */
  readonly startTime?: number
  /** Turn number of the first generated turn; defaults to 1. An append starts after the stored turns. */
  readonly firstTurn?: number
  /** Sequence of the first event; defaults to 0. An append starts at the stored event count. */
  readonly firstSeq?: number
}

/**
 * Build a valid one-step-per-turn Session log with `calls` in each turn.
 *
 * A log that starts at the first turn opens the surface with a system message
 * and one user message; every turn is `turn/start`, `step/start`, the assistant
 * message advertising this turn's calls, one `tool/call` and `tool/result` per
 * call, `step/end`, and a `turn/end` whose reason is `completed`.
 * @param turns - calls of each turn, in order.
 * @param options - starting time, turn number, and sequence number.
 * @returns the balanced event list, contiguous from `firstSeq`.
 */
export function sessionEvents(
  turns: readonly (readonly CallSpec[])[],
  options: SessionEventsOptions = {},
): SessionEvent[] {
  const startTime = options.startTime ?? 1_000
  const firstTurn = options.firstTurn ?? 1
  const firstSeq = options.firstSeq ?? 0
  const events: SessionEvent[] = []
  const append = (build: (position: { seq: SessionSeq; time: number }) => SessionEvent): void => {
    events.push(build({ seq: SessionSeq(firstSeq + events.length), time: startTime + events.length }))
  }
  turns.forEach((calls, index) => {
    const turn = firstTurn + index
    const opensLog = index === 0 && turn === 1
    append(({ seq, time }) => ({ type: 'turn/start', seq, time, data: { turn } }))
    append(({ seq, time }) => ({ type: 'step/start', seq, time, data: { turn, step: 1 } }))
    if (opensLog) {
      append(({ seq, time }) => ({
        type: 'request/header',
        seq,
        time,
        data: { header: { config: { provider: 'fixture', model: 'fixture' } }, reason: 'initial' },
      }))
      append(({ seq, time }) => ({
        type: 'system/message',
        seq,
        time,
        data: { turn, step: 1, message: createSystemMessage('fixture system prompt') },
        surfaceOp: 'append',
      }))
      append(({ seq, time }) => ({
        type: 'user/message',
        seq,
        time,
        data: createUserMessage({ content: [{ type: 'text', text: 'fixture question' }], source: { kind: 'user' } }),
        surfaceOp: 'append',
      }))
    }
    const callIds = calls.map((_call, callIndex) => ToolCallId(`fixture-${String(turn)}-${String(callIndex)}`))
    append(({ seq, time }) => ({
      type: 'assistant/message',
      seq,
      time,
      data: {
        turn,
        step: 1,
        message: createAssistantMessage({
          content: calls.map((call, callIndex) => ({
            type: 'tool-call' as const,
            id: callIds[callIndex] as ToolCallId,
            name: call.name,
            arguments: call.arguments,
          })),
          source: { provider: 'fixture', model: 'fixture' },
        }),
        stream: [],
        usage: { inputTokens: 1, outputTokens: 1 },
      },
      surfaceOp: 'append',
    }))
    for (const [callIndex, call] of calls.entries()) {
      const callId = callIds[callIndex] as ToolCallId
      append(({ seq, time }) => ({
        type: 'tool/call',
        seq,
        time,
        data: { turn, step: 1, callId, name: call.name, arguments: call.arguments },
      }))
      append(({ seq, time }) => ({
        type: 'tool/result',
        seq,
        time,
        data: {
          turn,
          step: 1,
          message: createToolResultMessage({
            callId,
            content: [{ type: 'text', text: 'fixture result' }],
            isError: false,
          }),
        },
        surfaceOp: 'append',
      }))
    }
    append(({ seq, time }) => ({ type: 'step/end', seq, time, data: { turn, step: 1 } }))
    append(({ seq, time }) => ({ type: 'turn/end', seq, time, data: { turn, reason: { kind: 'completed' } } }))
  })
  return events
}

/** Build one fixture Session header. */
export function fixtureHeader(id: string, cwd: string, createdAt = 1_000): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt, cwd, isSeeded: false }
}

/** Persist one Session through the mounted backend and release its handle. */
export async function storeSession(
  persistence: SessionPersistence,
  header: SessionHeader,
  events: readonly SessionEvent[],
): Promise<void> {
  const handle = await persistence.create(header)
  try {
    await handle.append(events)
    await handle.flush()
  } finally {
    await handle.close()
  }
}

/** Append more events to one stored Session through the mounted backend. */
export async function appendSession(
  persistence: SessionPersistence,
  sessionId: string,
  events: readonly SessionEvent[],
): Promise<void> {
  const handle = await persistence.open(SessionId(sessionId), 'write')
  try {
    await handle.append(events)
    await handle.flush()
  } finally {
    await handle.close()
  }
}

/** One promotion-gated row the stub child reports. */
export function gatedRow(overrides: Partial<GatedPatternRow> = {}): GatedPatternRow {
  return {
    id: 'pattern-1',
    class: 'script',
    key: 'pwsh(git status) > pwsh(git add) > pwsh(git commit)',
    occurrences: 3,
    sessions: 2,
    score: 5.2,
    failureRate: null,
    ...overrides,
  }
}

/** Build one child summary around a set of gated rows. */
export function scanSummary(rows: readonly GatedPatternRow[] = [gatedRow()], overrides: Partial<ScanSummary> = {}): ScanSummary {
  return {
    run: {
      startedAt: 10,
      finishedAt: 20,
      sessionsScanned: 2,
      eventsScanned: 30,
      newPatterns: rows.length,
      updatedPatterns: 0,
      prunedPatterns: 0,
    },
    refused: 0,
    gated: { rows, truncated: false },
    ...overrides,
  }
}

/** One scripted child run the stub provider serves for one spawn. */
export interface ScriptedScan {
  /** Exit code the child reports. */
  readonly exitCode: number | null
  /** Text the child printed to stdout, already serialized. */
  readonly stdout?: string
  /** Text the child printed to stderr. */
  readonly stderr?: string
  /** Settle `done` only when the pass terminates the child, modelling a scan that outlives its deadline. */
  readonly hang?: boolean
  /** Thrown by `spawn` instead of returning a handle, modelling a refused spawn. */
  readonly spawnFailure?: unknown
  /** Rejection of `done`, modelling a provider that lost the exit facts. */
  readonly doneFailure?: unknown
  /** Leave the collected stdout stream absent. */
  readonly omitStdout?: boolean
}

/**
 * Subprocess provider that records every spawn and serves the next scripted
 * run. It is the external boundary the pass is not allowed to bypass: asserting
 * `spawns.length` proves whether the pass reached the child at all.
 */
export class StubSubprocessRuntime extends SubprocessRuntime {
  /** One recorded spawn request per child the pass started. */
  readonly spawns: SubprocessSpawnSpec[] = []

  /** Spawns the pass terminated, in termination order. */
  readonly terminated: SubprocessSpawnSpec[] = []

  /** Runs served in order; an exhausted script still succeeds with an empty summary. */
  readonly script: ScriptedScan[] = []

  override async terminalEnvironment(): Promise<{ platform: 'posix' }> {
    return { platform: 'posix' }
  }

  override async resolveExecutable(command: string): Promise<string> {
    return `/bin/${command}`
  }

  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.spawns.push(spec)
    const step = this.script.shift() ?? { exitCode: 0, stdout: JSON.stringify(scanSummary()) }
    if (step.spawnFailure !== undefined) throw step.spawnFailure
    const settled = Promise.withResolvers<SubprocessOutcome>()
    const stdout = step.stdout ?? ''
    const stderr = step.stderr ?? ''
    const handle: SubprocessHandle = {
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      control: undefined,
      collected: {
        ...step.omitStdout === true ? {} : { stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) } },
        stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
      },
      done: settled.promise,
      terminate: () => {
        this.terminated.push(spec)
        if (step.hang === true) settled.resolve({ exitCode: null, signal: 'SIGTERM' })
      },
      waitForExit: () => Promise.resolve(true),
    }
    if (step.doneFailure !== undefined) settled.reject(step.doneFailure)
    else if (step.hang !== true) settled.resolve({ exitCode: step.exitCode, signal: null })
    return handle
  }

  override async spawnTerminal(spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    throw new Error(`idle-maintenance does not allocate terminals (${spec.argv.join(' ')})`)
  }
}

/** A booted pass composition with its temporary roots. */
export interface BootedPass extends PassRoots {
  /** The booted context. */
  readonly ctx: Context
  /** The recorded subprocess provider. */
  readonly subprocess: StubSubprocessRuntime
  /** Session id of the agent that owns the pass. */
  readonly owner: string
}

/** Temporary roots one booted composition needs. */
export interface PassRoots {
  /** Temporary root holding the session and storage trees. */
  readonly root: string
  /** Directory the JSONL persistence backend stores Sessions under. */
  readonly sessionsRoot: string
  /** Directory the storage backends write under. */
  readonly storageRoot: string
  /** Fixture workspace the stored Sessions report as their directory. */
  readonly workspace: string
}

/**
 * Create the temporary trees one booted composition needs.
 * @returns absolute, symlink-resolved roots.
 */
export async function createPassRoots(): Promise<PassRoots> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-idle-maintenance-')))
  const workspace = join(root, 'workspace')
  const sessionsRoot = join(root, 'sessions')
  const storageRoot = join(root, 'storage')
  await mkdir(workspace, { recursive: true })
  return { root, sessionsRoot, storageRoot, workspace }
}

/**
 * Mount every service the pass injects, plus the recorded subprocess provider.
 * @param ctx - context that will own the mounted services.
 * @param roots - temporary trees the backends write under.
 */
export async function mountPassComposition(ctx: Context, roots: PassRoots): Promise<void> {
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: roots.storageRoot })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(JsonlPersistence, { root: roots.sessionsRoot })
  await ctx.plugin(StubSubprocessRuntime)
}

/** Options for {@link bootPass}. */
export interface BootPassOptions {
  /** Whether to create the idle owner agent; defaults to `true`. */
  readonly createOwner?: boolean
}

/**
 * Boot the agent spine, the persistence and storage backends, the recorded
 * subprocess provider, and the pass, then create the idle owner agent.
 * @param config - pass configuration merged onto the required fixture values.
 * @param options - whether to create the owner agent.
 * @returns the booted composition; the caller disposes it and removes `root`.
 */
export async function bootPass(config: Partial<Config> = {}, options: BootPassOptions = {}): Promise<BootedPass> {
  const roots = await createPassRoots()
  const owner = 'owner-session'
  const ctx = new Context()
  await mountPassComposition(ctx, roots)
  await ctx.plugin(IdleMaintenanceService, {
    agent: owner,
    sessionsRoot: roots.sessionsRoot,
    storageRoot: roots.storageRoot,
    ...config,
  })
  if (options.createOwner !== false) {
    // The fixture model route lets a spec drive the owner into `running`; no
    // spec that leaves it idle ever reaches the adapter.
    ctx.llm.registerAdapter(['mock'], new MockAdapter(['hang']))
    await ctx.agentLoop.create(SessionId(owner), { provider: 'mock', model: 'mock' })
  }
  const subprocess = ctx.subprocess as StubSubprocessRuntime
  return { ctx, ...roots, subprocess, owner }
}

/** Dispose one booted pass and remove its temporary root. */
export async function disposePass(booted: BootedPass | undefined): Promise<void> {
  if (booted === undefined) return
  await booted.ctx.fiber.dispose()
  await rm(booted.root, { recursive: true, force: true })
}

/**
 * Resolve the fixture's owner agent.
 * @param booted - the booted composition.
 * @returns the live owner agent.
 * @throws when no owner agent is loaded.
 */
export function ownerAgent(booted: BootedPass): Agent {
  const agent = booted.ctx.agents.get(SessionId(booted.owner))
  if (agent === undefined) throw new Error('the fixture owner agent is not loaded')
  return agent
}
