/** Shared persisted-Session fixtures for the context-report specs. */

import {
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { TokenUsage, ToolSchema } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'

/** Advertised schemas of a fixture Session; `write` is never called. */
export const FIXTURE_TOOLS: ToolSchema[] = [
  { name: 'read', description: 'Read a file.', parameters: { type: 'object' } },
  { name: 'bash', description: 'Run a command.', parameters: { type: 'object' } },
  { name: 'write', description: 'Write a file.', parameters: { type: 'object' } },
]

/** Build one fixture header. */
export function fixtureHeader(id: string, createdAt = 1_000, extra: Partial<SessionHeader> = {}): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt, isSeeded: false, ...extra }
}

/** One balanced turn with a tool call, a result, and a final request observation. */
export function fixtureEvents(usage: TokenUsage = { inputTokens: 7, outputTokens: 2, cacheReadTokens: 4 }): SessionEvent[] {
  const events: SessionEvent[] = []
  const seq = (): SessionSeq => SessionSeq(events.length)
  const push = (event: SessionEvent): void => { events.push(event) }
  push({ type: 'turn/start', seq: seq(), time: events.length, data: { turn: 1 } })
  push({ type: 'step/start', seq: seq(), time: events.length, data: { turn: 1, step: 1 } })
  push({
    type: 'request/header',
    seq: seq(),
    time: events.length,
    data: { header: { config: { provider: 'fixture', model: 'fixture' }, tools: FIXTURE_TOOLS }, reason: 'initial' },
  })
  push({
    type: 'system/message',
    seq: seq(),
    time: events.length,
    data: { turn: 1, step: 1, message: createSystemMessage('fixture system prompt') },
    surfaceOp: 'append',
  })
  push({
    type: 'user/message',
    seq: seq(),
    time: events.length,
    data: createUserMessage({ content: [{ type: 'text', text: 'fixture question' }], source: { kind: 'user' } }),
    surfaceOp: 'append',
  })
  // The tool call must be advertised by an assistant message before its tool/call event;
  // the storage relationship validator refuses an unadvertised call.
  push({
    type: 'assistant/message',
    seq: seq(),
    time: events.length,
    data: {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [
          { type: 'text', text: 'fixture answer' },
          { type: 'tool-call', id: ToolCallId('fixture-call'), name: 'read', arguments: '{"file_path":"fixture.txt"}' },
        ],
        source: { provider: 'fixture', model: 'fixture' },
      }),
      stream: [],
      usage,
    },
    surfaceOp: 'append',
  })
  push({
    type: 'tool/call',
    seq: seq(),
    time: events.length,
    data: { turn: 1, step: 1, callId: ToolCallId('fixture-call'), name: 'read', arguments: '{"file_path":"fixture.txt"}' },
  })
  push({
    type: 'tool/result',
    seq: seq(),
    time: events.length,
    data: { turn: 1, step: 1, message: createToolResultMessage({ callId: ToolCallId('fixture-call'), content: [{ type: 'text', text: 'fixture result' }], isError: false }) },
    surfaceOp: 'append',
  })
  push({ type: 'step/end', seq: seq(), time: events.length, data: { turn: 1, step: 1 } })
  push({ type: 'turn/end', seq: seq(), time: events.length, data: { turn: 1, reason: { kind: 'completed' } } })
  return events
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
