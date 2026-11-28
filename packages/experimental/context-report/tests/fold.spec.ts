/**
 * Pure fold behavior over a hand-built v4 event array: component shares,
 * supersession, advertised tools, repeated work, empty steps, cache reads, and
 * the per-metric measurement labels.
 */

import { describe, expect, it } from 'vitest'
import {
  createAssistantMessage,
  createDeveloperMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
  ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { AssistantMessage, AssistantStreamRecord, TokenUsage, ToolSchema } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SurfaceOp, UserMessage } from '@deepseek-ai/dsh-session'
import { CompactionId } from '@deepseek-ai/dsh-compaction'
import { SpillLocator } from '@deepseek-ai/dsh-spill'
import { formatSpillNotice } from '@deepseek-ai/dsh-spill-policy/notice'
import type {} from '@deepseek-ai/dsh-tool-skill'
import { FOCUS_EXACTNESS } from '../src/exactness.ts'
import { buildCorpusAggregate, foldSessionFocus } from '../src/fold.ts'

/** One header for the fixture sessions. */
function header(id: string, createdAt = 1_000): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt, isSeeded: false }
}

/** The advertised schemas; `context_report` is deferred and `write` is never called. */
const TOOLS: ToolSchema[] = [
  { name: 'read', description: 'Read a file.', parameters: { type: 'object' } },
  { name: 'bash', description: 'Run a command.', parameters: { type: 'object' } },
  { name: 'write', description: 'Write a file.', parameters: { type: 'object' } },
  { name: 'context_report', description: 'Report focus.', parameters: { type: 'object' }, deferLoading: true },
]

/** A runtime-context message; its producer declaration is outside this package's build graph. */
function runtimeContext(text: string, form: 'snapshot' | 'notice' = 'snapshot'): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'runtime-context', form, sections: form === 'snapshot' ? [{ name: 'time', text }] : [] } as never,
  })
}

/** A human prompt. */
function human(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** The skill catalog producer's durable message. */
function skillCatalog(text: string, entries: { readonly name: string; readonly description: string }[]): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'skill-catalog', form: 'catalog', entries } })
}

/** A catalog node from an older producer that recorded no entries. */
function legacySkillCatalog(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'skill-catalog', form: 'catalog' } as never })
}

/** An assistant message with one text block and one tool-call block. */
function answer(text: string): AssistantMessage {
  return createAssistantMessage({
    content: [
      { type: 'text', text },
      { type: 'tool-call', id: ToolCallId(`${text}-call`), name: 'read', arguments: '{}' },
    ],
    source: { provider: 'fixture', model: 'fixture' },
  })
}

/** An assistant message carrying no text at all. */
function toolOnly(): AssistantMessage {
  return createAssistantMessage({
    content: [{ type: 'tool-call', id: ToolCallId('only-call'), name: 'bash', arguments: '{}' }],
    source: { provider: 'fixture', model: 'fixture' },
  })
}

/** A tool result message. */
function result(callId: string, text: string) {
  return createToolResultMessage({ callId: ToolCallId(callId), content: [{ type: 'text', text }], isError: false })
}

/** The notice a spilled result keeps in place of the omitted bytes. */
const SPILLED_TEXT = `preview\n\n${formatSpillNotice({ kind: 'exact', count: 4_096 }, { locator: SpillLocator('file:///spill.txt'), retrievalHint: 'Read the stored result.' })}`

/** Build the main fixture in one seq-contiguous pass. */
function mainFixture(): { header: SessionHeader; events: SessionEvent[] } {
  const events: SessionEvent[] = []
  const seq = (): SessionSeq => SessionSeq(events.length)
  const turnStart = (turn: number): void => { events.push({ type: 'turn/start', seq: seq(), time: events.length, data: { turn } }) }
  const turnEnd = (turn: number): void => { events.push({ type: 'turn/end', seq: seq(), time: events.length, data: { turn, reason: { kind: 'completed' } } }) }
  const stepStart = (turn: number, step: number): void => { events.push({ type: 'step/start', seq: seq(), time: events.length, data: { turn, step } }) }
  const stepEnd = (turn: number, step: number): void => { events.push({ type: 'step/end', seq: seq(), time: events.length, data: { turn, step } }) }
  const system = (text: string): void => {
    events.push({ type: 'system/message', seq: seq(), time: events.length, data: { turn: 1, step: 1, message: createSystemMessage(text) }, surfaceOp: 'append' })
  }
  const user = (message: UserMessage, surfaceOp: SurfaceOp = 'append'): void => {
    events.push({ type: 'user/message', seq: seq(), time: events.length, data: message, surfaceOp })
  }
  const developer = (): void => {
    events.push({
      type: 'developer/message',
      seq: seq(),
      time: events.length,
      data: { turn: 1, step: 1, message: createDeveloperMessage({ content: [{ type: 'text', text: 'dev note' }], source: { kind: 'user' } }) },
      surfaceOp: 'append',
    })
  }
  const assistant = (message: AssistantMessage, stream: readonly AssistantStreamRecord[] = [], usage?: TokenUsage): void => {
    events.push({
      type: 'assistant/message',
      seq: seq(),
      time: events.length,
      data: { turn: 1, step: 1, message, stream: [...stream], ...usage === undefined ? {} : { usage } },
      surfaceOp: 'append',
    })
  }
  const attempt = (usage?: TokenUsage): void => {
    events.push({
      type: 'assistant/attempt',
      seq: seq(),
      time: events.length,
      data: {
        turn: 1,
        step: 1,
        stream: usage === undefined ? [] : [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage } }],
      },
    })
  }
  const requestHeader = (): void => {
    events.push({
      type: 'request/header',
      seq: seq(),
      time: events.length,
      data: { header: { config: { provider: 'fixture', model: 'fixture' }, tools: TOOLS }, reason: 'initial' },
    })
  }
  const toolCall = (callId: string, name: string, args: string, turn = 1, step = 1): void => {
    events.push({ type: 'tool/call', seq: seq(), time: events.length, data: { turn, step, callId: ToolCallId(callId), name, arguments: args } })
  }
  const toolResult = (callId: string, text: string): void => {
    events.push({ type: 'tool/result', seq: seq(), time: events.length, data: { turn: 1, step: 1, message: result(callId, text) }, surfaceOp: 'append' })
  }
  const ptcDispatch = (name: string, args: unknown, text: string): void => {
    events.push({
      type: 'tool/ptc-dispatch',
      seq: seq(),
      time: events.length,
      data: { rootCallId: ToolCallId('root'), parentCallId: ToolCallId('root'), subCallId: ToolCallId(`${name}-sub`), name, arguments: args, isError: false, content: [{ type: 'text', text }] },
    })
  }
  const compactionSummary = (shadowedTokenCount: number): void => {
    events.push({
      type: 'compaction/summary',
      seq: seq(),
      time: events.length,
      data: {
        compactionId: CompactionId(`summary-${String(events.length)}`),
        summary: [{ type: 'text', text: 'summary' }],
        shadowedRange: { start: SessionSeq(0), end: SessionSeq(0) },
        shadowedSeqs: [SessionSeq(0)],
        shadowedTokenCount,
        provider: 'fixture',
        model: 'fixture',
      },
    })
  }
  const compactionPrune = (shadowedTokenCount: number): void => {
    events.push({
      type: 'compaction/prune',
      seq: seq(),
      time: events.length,
      data: { shadowedRange: { start: SessionSeq(0), end: SessionSeq(0) }, shadowedSeqs: [SessionSeq(0)], shadowedTokenCount },
    })
  }

  turnStart(1)
  stepStart(1, 1)
  // A resumed log can repeat step/start for the same step; the step stays one entry.
  stepStart(1, 1)
  requestHeader()
  system('system prompt')
  user(human('hello'))
  user(runtimeContext('runtime A'))
  attempt({ inputTokens: 4, outputTokens: 1 })
  // A failed attempt without a usage sample still counts as a request observation.
  attempt()
  user(runtimeContext('runtime B longer'))
  developer()
  user(skillCatalog('<available_skills>\nalpha\nbeta\n</available_skills>', [
    { name: 'alpha', description: 'Alpha skill description' },
    { name: 'beta', description: 'Beta' },
  ]))
  user(runtimeContext('notice only', 'notice'))
  toolCall('c1', 'read', '{"file_path":"a.txt"}')
  toolResult('c1', 'file A contents')
  toolCall('c2', 'read', '{"file_path":"a.txt"}')
  toolResult('c2', 'file A contents')
  assistant(answer('assistant answer'), [], { inputTokens: 10, outputTokens: 5, totalTokens: 20, cacheReadTokens: 3, cacheWriteTokens: 2 })
  stepEnd(1, 1)

  stepStart(1, 2)
  toolCall('c3', 'read', '{', 1, 2)
  toolResult('c3', 'bad')
  toolCall('c4', 'read', 'null', 1, 2)
  toolResult('c4', 'null result')
  toolCall('c5', 'read', '"text"', 1, 2)
  toolResult('c5', 'text result')
  toolCall('c6', 'read', '{"file_path":42}', 1, 2)
  toolResult('c6', 'number result')
  toolCall('c7', 'bash', '{"command":"x"}', 1, 2)
  toolResult('c7', SPILLED_TEXT)
  toolCall('c8', 'read', '{"file_path":"a.txt"}', 1, 2)
  toolResult('c8', 'file A contents')
  toolResult('unmatched', 'orphan result')
  ptcDispatch('bash', { command: 'y' }, 'ptc bash result')
  ptcDispatch('read', { file_path: 'b.txt' }, 'ptc read result')
  compactionSummary(100)
  compactionPrune(50)
  assistant(toolOnly())
  stepEnd(1, 2)
  turnEnd(1)

  user(human('second question'))
  turnStart(2)
  stepStart(2, 1)
  assistant(answer('final answer'))
  stepEnd(2, 1)
  turnEnd(2)

  return { header: header('fold-main'), events }
}

describe('per-tool result cost', () => {
  /** One recorded call and its optional result. */
  interface ToolCallFixture {
    readonly name: string
    readonly callId: string
    readonly text?: string
    readonly isError?: boolean
  }

  /** Build call/result pairs in the supplied order. */
  function toolCostFixture(entries: readonly ToolCallFixture[]): SessionEvent[] {
    const events: SessionEvent[] = []
    let seq = 0
    for (const entry of entries) {
      events.push({
        type: 'tool/call',
        seq: SessionSeq(seq++),
        time: seq,
        data: { turn: 1, step: 1, callId: ToolCallId(entry.callId), name: entry.name, arguments: '{}' },
      })
      if (entry.text === undefined) continue
      events.push({
        type: 'tool/result',
        seq: SessionSeq(seq++),
        time: seq,
        data: {
          turn: 1,
          step: 1,
          message: createToolResultMessage({
            callId: ToolCallId(entry.callId),
            content: [{ type: 'text', text: entry.text }],
            isError: entry.isError === true,
          }),
        },
        surfaceOp: 'append',
      })
    }
    return events
  }

  it('ranks tools by result bytes and attributes their calls, results, and errors', () => {
    const events = toolCostFixture([
      { name: 'read', callId: 'r1', text: 'small' },
      { name: 'bash', callId: 'b1', text: 'a much larger result' },
      { name: 'read', callId: 'r2', text: '', isError: true },
    ])
    const profile = foldSessionFocus(header('fold-tool-cost'), events)
    expect(profile.toolResultCost.map(entry => entry.name)).toEqual(['bash', 'read'])
    expect(profile.toolResultCost[0]).toEqual({
      name: 'bash',
      calls: 1,
      resultBytes: Buffer.byteLength('a much larger result'),
      errors: 0,
      resultCount: 1,
    })
    expect(profile.toolResultCost[1]).toEqual({
      name: 'read',
      calls: 2,
      resultBytes: Buffer.byteLength('small'),
      errors: 1,
      resultCount: 2,
    })
    expect(buildCorpusAggregate([profile]).toolResultCost).toEqual(profile.toolResultCost)
  })

  it('reports the call count for a tool whose call recorded no result', () => {
    const events = toolCostFixture([{ name: 'write', callId: 'w1' }])
    expect(foldSessionFocus(header('fold-tool-no-result'), events).toolResultCost).toEqual([
      { name: 'write', calls: 1, resultBytes: 0, errors: 0, resultCount: 0 },
    ])
  })

  it('partitions result bytes so the per-tool shares sum to 100%', () => {
    const events = toolCostFixture([
      { name: 'read', callId: 'r1', text: 'alpha' },
      { name: 'bash', callId: 'b1', text: 'a longer result' },
      { name: 'grep', callId: 'g1', text: 'two' },
    ])
    const profile = foldSessionFocus(header('fold-tool-share'), events)
    expect(profile.resultBytes.totalBytes).toBeGreaterThan(0)
    const shareTotal = profile.toolResultCost
      .reduce((sum, entry) => sum + entry.resultBytes / profile.resultBytes.totalBytes, 0)
    expect(shareTotal).toBeCloseTo(1, 12)
  })

  it('orders tools by result bytes then name regardless of event order', () => {
    const first = toolCostFixture([
      { name: 'read', callId: 'r', text: 'four' },
      { name: 'bash', callId: 'b', text: 'longer text' },
      { name: 'grep', callId: 'g', text: 'five' },
    ])
    const second = toolCostFixture([
      { name: 'grep', callId: 'g', text: 'five' },
      { name: 'bash', callId: 'b', text: 'longer text' },
      { name: 'read', callId: 'r', text: 'four' },
    ])
    const left = foldSessionFocus(header('fold-order-a'), first).toolResultCost
    const right = foldSessionFocus(header('fold-order-b'), second).toolResultCost
    expect(left.map(entry => entry.name)).toEqual(['bash', 'grep', 'read'])
    expect(left).toEqual(right)
  })
})

describe('foldSessionFocus', () => {
  it('partitions the final request surface and reports exact supersession and tool-surface facts', () => {
    const { header: subject, events } = mainFixture()
    const profile = foldSessionFocus(subject, events)

    expect(profile.sessionId).toBe('fold-main')
    expect(profile.requests).toBe(5)
    expect(profile.contextBytes).toBeGreaterThan(0)

    const components = ['systemPrompt', 'runtimeContext', 'toolResults', 'skillCatalog', 'conversation'] as const
    const byteShareSum = components.reduce((sum, component) => sum + profile.share[component].byteShare, 0)
    const tokenShareSum = components.reduce((sum, component) => sum + profile.share[component].tokenShare, 0)
    expect(byteShareSum).toBeCloseTo(1, 12)
    expect(tokenShareSum).toBeCloseTo(1, 12)
    expect(profile.share.runtimeContext.bytes).toBe(
      Buffer.byteLength('runtime A') + Buffer.byteLength('runtime B longer') + Buffer.byteLength('notice only'),
    )
    expect(profile.share.skillCatalog.bytes).toBe(Buffer.byteLength('<available_skills>\nalpha\nbeta\n</available_skills>'))

    expect(profile.supersededRuntimeContext).toEqual({ count: 1, bytes: Buffer.byteLength('runtime A') })
    expect(profile.toolSurface).toMatchObject({ advertisedCount: 4, deferredCount: 1, neverCalledCount: 2 })
    expect(profile.toolSurface.neverCalledNames).toEqual(['context_report', 'write'])
    expect(profile.toolSurface.schemaBytes).toBe(Buffer.byteLength(JSON.stringify(TOOLS)))

    expect(profile.skillCatalog).toEqual({
      entryCount: 2,
      descriptionBytes: Buffer.byteLength('Alpha skill description') + Buffer.byteLength('Beta'),
    })
    expect(profile.resultBytes.spilledCount).toBe(1)
    expect(profile.resultBytes.count).toBe(11)
    expect(profile.resultBytes.largest).toHaveLength(5)
    expect(profile.resultBytes.largest[0]?.name).toBe('bash')
    expect(profile.resultBytes.largest[0]?.bytes).toBe(Buffer.byteLength(SPILLED_TEXT))
  })

  it('counts repeated identical calls, repeated reads, and steps with no tool call', () => {
    const { header: subject, events } = mainFixture()
    expect(foldSessionFocus(subject, events).waste).toEqual({
      repeatedCalls: 2,
      repeatedCallGroups: 1,
      repeatedReads: 2,
      emptySteps: 1,
    })
  })

  it('sums disjoint provider usage and derives the cache-read share', () => {
    const { header: subject, events } = mainFixture()
    const tokens = foldSessionFocus(subject, events).tokens
    expect(tokens).toMatchObject({
      inputTokens: 14,
      outputTokens: 6,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      totalTokens: 25,
    })
    expect(tokens.cacheReadShare).toBeCloseTo(3 / 19, 12)
  })

  it('sums both compaction records and their heuristic shadow prices', () => {
    const { header: subject, events } = mainFixture()
    expect(foldSessionFocus(subject, events).compaction).toEqual({
      count: 2,
      summaries: 1,
      prunes: 1,
      shadowedTokenCount: 150,
    })
  })

  it('labels every metric and marks token shares as approximate', () => {
    const { header: subject, events } = mainFixture()
    const profile = foldSessionFocus(subject, events)
    expect(profile.exactness).toEqual(FOCUS_EXACTNESS)
    for (const [metric, label] of Object.entries(profile.exactness)) {
      expect(['exact', 'approximate']).toContain(label)
      expect(label.length, metric).toBeGreaterThan(0)
    }
    expect(profile.exactness['share.bytes']).toBe('exact')
    expect(profile.exactness['share.tokens']).toBe('approximate')
    expect(profile.exactness['compaction.shadowedTokenCount']).toBe('approximate')
  })

  it('reports zeroed metrics for a Session with no request observation', () => {
    const profile = foldSessionFocus(header('fold-empty'), [{ type: 'turn/start', seq: SessionSeq(0), time: 0, data: { turn: 1 } }])
    expect(profile.requests).toBe(0)
    expect(profile.contextBytes).toBe(0)
    expect(profile.share.conversation).toEqual({ bytes: 0, byteShare: 0, tokens: 0, tokenShare: 0 })
    expect(profile.toolSurface.advertisedCount).toBe(0)
    expect(profile.toolSurface.schemaBytes).toBe(0)
    expect(profile.skillCatalog).toEqual({ entryCount: 0, descriptionBytes: 0 })
    expect(profile.resultBytes.largest).toEqual([])
    expect(profile.tokens).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      cacheReadShare: 0,
    })
  })

  it('reports no catalog cost for a legacy catalog node without entries', () => {
    const events: SessionEvent[] = [
      { type: 'user/message', seq: SessionSeq(0), time: 0, data: legacySkillCatalog('legacy'), surfaceOp: 'append' },
      { type: 'assistant/message', seq: SessionSeq(1), time: 1, data: { turn: 1, step: 1, message: toolOnly(), stream: [] }, surfaceOp: 'append' },
    ]
    expect(foldSessionFocus(header('fold-legacy'), events).skillCatalog).toEqual({ entryCount: 0, descriptionBytes: 0 })
  })

  it('splices a replacement over the cited surface nodes', () => {
    const events: SessionEvent[] = [
      { type: 'system/message', seq: SessionSeq(0), time: 0, data: { turn: 1, step: 1, message: createSystemMessage('prompt') }, surfaceOp: 'append' },
      { type: 'user/message', seq: SessionSeq(1), time: 1, data: human('old question'), surfaceOp: 'append' },
      { type: 'assistant/message', seq: SessionSeq(2), time: 2, data: { turn: 1, step: 1, message: answer('first'), stream: [] }, surfaceOp: 'append' },
      {
        type: 'user/message',
        seq: SessionSeq(3),
        time: 3,
        data: human('summary'),
        surfaceOp: { op: 'replace', startSeq: SessionSeq(1), endSeq: SessionSeq(1) },
        sourceEventSeqs: [SessionSeq(1)],
      },
      { type: 'assistant/message', seq: SessionSeq(4), time: 4, data: { turn: 1, step: 1, message: answer('second'), stream: [] }, surfaceOp: 'append' },
    ]
    const profile = foldSessionFocus(header('fold-replace'), events)
    // The replacement shadows only the cited user node; the assistant message is outside the range.
    expect(profile.share.conversation.bytes).toBe(Buffer.byteLength('summary') + Buffer.byteLength('first'))
    expect(profile.share.systemPrompt.bytes).toBe(Buffer.byteLength('prompt'))
  })

  it('appends a replacement whose cited nodes are outside the analyzed window', () => {
    const events: SessionEvent[] = [
      { type: 'assistant/message', seq: SessionSeq(5), time: 5, data: { turn: 1, step: 1, message: answer('child'), stream: [] }, surfaceOp: 'append' },
      {
        type: 'user/message',
        seq: SessionSeq(6),
        time: 6,
        data: human('replacement'),
        surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) },
        sourceEventSeqs: [SessionSeq(0)],
      },
      { type: 'assistant/message', seq: SessionSeq(7), time: 7, data: { turn: 1, step: 1, message: toolOnly(), stream: [] }, surfaceOp: 'append' },
    ]
    const profile = foldSessionFocus(header('fold-child'), events)
    // An out-of-window replacement target appends, so both surviving nodes remain.
    expect(profile.share.conversation.bytes).toBe(Buffer.byteLength('child') + Buffer.byteLength('replacement'))
  })
})
