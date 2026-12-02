/** Shared persisted-Session fixtures and compositions for the repetition-miner specs. */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import RepetitionMinerService from '../src/index.ts'
import type { PatternSource } from '../src/types.ts'
import * as RepetitionMinerTools from '../src/tools.ts'

/** One tool call a fixture turn makes. */
export interface CallSpec {
  /** Recorded tool name. */
  readonly name: string
  /** Recorded raw `arguments` JSON. */
  readonly arguments: string
}

/** One fixture turn: one step whose calls run in order, then the turn's end reason. */
export interface TurnSpec {
  /** Calls made in this turn's single step. */
  readonly calls: readonly CallSpec[]
  /** How the turn ends; defaults to `completed`. */
  readonly end?: 'completed' | 'blocked'
  /** Human prompt recorded inside this turn; the first turn defaults to `fixture question`. */
  readonly prompt?: string
  /** Synthetic (non-human) user-role message recorded inside this turn. */
  readonly injection?: string
}

/** A booted miner composition with its temporary roots. */
export interface BootedStack {
  /** The booted context. */
  readonly ctx: Context
  /** Temporary root holding the session and storage trees. */
  readonly root: string
  /** Workspace directory fixture Sessions work in. */
  readonly workspace: string
  /** Directory the JSONL persistence backend stores Sessions under. */
  readonly sessionsRoot: string
  /** Directory the storage backends write under. */
  readonly storageRoot: string
}

/** Where one generated log starts in the Session it belongs to. */
export interface SessionEventsOptions {
  /** Event time of the first event, in Unix epoch milliseconds; defaults to 1000. */
  readonly startTime?: number
  /** Turn number of the first generated turn; defaults to 1. An append starts at 2 or later. */
  readonly firstTurn?: number
  /** Sequence of the first event; defaults to 0. An append starts at the stored event count. */
  readonly firstSeq?: number
}

/**
 * Build a valid one-step-per-turn Session log.
 *
 * A log that starts at the first turn opens the surface with a system message
 * (the protected head) and one user message; every turn is turn/start,
 * step/start, the assistant message that advertises this turn's calls, one
 * `tool/call` per call, one `tool/result` per call, step/end, turn/end. Event
 * times increase by one millisecond per event from `startTime`, so a spec can
 * relate `firstSeen` and `lastSeen` to exact event times.
 *
 * @param turns - turns to emit, in order.
 * @param options - starting time, turn number, and sequence number.
 * @returns the balanced event list, contiguous from `firstSeq`.
 */
export function sessionEvents(turns: readonly TurnSpec[], options: SessionEventsOptions = {}): SessionEvent[] {
  const startTime = options.startTime ?? 1_000
  const firstTurn = options.firstTurn ?? 1
  const firstSeq = options.firstSeq ?? 0
  const events: SessionEvent[] = []
  const append = (build: (position: { seq: SessionSeq; time: number }) => SessionEvent): void => {
    events.push(build({ seq: SessionSeq(firstSeq + events.length), time: startTime + events.length }))
  }
  turns.forEach((turn, index) => {
    const turnNumber = firstTurn + index
    const opensLog = index === 0 && turnNumber === 1
    append(({ seq, time }) => ({
      type: 'turn/start', seq, time, data: { turn: turnNumber },
    }))
    append(({ seq, time }) => ({ type: 'step/start', seq, time, data: { turn: turnNumber, step: 1 } }))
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
        data: { turn: turnNumber, step: 1, message: createSystemMessage('fixture system prompt') },
        surfaceOp: 'append',
      }))
    }
    if (opensLog || turn.prompt !== undefined) {
      const text = turn.prompt ?? 'fixture question'
      append(({ seq, time }) => ({
        type: 'user/message',
        seq,
        time,
        data: createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
        surfaceOp: 'append',
      }))
    }
    if (turn.injection !== undefined) {
      append(({ seq, time }) => ({
        type: 'user/message',
        seq,
        time,
        data: createUserMessage({ content: [{ type: 'text', text: turn.injection ?? '' }], source: { kind: 'system-prompt' } }),
        surfaceOp: 'append',
      }))
    }
    const callIds = turn.calls.map((_call, callIndex) => ToolCallId(`fixture-${String(turnNumber)}-${String(callIndex)}`))
    append(({ seq, time }) => ({
      type: 'assistant/message',
      seq,
      time,
      data: {
        turn: turnNumber,
        step: 1,
        message: createAssistantMessage({
          content: turn.calls.map((call, callIndex) => ({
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
    turn.calls.forEach((call, callIndex) => {
      const callId = callIds[callIndex] as ToolCallId
      append(({ seq, time }) => ({
        type: 'tool/call',
        seq,
        time,
        data: { turn: turnNumber, step: 1, callId, name: call.name, arguments: call.arguments },
      }))
      append(({ seq, time }) => ({
        type: 'tool/result',
        seq,
        time,
        data: {
          turn: turnNumber,
          step: 1,
          message: createToolResultMessage({
            callId,
            content: [{ type: 'text', text: 'fixture result' }],
            isError: false,
          }),
        },
        surfaceOp: 'append',
      }))
    })
    append(({ seq, time }) => ({ type: 'step/end', seq, time, data: { turn: turnNumber, step: 1 } }))
    append(({ seq, time }) => ({
      type: 'turn/end',
      seq,
      time,
      data: {
        turn: turnNumber,
        reason: turn.end === 'blocked' ? { kind: 'blocked' } : { kind: 'completed' },
      },
    }))
  })
  return events
}

/** A subagent child log with an inherited prefix and its own calls. */
export interface ChildLog {
  /** The complete child log, inherited prefix included. */
  readonly events: SessionEvent[]
  /** Exact inherited prefix length the stored header records. */
  readonly inheritedEventCount: number
}

/**
 * Build a subagent child log: a four-event inherited prefix, the inherited-cut
 * marker, then one child-owned step that makes `calls`.
 * @param calls - child-owned calls in the child's open turn.
 * @param startTime - event time of the first event, in Unix epoch milliseconds.
 * @param prompt - child-owned human prompt recorded after the inherited cut, if any.
 * @returns the log and the inherited prefix length.
 */
export function childSessionEvents(calls: readonly CallSpec[], startTime = 1_000, prompt?: string): ChildLog {
  const events: SessionEvent[] = []
  const append = (build: (position: { seq: SessionSeq; time: number }) => SessionEvent): void => {
    events.push(build({ seq: SessionSeq(events.length), time: startTime + events.length }))
  }
  append(({ seq, time }) => ({ type: 'turn/start', seq, time, data: { turn: 1 } }))
  append(({ seq, time }) => ({ type: 'step/start', seq, time, data: { turn: 1, step: 1 } }))
  append(({ seq, time }) => ({
    type: 'system/message',
    seq,
    time,
    data: { turn: 1, step: 1, message: createSystemMessage('inherited prompt') },
    surfaceOp: 'append',
  }))
  append(({ seq, time }) => ({
    type: 'user/message',
    seq,
    time,
    data: createUserMessage({ content: [{ type: 'text', text: 'inherited question' }], source: { kind: 'user' } }),
    surfaceOp: 'append',
  }))
  const inheritedEventCount = events.length
  append(({ seq, time }) => ({ type: 'session/end-seed', seq, time, data: { inherited: true } }))
  if (prompt !== undefined) {
    append(({ seq, time }) => ({
      type: 'user/message',
      seq,
      time,
      data: createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }),
      surfaceOp: 'append',
    }))
  }
  const callIds = calls.map((_call, callIndex) => ToolCallId(`fixture-child-${String(callIndex)}`))
  append(({ seq, time }) => ({
    type: 'assistant/message',
    seq,
    time,
    data: {
      turn: 1,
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
  calls.forEach((call, callIndex) => {
    const callId = callIds[callIndex] as ToolCallId
    append(({ seq, time }) => ({
      type: 'tool/call',
      seq,
      time,
      data: { turn: 1, step: 1, callId, name: call.name, arguments: call.arguments },
    }))
    append(({ seq, time }) => ({
      type: 'tool/result',
      seq,
      time,
      data: {
        turn: 1,
        step: 1,
        message: createToolResultMessage({
          callId,
          content: [{ type: 'text', text: 'child result' }],
          isError: false,
        }),
      },
      surfaceOp: 'append',
    }))
  })
  append(({ seq, time }) => ({ type: 'step/end', seq, time, data: { turn: 1, step: 1 } }))
  append(({ seq, time }) => ({ type: 'turn/end', seq, time, data: { turn: 1, reason: { kind: 'completed' } } }))
  return { events, inheritedEventCount }
}

/** Build one fixture Session header. */
export function fixtureHeader(id: string, cwd: string, createdAt = 1_000): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt, cwd, isSeeded: false }
}

/** Build one subagent child header. */
export function childHeader(id: string, parent: string, cwd: string, createdAt = 500): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt,
    cwd,
    isSeeded: true,
    parentSession: SessionId(parent),
    origin: 'subagent',
    delegationDepth: 1,
  }
}

/** Persist one Session through the mounted backend and release its handle. */
export async function storeSession(
  persistence: SessionPersistence,
  header: SessionHeader,
  events: readonly SessionEvent[],
  inheritedEventCount?: number,
): Promise<void> {
  const handle = await persistence.create(header, inheritedEventCount === undefined
    ? undefined
    : { inheritedEventCount: SessionLogOffset(inheritedEventCount) })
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

/** Create one temporary composition root with its workspace, session, and storage trees. */
export async function createStackRoot(): Promise<{ root: string; workspace: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-repetition-miner-')))
  const workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  return { root, workspace }
}

/**
 * Boot the persistence backend, the storage backends, and the miner service.
 * @param root - temporary root from {@link createStackRoot}.
 * @param workspace - workspace directory from {@link createStackRoot}.
 * @param config - optional source, table cap, eviction order, and per-Session entry cap; the source
 * defaults to `tool-sequence`, so these fixtures exercise the old extraction unless a spec asks otherwise.
 * @returns the booted stack; the caller disposes it and removes `root`.
 */
export async function bootMinerStack(
  root: string,
  workspace: string,
  config?: MinerConfig,
): Promise<BootedStack> {
  const ctx = new Context()
  const sessionsRoot = join(root, 'sessions')
  const storageRoot = join(root, 'storage')
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: storageRoot })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(JsonlPersistence, { root: sessionsRoot })
  await ctx.plugin(RepetitionMinerService, minerConfig(config))
  return { ctx, root, workspace, sessionsRoot, storageRoot }
}

/** Miner settings one spec may override; the source defaults to `tool-sequence`. */
export interface MinerConfig {
  /** Extraction to mine; defaults to `tool-sequence`. */
  readonly source?: PatternSource
  /** Maximum accumulated records. */
  readonly maxPatterns?: number
  /** Eviction order at the cap. */
  readonly pruneLowestScore?: boolean
  /** Maximum distinct entries one Session may add. */
  readonly maxWindowsPerSession?: number
}

/**
 * Fill the source default so the fixture stacks keep exercising both extractions.
 * @param config - spec overrides, if any.
 * @returns the plugin configuration with a source.
 */
function minerConfig(config: MinerConfig | undefined): Required<Pick<MinerConfig, 'source'>> & MinerConfig {
  return { ...config, source: config?.source ?? 'tool-sequence' }
}

/**
 * Boot the same stack plus the tool registry and the `repetition_report` tool.
 * @param root - temporary root from {@link createStackRoot}.
 * @param workspace - workspace directory from {@link createStackRoot}.
 * @param config - optional source, table cap, eviction order, and per-Session entry cap; the source defaults to `tool-sequence`.
 * @returns the booted stack with the tool mounted.
 */
export async function bootToolStack(root: string, workspace: string, config?: MinerConfig): Promise<BootedStack> {
  const ctx = new Context()
  const sessionsRoot = join(root, 'sessions')
  const storageRoot = join(root, 'storage')
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: storageRoot })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(JsonlPersistence, { root: sessionsRoot })
  await ctx.plugin(RepetitionMinerService, minerConfig(config))
  await ctx.plugin(RepetitionMinerTools)
  return { ctx, root, workspace, sessionsRoot, storageRoot }
}

/** Dispose one booted stack and remove its temporary root. */
export async function disposeStack(stack: BootedStack | undefined): Promise<void> {
  if (stack === undefined) return
  await stack.ctx.fiber.dispose()
  await rm(stack.root, { recursive: true, force: true })
}

/** A shell call whose command shape is the fixture's git sequence. */
export function shellCall(command: string): CallSpec {
  return { name: 'pwsh', arguments: JSON.stringify({ command, description: `Run ${command}` }) }
}

/** A read call for one workspace-relative file. */
export function readCall(workspace: string, relative: string): CallSpec {
  return { name: 'read', arguments: JSON.stringify({ file_path: join(workspace, relative) }) }
}

/** An edit call for one workspace-relative file with fixed replacement text. */
export function editCall(workspace: string, relative: string): CallSpec {
  return {
    name: 'edit',
    arguments: JSON.stringify({ file_path: join(workspace, relative), old_string: 'old', new_string: 'new' }),
  }
}

/** The three-step shell sequence the script fixture repeats. */
export const SHELL_SEQUENCE: readonly CallSpec[] = [
  shellCall('git status'),
  shellCall('git add .'),
  shellCall('git commit -m "fixture commit"'),
]

/** The three-step read/edit/test sequence the skill fixture repeats. */
export function judgementSequence(workspace: string): readonly CallSpec[] {
  return [readCall(workspace, 'src/app.ts'), editCall(workspace, 'src/app.ts'), shellCall('npm test')]
}
