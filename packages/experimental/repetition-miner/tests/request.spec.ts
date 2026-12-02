/**
 * The `user-request` source: prompt normalisation, deterministic clustering,
 * request-to-solution pairing, the classification ladder, incremental
 * accumulation across Sessions, the table cap, and the source switch. Every
 * composition lives under a temporary root, so no spec reads the developer's
 * DSH home.
 */

import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  applyRequestOccurrence,
  classifyCluster,
  clusterRequests,
  compareShapeRecency,
  createRequestAccumulator,
  normaliseRequest,
  observeRequests,
  provisionalClass,
  requestShapeId,
  requestSimilarity,
  requestTokens,
  toRequestAccumulator,
  toRequestShapeRecord,
} from '../src/request.ts'
import type { RequestOccurrence } from '../src/request.ts'
import type { PatternStep, RequestShapeRecord } from '../src/types.ts'
import {
  bootMinerStack,
  childHeader,
  childSessionEvents,
  createStackRoot,
  editCall,
  fixtureHeader,
  readCall,
  sessionEvents,
  shellCall,
  storeSession,
  appendSession,
  disposeStack,
} from './support.ts'
import type { BootedStack, CallSpec, TurnSpec } from './support.ts'

let stacks: BootedStack[] = []
let roots: string[] = []
let root = ''
let workspace = ''

beforeEach(async () => {
  const created = await createStackRoot()
  roots.push(created.root)
  root = created.root
  workspace = created.workspace
})

afterEach(async () => {
  for (const stack of stacks) await disposeStack(stack)
  stacks = []
  for (const path of roots) await rm(path, { recursive: true, force: true })
  roots = []
})

/** Boot one request-source composition on the current temporary root. */
async function boot(config?: { maxPatterns?: number; pruneLowestScore?: boolean; maxWindowsPerSession?: number }): Promise<BootedStack> {
  const stack = await bootMinerStack(root, workspace, { ...config, source: 'user-request' })
  stacks.push(stack)
  return stack
}

/** One occurrence of a hand-built request shape. */
function occurrenceOf(
  shape: string,
  sessionId: string,
  seq: number,
  time: number,
  steps: readonly PatternStep[] = [],
  turn = 1,
): RequestOccurrence {
  return { id: requestShapeId(shape), shape, sessionId: SessionId(sessionId), turn, seq, time, steps, outcome: 'completed' }
}

/** One occurrence whose turn recorded no closer, so it contributes no outcome. */
function occurrenceWithoutOutcome(shape: string, sessionId: string, seq: number, time: number): RequestOccurrence {
  return { id: requestShapeId(shape), shape, sessionId: SessionId(sessionId), turn: 1, seq, time, steps: [], outcome: undefined }
}

/** Accumulate one request shape from its occurrences and return its stored record. */
function shapeOf(
  shape: string,
  occurrences: readonly { session: string; steps?: readonly PatternStep[]; time?: number }[],
): RequestShapeRecord {
  const first = occurrences[0]
  if (first === undefined) throw new Error('a shape needs at least one occurrence')
  const accumulator = createRequestAccumulator(occurrenceOf(shape, first.session, 0, first.time ?? 1_000, first.steps ?? []))
  occurrences.forEach((entry, index) => {
    applyRequestOccurrence(accumulator, occurrenceOf(shape, entry.session, index, entry.time ?? 1_000 + index, entry.steps ?? []))
  })
  return toRequestShapeRecord(accumulator)
}
/** One step pair for hand-built handling lists. */
function step(name: string, normalised = '{}'): PatternStep {
  return { name, normalised }
}

describe('normaliseRequest', () => {
  it('lowercases and collapses whitespace', () => {
    expect(normaliseRequest('  Fix\tThe   BUG  ')).toBe('fix the bug')
  })

  it('masks absolute Windows and POSIX paths and keeps URLs', () => {
    expect(normaliseRequest('open C:\\Projects\\app\\src\\index.ts now')).toBe('open <path> now')
    expect(normaliseRequest('check /home/user/project/config.json later')).toBe('check <path> later')
    expect(normaliseRequest('what is at https://example.com/api/v1/status')).toBe('what is at https://example.com/api/v1/status')
  })

  it('masks UUIDs, dates, hexadecimal ids, and bare numbers to their tokens', () => {
    expect(normaliseRequest('session 123e4567-e89b-12d3-a456-426614174000 broke on 2026-11-27 at 10:30 with digest deadbeefdeadbeef and 42 items'))
      .toBe('session <id> broke on <date> at <num>:<num> with digest <id> and <num> items')
  })

  it('masks a digits-only token of eight or more characters as an id, not a number', () => {
    expect(normaliseRequest('ticket 20261202 is closed')).toBe('ticket <id> is closed')
  })

  it('strips leading fillers and trailing politeness with their punctuation', () => {
    expect(normaliseRequest('Hello, can you please run the tests?')).toBe('run the tests')
    expect(normaliseRequest('run the tests please')).toBe('run the tests')
    expect(normaliseRequest('Run the tests, thank you.')).toBe('run the tests')
    expect(normaliseRequest('please')).toBeUndefined()
    expect(normaliseRequest('thanks!')).toBeUndefined()
  })

  it('keeps a prompt whose only content is a token', () => {
    expect(normaliseRequest('12345')).toBe('<num>')
  })

  it('returns nothing for a prompt with no token left', () => {
    expect(normaliseRequest('...')).toBeUndefined()
    expect(normaliseRequest('   ')).toBeUndefined()
  })

  it('caps a long prompt and keeps the cap marker', () => {
    const shape = normaliseRequest('word '.repeat(200))
    expect(shape).toBeDefined()
    expect(shape?.length).toBe(400)
    expect(shape?.endsWith('…')).toBe(true)
  })
})

describe('requestTokens and requestSimilarity', () => {
  it('keeps placeholders and file names as single tokens, dropping punctuation', () => {
    expect([...requestTokens('read src/app.ts, then <num>!')].sort()).toEqual(['<num>', 'read', 'src/app.ts', 'then'])
  })

  it('measures token-set Jaccard similarity', () => {
    const left = requestTokens('update the project memory')
    const right = requestTokens('update the project memory now')
    // Four shared tokens over five in either set.
    expect(requestSimilarity(left, right)).toBeCloseTo(0.8)
    expect(requestSimilarity(left, requestTokens('run the tests'))).toBeLessThan(0.8)
  })
})

describe('clusterRequests', () => {
  it('groups shapes at the documented threshold and keeps different requests apart', () => {
    const clusters = clusterRequests([
      shapeOf('update the project memory', [{ session: 'session-a' }, { session: 'session-a' }]),
      shapeOf('update the project memory now', [{ session: 'session-b' }]),
      shapeOf('run the tests', [{ session: 'session-b' }, { session: 'session-b' }]),
    ])
    expect(clusters).toHaveLength(2)
    expect(clusters.map(cluster => cluster.memberIds.length)).toEqual([2, 1])
    expect(clusters[0]?.record.occurrences).toBe(3)
    expect(clusters[0]?.record.sessions.map(String)).toEqual(['session-a', 'session-b'])
  })

  it('produces identical clusters for the same shapes in any order', () => {
    const shapes = [
      shapeOf('update the project memory', [{ session: 'session-b' }, { session: 'session-a' }]),
      shapeOf('update the project memory now', [{ session: 'session-b' }]),
      shapeOf('run the tests', [{ session: 'session-a' }]),
    ]
    expect(clusterRequests([...shapes].reverse())).toEqual(clusterRequests(shapes))
  })

  it('keeps the evidence sorted by Session then sequence and bounded to five entries', () => {
    const [cluster] = clusterRequests([shapeOf('run the tests', [
      { session: 'session-b' }, { session: 'session-a' }, { session: 'session-a' },
      { session: 'session-a' }, { session: 'session-a' }, { session: 'session-a' }, { session: 'session-a' },
    ])])
    expect(cluster?.record.evidence).toHaveLength(5)
    expect(cluster?.record.evidence.map(entry => String(entry.sessionId))).toEqual(['session-a', 'session-a', 'session-a', 'session-a', 'session-a'])
    const seqs = cluster?.record.evidence.map(entry => entry.seq) ?? []
    expect(seqs).toEqual([...seqs].sort((left, right) => left - right))
  })

  it('keeps two shapes with the same token set apart by their text order', () => {
    const clusters = clusterRequests([
      shapeOf('fix the bug', [{ session: 'session-a' }]),
      shapeOf('the bug fix', [{ session: 'session-b' }]),
    ])
    expect(clusters).toHaveLength(1)
    expect(clusters[0]?.memberIds).toHaveLength(2)
  })

  it('marks a cluster whose members disagree as variable handling', () => {
    const [cluster] = clusterRequests([
      shapeOf('run the unit tests now', [{ session: 'session-a', steps: [step('pwsh', 'npm test')] }]),
      shapeOf('run the unit tests', [{ session: 'session-b', steps: [step('read')] }]),
    ])
    expect(cluster?.record.class).toBe('note')
    expect(cluster?.record.rule).toBe('variable-handling')
  })

  it('leaves the failure fraction absent when no member recorded a turn outcome', () => {
    const first = occurrenceWithoutOutcome('what happened here', 'session-a', 0, 1_000)
    const accumulator = createRequestAccumulator(first)
    applyRequestOccurrence(accumulator, first)
    applyRequestOccurrence(accumulator, occurrenceWithoutOutcome('what happened here', 'session-a', 1, 1_001))
    const [cluster] = clusterRequests([toRequestShapeRecord(accumulator)])
    expect(cluster?.record.attributedOccurrences).toBe(0)
    expect(cluster?.record.failureRate).toBeUndefined()
  })
})

describe('classifyCluster', () => {
  it('classifies one fixed shell handling as a script and one fixed tool call as a tool', () => {
    expect(classifyCluster(true, false, true, [step('pwsh', 'npm test')])).toEqual({ class: 'script', rule: 'fixed-command' })
    expect(classifyCluster(true, false, true, [step('read')])).toEqual({ class: 'tool', rule: 'fixed-tool' })
    expect(classifyCluster(true, false, true, [step('read'), step('edit')])).toEqual({ class: 'skill', rule: 'stable-handling' })
  })

  it('classifies a stable name sequence over varying content as a skill', () => {
    expect(classifyCluster(false, false, true, [step('read'), step('edit')])).toEqual({ class: 'skill', rule: 'stable-handling' })
  })

  it('classifies a varying handling as a note and a request with no tool call as a note', () => {
    expect(classifyCluster(false, false, false, [step('read')])).toEqual({ class: 'note', rule: 'variable-handling' })
    expect(classifyCluster(true, true, true, [])).toEqual({ class: 'note', rule: 'no-handling' })
  })
})

describe('provisionalClass', () => {
  it('suggests the class a shape alone implies, for eviction order', () => {
    const shellShape = createRequestAccumulator(occurrenceOf('run the tests', 'session-a', 0, 1_000, [step('pwsh', 'npm test')]))
    expect(provisionalClass(shellShape)).toBe('script')
    const toolShape = createRequestAccumulator(occurrenceOf('read the config', 'session-a', 0, 1_000, [step('read')]))
    expect(provisionalClass(toolShape)).toBe('tool')
    const skillShape = createRequestAccumulator(occurrenceOf('fix the test', 'session-a', 0, 1_000, [step('read'), step('edit')]))
    expect(provisionalClass(skillShape)).toBe('skill')
    const emptyShape = createRequestAccumulator(occurrenceOf('what is this', 'session-a', 0, 1_000, []))
    expect(provisionalClass(emptyShape)).toBe('note')
    applyRequestOccurrence(emptyShape, occurrenceOf('what is this', 'session-a', 1, 1_001, [step('pwsh')]))
    expect(provisionalClass(emptyShape)).toBe('note')
  })
})

describe('request accumulators', () => {
  it('promotes the most frequent handling and keeps the rest as alternatives', () => {
    const first = occurrenceOf('fix it', 'session-a', 0, 1_000, [step('read')])
    const accumulator = createRequestAccumulator(first)
    applyRequestOccurrence(accumulator, first)
    applyRequestOccurrence(accumulator, occurrenceOf('fix it', 'session-a', 1, 1_001, [step('read')]))
    applyRequestOccurrence(accumulator, occurrenceOf('fix it', 'session-a', 2, 1_002, [step('pwsh', 'npm test')]))
    applyRequestOccurrence(accumulator, occurrenceOf('fix it', 'session-a', 3, 1_003, [step('grep')]))
    const record = toRequestShapeRecord(accumulator)
    expect(record.handling).toBe('variable')
    expect(record.primary.steps.map(entry => entry.name)).toEqual(['read'])
    expect(record.primary.occurrences).toBe(2)
    // A less frequent alternative never displaces the primary, and the two sort by identity.
    expect(record.alternatives.map(solution => solution.occurrences)).toEqual([1, 1])
    expect(toRequestAccumulator(record).primary.id).toBe(record.primary.id)
    expect(toRequestAccumulator(record).alternatives.size).toBe(2)
  })

  it('promotes an alternative that overtakes the primary', () => {
    const shellOccurrence = occurrenceOf('fix it', 'session-a', 0, 1_000, [step('pwsh')])
    const accumulator = createRequestAccumulator(shellOccurrence)
    applyRequestOccurrence(accumulator, shellOccurrence)
    applyRequestOccurrence(accumulator, occurrenceOf('fix it', 'session-a', 1, 1_001, [step('read')]))
    applyRequestOccurrence(accumulator, occurrenceOf('fix it', 'session-a', 2, 1_002, [step('read')]))
    const record = toRequestShapeRecord(accumulator)
    expect(record.primary.steps.map(entry => entry.name)).toEqual(['read'])
    expect(record.primary.occurrences).toBe(2)
    expect(record.alternatives.map(solution => solution.occurrences)).toEqual([1])
  })

  it('orders eviction by recency and breaks a recency tie by id', () => {
    const early = createRequestAccumulator(occurrenceOf('first request', 'session-a', 0, 1_000))
    applyRequestOccurrence(early, occurrenceOf('first request', 'session-a', 0, 1_000))
    const late = createRequestAccumulator(occurrenceOf('second request', 'session-a', 0, 2_000))
    applyRequestOccurrence(late, occurrenceOf('second request', 'session-a', 0, 2_000))
    expect(compareShapeRecency(early, late)).toBeLessThan(0)
    const tie = createRequestAccumulator(occurrenceOf('third request', 'session-b', 0, 2_000))
    applyRequestOccurrence(tie, occurrenceOf('third request', 'session-b', 0, 2_000))
    expect(compareShapeRecency(late, tie)).not.toBe(0)
  })

  it('keeps one name sequence across different content as handling names', () => {
    const first = occurrenceOf('fix it', 'session-a', 0, 1_000, [step('read', 'a')])
    const accumulator = createRequestAccumulator(first)
    applyRequestOccurrence(accumulator, first)
    applyRequestOccurrence(accumulator, occurrenceOf('fix it', 'session-a', 1, 1_001, [step('read', 'b')]))
    const record = toRequestShapeRecord(accumulator)
    expect(record.handling).toBe('names')
    expect(record.primary.names).toBe('read')
    expect(record.alternatives).toHaveLength(1)
  })

  it('breaks a frequency tie by solution id, so accumulation order does not decide the primary', () => {
    const read = occurrenceOf('fix it', 'session-a', 0, 1_000, [step('read', 'a')])
    const editSolution = occurrenceOf('fix it', 'session-a', 1, 1_001, [step('edit', 'b')])
    const first = createRequestAccumulator(read)
    applyRequestOccurrence(first, read)
    applyRequestOccurrence(first, editSolution)
    const second = createRequestAccumulator(editSolution)
    applyRequestOccurrence(second, editSolution)
    applyRequestOccurrence(second, read)
    expect(toRequestShapeRecord(first).primary.id).toBe(toRequestShapeRecord(second).primary.id)
  })
})

describe('observeRequests', () => {
  /** One hand-built step of a request log. */
  type ManualStep =
    | { readonly kind: 'turn-start'; readonly turn: number }
    | { readonly kind: 'turn-end'; readonly turn: number; readonly reason?: 'completed' | 'blocked' }
    | { readonly kind: 'prompt'; readonly turn: number; readonly text: string }
    | { readonly kind: 'mixed-prompt'; readonly turn: number; readonly text: string }
    | { readonly kind: 'source-prompt'; readonly turn: number; readonly text: string }
    | { readonly kind: 'call'; readonly turn: number; readonly call: CallSpec }
    | { readonly kind: 'call-without-step'; readonly turn: number }

  /** Build a log from explicit steps, so prompts and calls can interleave. */
  function manualLog(steps: readonly ManualStep[], startTime = 1_000): SessionEvent[] {
    let seq = 0
    return steps.map((entry): SessionEvent => {
      const envelope = { seq: SessionSeq(seq), time: startTime + seq }
      seq += 1
      switch (entry.kind) {
        case 'turn-start':
          return { type: 'turn/start', ...envelope, data: { turn: entry.turn } }
        case 'turn-end':
          return {
            type: 'turn/end',
            ...envelope,
            data: { turn: entry.turn, reason: entry.reason === 'blocked' ? { kind: 'blocked' } : { kind: 'completed' } },
          }
        case 'prompt':
          return {
            type: 'user/message',
            ...envelope,
            data: createUserMessage({ content: [{ type: 'text', text: entry.text }], source: { kind: 'user' } }),
            surfaceOp: 'append',
          }
        case 'mixed-prompt':
          return {
            type: 'user/message',
            ...envelope,
            data: createUserMessage({
              content: [{ type: 'reasoning', text: 'private reasoning' }, { type: 'text', text: entry.text }],
              source: { kind: 'user' },
            }),
            surfaceOp: 'append',
          }
        case 'source-prompt':
          return {
            type: 'user/message',
            ...envelope,
            data: createUserMessage({ content: [{ type: 'text', text: entry.text }], source: { kind: 'system-prompt' } }),
            surfaceOp: 'append',
          }
        case 'call':
          return {
            type: 'tool/call',
            ...envelope,
            data: {
              turn: entry.turn,
              step: 1,
              callId: ToolCallId(`manual-${String(seq)}`),
              name: entry.call.name,
              arguments: entry.call.arguments,
            },
          }
        case 'call-without-step':
          return {
            type: 'tool/call',
            ...envelope,
            data: {
              turn: entry.turn,
              step: 1,
              callId: ToolCallId(`manual-${String(seq)}`),
              name: 'pwsh',
              arguments: JSON.stringify({ command: "$ErrorActionPreference='Continue'" }),
            },
          }
      }
    })
  }

  /** Collect the occurrences one log yields. */
  function collect(
    events: readonly SessionEvent[],
    watermark = -1,
  ): { occurrences: RequestOccurrence[]; observed: ReturnType<typeof observeRequests> } {
    const occurrences: RequestOccurrence[] = []
    const observed = observeRequests(SessionId('session-a'), events, workspace, watermark, occurrence => occurrences.push(occurrence))
    return { occurrences, observed }
  }

  it('pairs each prompt with the calls between it and the end of its turn', () => {
    const events = manualLog([
      { kind: 'turn-start', turn: 1 },
      { kind: 'prompt', turn: 1, text: 'first request' },
      { kind: 'call', turn: 1, call: shellCall('git status') },
      { kind: 'prompt', turn: 1, text: 'second request' },
      { kind: 'call', turn: 1, call: shellCall('git add .') },
      { kind: 'turn-end', turn: 1 },
    ])
    const { occurrences, observed } = collect(events)
    expect(observed.requests).toBe(2)
    expect(occurrences[0]?.steps.map(entry => entry.normalised)).toEqual(['git status', 'git add'])
    expect(occurrences[1]?.steps.map(entry => entry.normalised)).toEqual(['git add'])
    expect(occurrences[0]?.turn).toBe(1)
    expect(occurrences[0]?.outcome).toBe('completed')
    expect(observed.maxSeq).toBe(events[events.length - 1]?.seq)
    expect(observed.scanned).toBe(events.length)
  })

  it('skips a synthetic injection, a prompt outside a turn, and a prompt with no text', () => {
    const events = manualLog([
      { kind: 'prompt', turn: 1, text: 'before any turn' },
      { kind: 'turn-start', turn: 1 },
      { kind: 'source-prompt', turn: 1, text: 'injected context' },
      { kind: 'call-without-step', turn: 1 },
      { kind: 'turn-end', turn: 1 },
    ])
    expect(collect(events).occurrences).toEqual([])
  })

  it('records a failed outcome and leaves a call with no command shape out of the solution', () => {
    const events = manualLog([
      { kind: 'turn-start', turn: 1 },
      { kind: 'prompt', turn: 1, text: 'run the tests' },
      { kind: 'call-without-step', turn: 1 },
      { kind: 'call', turn: 1, call: readCall(workspace, 'src/app.ts') },
      { kind: 'turn-end', turn: 1, reason: 'blocked' },
    ])
    const { occurrences } = collect(events)
    expect(occurrences[0]?.steps).toHaveLength(1)
    expect(occurrences[0]?.steps[0]?.name).toBe('read')
    expect(occurrences[0]?.outcome).toBe('failed')
  })

  it('counts a prompt as mined exactly when its own sequence is past the watermark', () => {
    const events = manualLog([
      { kind: 'turn-start', turn: 1 },
      { kind: 'prompt', turn: 1, text: 'first request' },
      { kind: 'call', turn: 1, call: shellCall('git status') },
      { kind: 'prompt', turn: 1, text: 'second request' },
      { kind: 'call', turn: 1, call: shellCall('git add .') },
      { kind: 'turn-end', turn: 1 },
    ])
    // The watermark sits on the first turn's call, after the first prompt and before the second.
    const firstCall = events[2]
    if (firstCall === undefined) throw new Error('fixture has no first call')
    const { occurrences, observed } = collect(events, firstCall.seq)
    expect(occurrences.map(occurrence => occurrence.shape)).toEqual(['second request'])
    expect(observed.scanned).toBe(events.filter(event => event.seq > firstCall.seq).length)
  })

  it('takes the shape from the text blocks and ignores other content blocks', () => {
    const events = manualLog([
      { kind: 'turn-start', turn: 1 },
      { kind: 'mixed-prompt', turn: 1, text: 'real request' },
      { kind: 'turn-end', turn: 1 },
    ])
    expect(collect(events).occurrences.map(occurrence => occurrence.shape)).toEqual(['real request'])
  })

  it('treats an empty log as nothing to scan', () => {
    expect(collect([]).observed).toEqual({ requests: 0, maxSeq: -1, scanned: 0 })
  })
})

describe('repetitionMiner with source user-request', () => {
  it('forms one cluster for a repeated request in one Session and classifies a fixed command as script', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const events = sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), events)

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.source).toBe('user-request')
    expect(run.sessionsScanned).toBe(1)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    const cluster = page.patterns[0]
    expect(cluster?.source).toBe('user-request')
    if (cluster?.source !== 'user-request') throw new Error('expected a request cluster')
    expect(cluster.key).toBe('run the unit tests')
    expect(cluster.class).toBe('script')
    expect(cluster.rule).toBe('fixed-command')
    expect(cluster.occurrences).toBe(2)
    expect(cluster.shapes).toBe(1)
    expect(cluster.sessions.map(String)).toEqual(['session-a'])
    expect(cluster.primary.steps).toEqual([{ name: 'pwsh', normalised: 'npm test' }])
    expect(cluster.primary.names).toBe('pwsh')
    expect(cluster.evidence).toHaveLength(2)
    const prompts = events.filter(event => event.type === 'user/message').map(event => event.time)
    expect(cluster.firstSeen).toBe(prompts[0])
    expect(cluster.lastSeen).toBe(prompts[1])
    expect(cluster.failureRate).toBe(0)
  })

  it('does not merge two different requests', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'deploy the service', calls: [shellCall('npm run deploy')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'deploy the service', calls: [shellCall('npm run deploy')] },
    ]))

    await stack.ctx.repetitionMiner.mine()
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(2)
    const keys = page.patterns.map(record => (record.source === 'user-request' ? record.key : '')).sort()
    expect(keys).toEqual(['deploy the service', 'run the unit tests'])
  })

  it('classifies fixed tools, stable handling frames, varying handling, and no handling', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const reading = readCall(workspace, 'src/app.ts')
    const edit = editCall(workspace, 'src/app.ts')
    const turns: TurnSpec[] = [
      // One fixed non-shell call: the tool rung.
      { prompt: 'read the application file', calls: [reading] },
      { prompt: 'read the application file', calls: [reading] },
      // A stable two-step frame repeated exactly: the skill rung.
      { prompt: 'fix the failing test', calls: [reading, edit] },
      { prompt: 'fix the failing test', calls: [reading, edit] },
      // The same tool names with different content: still a stable frame.
      { prompt: 'change the title text', calls: [readCall(workspace, 'a.ts')] },
      { prompt: 'change the title text', calls: [readCall(workspace, 'b.ts')] },
      // A different tool-name sequence each time: the note rung.
      { prompt: 'make it faster somehow', calls: [reading, edit] },
      { prompt: 'make it faster somehow', calls: [shellCall('npm test')] },
      // No tool call at all: recorded, explicitly not promoted.
      { prompt: 'what is this project about', calls: [] },
      { prompt: 'what is this project about', calls: [] },
    ]
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents(turns))

    await stack.ctx.repetitionMiner.mine()
    const page = await stack.ctx.repetitionMiner.patterns()
    const byKey = new Map(page.patterns.flatMap(record => (record.source === 'user-request' ? [[record.key, record] as const] : [])))
    expect(byKey.get('read the application file')?.class).toBe('tool')
    expect(byKey.get('read the application file')?.rule).toBe('fixed-tool')
    expect(byKey.get('fix the failing test')?.class).toBe('skill')
    expect(byKey.get('fix the failing test')?.rule).toBe('stable-handling')
    expect(byKey.get('change the title text')?.class).toBe('skill')
    expect(byKey.get('change the title text')?.rule).toBe('stable-handling')
    expect(byKey.get('make it faster somehow')?.class).toBe('note')
    expect(byKey.get('make it faster somehow')?.rule).toBe('variable-handling')
    expect(byKey.get('what is this project about')?.class).toBe('note')
    expect(byKey.get('what is this project about')?.rule).toBe('no-handling')
  })

  it('captures the solution shape as normalised steps and excludes setup-only calls', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const setup = shellCall("$ErrorActionPreference='Continue'")
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'check the working tree', calls: [setup, shellCall('git status'), readCall(workspace, 'src/app.ts')] },
      { prompt: 'check the working tree', calls: [setup, shellCall('git status'), readCall(workspace, 'src/app.ts')] },
    ]))

    await stack.ctx.repetitionMiner.mine()
    const cluster = (await stack.ctx.repetitionMiner.patterns()).patterns[0]
    if (cluster?.source !== 'user-request') throw new Error('expected a request cluster')
    expect(cluster.primary.steps.map(entry => entry.name)).toEqual(['pwsh', 'read'])
    expect(cluster.primary.steps.map(entry => entry.normalised)).toEqual(['git status', '{"file_path":"<workspace>/app.ts"}'])
    expect(cluster.rule).toBe('stable-handling')
  })

  it('accumulates a request shape across Sessions without double counting', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ]))
    const first = await stack.ctx.repetitionMiner.mine()
    expect(first.newPatterns).toBe(0)
    // A request seen once is nothing: its shape is accumulated but no cluster exists yet.
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual({ total: 0, patterns: [] })

    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-b', workspace, 2_000), sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ], { startTime: 5_000 }))
    const second = await stack.ctx.repetitionMiner.mine()
    expect(second.newPatterns).toBe(1)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    const cluster = page.patterns[0]
    if (cluster?.source !== 'user-request') throw new Error('expected a request cluster')
    expect(cluster.occurrences).toBe(2)
    expect(cluster.sessions.map(String)).toEqual(['session-a', 'session-b'])

    const third = await stack.ctx.repetitionMiner.mine()
    expect(third.eventsScanned).toBe(0)
    expect(third.newPatterns).toBe(0)
    expect(third.updatedPatterns).toBe(0)
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual(page)
  })

  it('accumulates a repeated request appended to the same Session', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const firstLog = sessionEvents([{ prompt: 'run the unit tests', calls: [shellCall('npm test')] }], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), firstLog)
    await stack.ctx.repetitionMiner.mine()
    expect((await stack.ctx.repetitionMiner.patterns()).total).toBe(0)

    const appended = sessionEvents([{ prompt: 'run the unit tests', calls: [shellCall('npm test')] }], {
      startTime: 9_000,
      firstTurn: 2,
      firstSeq: firstLog.length,
    })
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)
    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.eventsScanned).toBe(appended.length)
    const cluster = (await stack.ctx.repetitionMiner.patterns()).patterns[0]
    if (cluster?.source !== 'user-request') throw new Error('expected a request cluster')
    expect(cluster.occurrences).toBe(2)
    expect(cluster.sessions.map(String)).toEqual(['session-a'])
  })

  it('derives the same clusters whatever order the Sessions were created in', { timeout: 60_000 }, async () => {
    const events = sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ], { startTime: 1_000 })
    const other = sessionEvents([
      { prompt: 'update the project memory', calls: [shellCall('npm run memory')] },
      { prompt: 'update the project memory', calls: [shellCall('npm run memory')] },
    ], { startTime: 5_000 })

    const forward = await boot()
    await storeSession(forward.ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), events)
    await storeSession(forward.ctx.sessionPersistence, fixtureHeader('session-b', workspace, 2_000), other)
    await forward.ctx.repetitionMiner.mine()
    const forwardPage = await forward.ctx.repetitionMiner.patterns()

    const second = await createStackRoot()
    roots.push(second.root)
    const reversed = await bootMinerStack(second.root, second.workspace, { source: 'user-request' })
    stacks.push(reversed)
    await storeSession(reversed.ctx.sessionPersistence, fixtureHeader('session-b', second.workspace, 1_000), other)
    await storeSession(reversed.ctx.sessionPersistence, fixtureHeader('session-a', second.workspace, 2_000), events)
    await reversed.ctx.repetitionMiner.mine()

    expect(await reversed.ctx.repetitionMiner.patterns()).toEqual(forwardPage)
  })

  it('re-derives the clusters from zero on a full run and stays stable on repetition', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const log = sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), log)
    await stack.ctx.repetitionMiner.mine()
    const incremental = await stack.ctx.repetitionMiner.patterns()

    const full = await stack.ctx.repetitionMiner.mine({ full: true })
    expect(full.full).toBe(true)
    expect(full.eventsScanned).toBe(log.length)
    expect(full.newPatterns).toBe(incremental.total)
    expect(full.updatedPatterns).toBe(0)
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual(incremental)

    await stack.ctx.repetitionMiner.mine({ full: true })
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual(incremental)
  })

  it('evicts the least cluster-worthy request shapes at the cap and reports the count', { timeout: 60_000 }, async () => {
    const stack = await boot({ maxPatterns: 2 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'make it faster somehow', calls: [readCall(workspace, 'a.ts')] },
      { prompt: 'make it faster somehow', calls: [shellCall('npm test')] },
      { prompt: 'change the title text', calls: [readCall(workspace, 'b.ts')] },
      { prompt: 'change the title text', calls: [shellCall('npm test')] },
    ]))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.prunedPatterns).toBe(1)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(2)
    // The fixed script outranks the two unstable notes, so it survives the cap.
    expect(page.patterns.some(record => record.source === 'user-request' && record.key === 'run the unit tests')).toBe(true)
  })

  it('evicts the least recently seen shape when score pruning is off', { timeout: 60_000 }, async () => {
    const stack = await boot({ maxPatterns: 1, pruneLowestScore: false })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'first request', calls: [shellCall('git status')] },
      { prompt: 'second request', calls: [shellCall('git status')] },
    ]))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.prunedPatterns).toBe(1)
    const shapes = await readdir(join(stack.storageRoot, 'repetition_miner', 'requests'))
    expect(shapes).toHaveLength(1)
    const document = JSON.parse(await readFile(join(stack.storageRoot, 'repetition_miner', 'requests', shapes[0] ?? ''), 'utf8')) as {
      record: { shape: string }
    }
    expect(document.record.shape).toBe('second request')
  })

  it('drops the request shapes one Session adds past the per-Session cap', { timeout: 60_000 }, async () => {
    const stack = await boot({ maxWindowsPerSession: 1 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'deploy the service', calls: [shellCall('npm run deploy')] },
      { prompt: 'deploy the service', calls: [shellCall('npm run deploy')] },
    ]))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.droppedWindows).toBe(2)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    expect(page.patterns[0]?.occurrences).toBe(2)
  })

  it('re-mines a Session whose stored watermark belongs to the other source', { timeout: 60_000 }, async () => {
    const events = sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ], { startTime: 1_000 })

    const first = await bootMinerStack(root, workspace, { source: 'tool-sequence' })
    stacks.push(first)
    await storeSession(first.ctx.sessionPersistence, fixtureHeader('session-a', workspace), events)
    const toolRun = await first.ctx.repetitionMiner.mine()
    expect(toolRun.source).toBe('tool-sequence')
    expect((await first.ctx.repetitionMiner.patterns()).patterns.every(record => record.source === 'tool-sequence')).toBe(true)
    await first.ctx.fiber.dispose()

    const second = await bootMinerStack(root, workspace, { source: 'user-request' })
    stacks.push(second)
    const requestRun = await second.ctx.repetitionMiner.mine()
    // The stored watermark was written by the tool-sequence run, so this run starts from zero.
    expect(requestRun.eventsScanned).toBe(events.length)
    const page = await second.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    expect(page.patterns[0]?.source).toBe('user-request')
  })

  it('records the failure rate from the turns that did not complete', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')], end: 'blocked' },
    ]))

    await stack.ctx.repetitionMiner.mine()
    const cluster = (await stack.ctx.repetitionMiner.patterns()).patterns[0]
    if (cluster?.source !== 'user-request') throw new Error('expected a request cluster')
    expect(cluster.attributedOccurrences).toBe(2)
    expect(cluster.failedOccurrences).toBe(1)
    expect(cluster.failureRate).toBe(0.5)
  })

  it('keeps at most five evidence entries for a repeated request', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const turns = Array.from({ length: 7 }, () => ({ prompt: 'run the unit tests', calls: [shellCall('npm test')] }))
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents(turns))

    await stack.ctx.repetitionMiner.mine()
    const cluster = (await stack.ctx.repetitionMiner.patterns()).patterns[0]
    if (cluster?.source !== 'user-request') throw new Error('expected a request cluster')
    expect(cluster.occurrences).toBe(7)
    expect(cluster.evidence).toHaveLength(5)
  })

  it('never mines a synthetic user-role message', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'run the unit tests', injection: 'injected runtime context', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', injection: 'injected runtime context', calls: [shellCall('npm test')] },
    ]))

    await stack.ctx.repetitionMiner.mine()
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    expect(page.patterns[0]?.source).toBe('user-request')
    expect(page.patterns[0]?.source === 'user-request' ? page.patterns[0].key : '').toBe('run the unit tests')
  })

  it('stores no shape for a prompt that normalises to nothing', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: '...', calls: [shellCall('npm test')] },
      { prompt: '...', calls: [shellCall('npm test')] },
    ]))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.newPatterns).toBe(0)
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual({ total: 0, patterns: [] })
  })

  it('refuses a full run over a partial selection and an invalid bound', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await expect(stack.ctx.repetitionMiner.mine({ full: true, limit: 1 })).rejects.toThrow('cannot be combined')
    await expect(stack.ctx.repetitionMiner.mine({ limit: 0 })).rejects.toThrow('positive safe integer')
    await expect(stack.ctx.repetitionMiner.runs(0)).rejects.toThrow('positive safe integer')
    await expect(stack.ctx.repetitionMiner.patterns({ limit: 0 })).rejects.toThrow('positive safe integer')
  })

  it('updates an existing cluster when a later occurrence lands', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const log = sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), log)
    await stack.ctx.repetitionMiner.mine()

    const appended = sessionEvents([{ prompt: 'run the unit tests', calls: [shellCall('npm test')] }], {
      startTime: 9_000,
      firstTurn: 3,
      firstSeq: log.length,
    })
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)
    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.newPatterns).toBe(0)
    expect(run.updatedPatterns).toBe(1)
    expect((await stack.ctx.repetitionMiner.patterns()).patterns[0]?.occurrences).toBe(3)
  })

  it('deletes a previously stored shape that the cap evicts on a later run', { timeout: 60_000 }, async () => {
    const stack = await boot({ maxPatterns: 2 })
    const log = sessionEvents([
      { prompt: 'first request', calls: [shellCall('git status')] },
      { prompt: 'second request', calls: [shellCall('git status')] },
    ], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), log)
    await stack.ctx.repetitionMiner.mine()
    expect(await readdir(join(stack.storageRoot, 'repetition_miner', 'requests'))).toHaveLength(2)

    const appended = sessionEvents([{ prompt: 'third request', calls: [shellCall('git status')] }], {
      startTime: 9_000,
      firstTurn: 3,
      firstSeq: log.length,
    })
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)
    const run = await stack.ctx.repetitionMiner.mine()
    // Three shapes now compete for two slots, so a previously stored record is deleted.
    expect(run.prunedPatterns).toBe(1)
    expect(await readdir(join(stack.storageRoot, 'repetition_miner', 'requests'))).toHaveLength(2)
  })

  it('breaks a cap tie between equal-score notes by id', { timeout: 60_000 }, async () => {
    const stack = await boot({ maxPatterns: 1 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents([
      { prompt: 'make it faster', calls: [readCall(workspace, 'a.ts')] },
      { prompt: 'make it faster', calls: [shellCall('npm test')] },
      { prompt: 'change the title', calls: [readCall(workspace, 'b.ts')] },
      { prompt: 'change the title', calls: [shellCall('npm test')] },
    ]))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.prunedPatterns).toBe(1)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    expect(page.patterns[0]?.source).toBe('user-request')
  })

  it('rewrites unchanged clusters when a shape eviction forces the table through', { timeout: 60_000 }, async () => {
    const stack = await boot({ maxPatterns: 3 })
    const log = sessionEvents([
      { prompt: 'run the alpha tests', calls: [shellCall('npm test')] },
      { prompt: 'run the alpha tests', calls: [shellCall('npm test')] },
      { prompt: 'run the beta tests', calls: [shellCall('npm run test:beta')] },
      { prompt: 'run the beta tests', calls: [shellCall('npm run test:beta')] },
      { prompt: 'what is this project', calls: [] },
    ], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), log)
    await stack.ctx.repetitionMiner.mine()

    const appended = sessionEvents([{ prompt: 'run the gamma tests', calls: [shellCall('npm test')] }], {
      startTime: 9_000,
      firstTurn: 6,
      firstSeq: log.length,
    })
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)
    const run = await stack.ctx.repetitionMiner.mine()
    // The note is the least cluster-worthy shape, so the cap evicts it and rewrites the two unchanged clusters.
    expect(run.prunedPatterns).toBe(1)
    expect(run.newPatterns).toBe(0)
    expect(run.updatedPatterns).toBe(0)
    expect((await stack.ctx.repetitionMiner.patterns()).total).toBe(2)
  })

  it('removes the cluster of a shape the cap evicted', { timeout: 60_000 }, async () => {
    const stack = await boot({ maxPatterns: 2, pruneLowestScore: false })
    const log = sessionEvents([
      { prompt: 'run the alpha tests', calls: [shellCall('npm test')] },
      { prompt: 'run the alpha tests', calls: [shellCall('npm test')] },
      { prompt: 'run the beta tests', calls: [shellCall('npm test')] },
    ], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), log)
    await stack.ctx.repetitionMiner.mine()
    expect((await stack.ctx.repetitionMiner.patterns()).total).toBe(1)

    const appended = sessionEvents([{ prompt: 'run the gamma tests', calls: [shellCall('npm test')] }], {
      startTime: 9_000,
      firstTurn: 4,
      firstSeq: log.length,
    })
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)
    const run = await stack.ctx.repetitionMiner.mine()
    // The least recently seen shape is the one whose cluster existed, so that cluster is deleted too.
    expect(run.prunedPatterns).toBe(1)
    expect((await stack.ctx.repetitionMiner.patterns()).total).toBe(0)
  })

  it('mines a child Session request from its own events only', { timeout: 60_000 }, async () => {
    const stack = await boot()
    for (const [index, id] of ['session-child-a', 'session-child-b'].entries()) {
      const child = childSessionEvents([shellCall('npm test')], 1_000 + index, 'run the child task')
      await storeSession(
        stack.ctx.sessionPersistence,
        childHeader(id, `session-parent-${String(index)}`, workspace, 500 + index),
        child.events,
        child.inheritedEventCount,
      )
    }

    const run = await stack.ctx.repetitionMiner.mine({ includeSubagents: true })
    expect(run.sessionsScanned).toBe(2)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    const cluster = page.patterns[0]
    if (cluster?.source !== 'user-request') throw new Error('expected a request cluster')
    expect(cluster.key).toBe('run the child task')
    expect(cluster.occurrences).toBe(2)
    // The inherited prompt is before the child's cut, so it contributes no shape at all.
    expect(await readdir(join(stack.storageRoot, 'repetition_miner', 'requests'))).toHaveLength(1)
  })

  it('reads its own persisted records in a later composition', { timeout: 60_000 }, async () => {
    const events = sessionEvents([
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
      { prompt: 'run the unit tests', calls: [shellCall('npm test')] },
    ], { startTime: 1_000 })
    const first = await boot()
    await storeSession(first.ctx.sessionPersistence, fixtureHeader('session-a', workspace), events)
    await first.ctx.repetitionMiner.mine()
    const page = await first.ctx.repetitionMiner.patterns()
    await first.ctx.fiber.dispose()

    // A fresh composition opens the domain from disk, so every stored schema decodes its records.
    const second = await boot()
    expect(await second.ctx.repetitionMiner.patterns()).toEqual(page)
    const run = await second.ctx.repetitionMiner.mine()
    expect(run.eventsScanned).toBe(0)
  })
})
