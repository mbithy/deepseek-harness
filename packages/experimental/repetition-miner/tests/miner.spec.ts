/**
 * Repetition mining over a controlled corpus: classification by step
 * composition, incrementality and idempotence, event-time bounds, watermarks,
 * malformed arguments, and a refused stored Session. Every composition lives
 * under a temporary root, so no spec reads the developer's DSH home.
 */

import { rm } from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionPersistence, SessionPersistenceRevision } from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import RepetitionMinerService from '../src/index.ts'
import type { MineResult, PatternPage, PatternSource, ToolSequencePatternRecord } from '../src/types.ts'
import {
  bootMinerStack,
  childHeader,
  childSessionEvents,
  createStackRoot,
  disposeStack,
  editCall,
  fixtureHeader,
  readCall,
  sessionEvents,
  SHELL_SEQUENCE,
  shellCall,
  storeSession,
  appendSession,
} from './support.ts'
import type { BootedStack, TurnSpec } from './support.ts'

let stacks: BootedStack[] = []
let roots: string[] = []
let root = ''
let workspace = ''

/**
 * Peak RSS the scan may reach, as a multiple of the baseline sampled in the same
 * process. A full scan holds one Session at a time, so the measured ratio stays
 * near 1; the headroom covers heap the collector has not returned yet.
 */
const RSS_BUDGET_MULTIPLE = 2

/**
 * Whether a sampled peak RSS cannot be asserted on this platform. Windows reports
 * the working set through `process.memoryUsage().rss` and trims it asynchronously,
 * so a sampled peak there reflects trimming as much as the scan's own allocation.
 */
const RSS_IS_UNMEASURABLE = process.platform === 'win32'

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

/** Boot one miner composition on the current temporary root. */
async function boot(): Promise<BootedStack> {
  const stack = await bootMinerStack(root, workspace)
  stacks.push(stack)
  return stack
}

/** Boot one miner composition with an explicit table cap, eviction order, and window cap. */
async function bootWith(config: {
  maxPatterns?: number
  pruneLowestScore?: boolean
  maxWindowsPerSession?: number
}): Promise<BootedStack> {
  const stack = await bootMinerStack(root, workspace, config)
  stacks.push(stack)
  return stack
}

/** The tool-sequence records of one page; every record is one under the fixture source. */
function toolPatterns(page: PatternPage): ToolSequencePatternRecord[] {
  return page.patterns.filter((record): record is ToolSequencePatternRecord => record.source === 'tool-sequence')
}

/** Find the pattern whose steps are exactly these tool names, in order. */
function findPattern(page: PatternPage, names: readonly string[]): ToolSequencePatternRecord | undefined {
  return toolPatterns(page).find(record => record.steps.length === names.length
    && record.steps.every((step, index) => step.name === names[index]))
}

describe('repetitionMiner.mine', () => {
  it('classifies a repeated shell sequence as script and a repeated read-edit-test sequence as skill', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const judgement = [readCall(workspace, 'src/app.ts'), editCall(workspace, 'src/app.ts'), shellCall('npm test')]
    // Separate turns keep the two sequences from being prefixes of one longer window.
    const turns = [{ calls: [...SHELL_SEQUENCE] }, { calls: judgement }]
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), sessionEvents(turns, { startTime: 1_000 }))
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-b', workspace, 2_000), sessionEvents(turns, { startTime: 5_000 }))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.full).toBe(false)
    expect(run.sessionsScanned).toBe(2)
    expect(run.refused).toEqual([])

    const page = await stack.ctx.repetitionMiner.patterns()
    const script = findPattern(page, ['pwsh', 'pwsh', 'pwsh'])
    expect(script?.class).toBe('script')
    expect(script?.rule).toBe('all-shell')
    expect(script?.ambiguity).toBeUndefined()
    expect(script?.occurrences).toBe(2)
    expect([...(script?.sessions ?? [])].sort()).toEqual(['session-a', 'session-b'])
    expect(script?.turns).toBe(2)

    const skill = findPattern(page, ['read', 'edit', 'pwsh'])
    expect(skill?.class).toBe('skill')
    expect(skill?.rule).toBe('judgement-step')
    // The sequence mixes non-shell and shell steps, so the documented tie-break decided it.
    expect(skill?.ambiguity).toBe('rules')
    expect(skill?.occurrences).toBe(2)

    // A shell sequence is deterministic: its trailing windows are scripts too, and every single call is a note.
    expect(findPattern(page, ['pwsh'])?.class).toBe('note')
    // The shorter windows that merely prefix a longer stored one are not stored.
    expect(findPattern(page, ['read', 'edit'])).toBeUndefined()
    expect(toolPatterns(page).some(record => record.key === 'pwsh(git status) > pwsh(git add)')).toBe(false)
    expect(toolPatterns(page).some(record => record.key === 'pwsh(git status) > pwsh(git add) > pwsh(git commit -m)')).toBe(true)
    // A two-step window that starts inside the sequence is not a prefix, so it stays.
    expect(findPattern(page, ['edit', 'pwsh'])?.class).toBe('skill')
  })

  it('classifies a single repeated call as note', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const call = readCall(workspace, 'src/app.ts')
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls: [call] }, { calls: [call] }]),
    )

    await stack.ctx.repetitionMiner.mine()
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(toolPatterns(page).map(record => record.steps.length)).toEqual([1])
    const note = findPattern(page, ['read'])
    expect(note?.class).toBe('note')
    expect(note?.rule).toBe('single-step')
    expect(note?.occurrences).toBe(2)
    expect(note?.turns).toBe(2)
  })

  it('is idempotent: a second run over an unchanged corpus mines nothing and leaves patterns unchanged', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace, 1_000),
      sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }]),
    )
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-b', workspace, 2_000),
      sessionEvents([{ calls: [readCall(workspace, 'src/app.ts'), editCall(workspace, 'src/app.ts')] }, { calls: [readCall(workspace, 'src/app.ts'), editCall(workspace, 'src/app.ts')] }], { startTime: 5_000 }),
    )

    const first = await stack.ctx.repetitionMiner.mine()
    expect(first.newPatterns).toBeGreaterThan(0)
    const before = await stack.ctx.repetitionMiner.patterns()

    const second = await stack.ctx.repetitionMiner.mine()
    expect(second.full).toBe(false)
    expect(second.sessionsScanned).toBe(2)
    expect(second.eventsScanned).toBe(0)
    expect(second.newPatterns).toBe(0)
    expect(second.updatedPatterns).toBe(0)
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual(before)
  })

  it('mines only appended events and increments the right pattern', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const firstLog = sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), firstLog)
    await stack.ctx.repetitionMiner.mine()
    const before = findPattern(await stack.ctx.repetitionMiner.patterns(), ['pwsh', 'pwsh', 'pwsh'])
    expect(before?.occurrences).toBe(2)

    const appended = sessionEvents([{ calls: [...SHELL_SEQUENCE] }], {
      startTime: 9_000,
      firstTurn: 3,
      firstSeq: firstLog.length,
    })
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)

    const second = await stack.ctx.repetitionMiner.mine()
    expect(second.eventsScanned).toBe(appended.length)
    // The appended turn repeats the three stored windows (the longest and its two suffixes),
    // so nothing is created and all three are updated.
    expect(second.newPatterns).toBe(0)
    expect(second.updatedPatterns).toBe(3)

    const after = findPattern(await stack.ctx.repetitionMiner.patterns(), ['pwsh', 'pwsh', 'pwsh'])
    expect(after?.occurrences).toBe(3)
    expect(after?.lastSeen).toBeGreaterThan(before?.lastSeen ?? 0)
    expect(after?.sessions).toEqual(['session-a'])
  })

  it('records a sequence only once it repeats', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls: [...SHELL_SEQUENCE] }]),
    )
    const first = await stack.ctx.repetitionMiner.mine()
    expect(first.eventsScanned).toBeGreaterThan(0)
    // One occurrence of each window is not a repetition, so nothing is stored.
    expect(first.newPatterns).toBe(0)
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual({ total: 0, patterns: [] })
  })

  it('re-derives from zero for a full run, reports it, and stays stable on repetition', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const sessionA = sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }], { startTime: 1_000 })
    const sessionB = sessionEvents([{ calls: [...SHELL_SEQUENCE] }], { startTime: 5_000 })
    const appended = sessionEvents([{ calls: [...SHELL_SEQUENCE] }], {
      startTime: 9_000,
      firstTurn: 3,
      firstSeq: sessionA.length,
    })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), sessionA)
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-b', workspace, 2_000), sessionB)
    await stack.ctx.repetitionMiner.mine()
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)
    await stack.ctx.repetitionMiner.mine()
    const afterIncremental = await stack.ctx.repetitionMiner.patterns()

    const full = await stack.ctx.repetitionMiner.mine({ full: true })
    expect(full.full).toBe(true)
    expect(full.sessionsScanned).toBe(2)
    expect(full.eventsScanned).toBe(sessionA.length + appended.length + sessionB.length)
    expect(full.newPatterns).toBe(3)
    expect(full.updatedPatterns).toBe(0)
    // Re-deriving from zero reproduces the incremental counts instead of doubling them.
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual(afterIncremental)

    await stack.ctx.repetitionMiner.mine({ full: true })
    expect(await stack.ctx.repetitionMiner.patterns()).toEqual(afterIncremental)
  })

  it('takes firstSeen and lastSeen from event times and advances the watermark to the highest mined sequence', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const events = sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }], { startTime: 5_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), events)
    await stack.ctx.repetitionMiner.mine()

    const pattern = findPattern(await stack.ctx.repetitionMiner.patterns(), ['pwsh', 'pwsh', 'pwsh'])
    const callTimes = events.flatMap(event => (event.type === 'tool/call' ? [event.time] : []))
    const callSeqs = events.flatMap(event => (event.type === 'tool/call' ? [event.seq] : []))
    expect(pattern?.firstSeen).toBe(callTimes[0])
    // Two turns of three calls: the last occurrence ends at the sixth call.
    expect(pattern?.lastSeen).toBe(callTimes[5])
    expect(pattern?.evidence).toHaveLength(2)
    expect(pattern?.evidence[0]).toEqual({ sessionId: 'session-a', seq: callSeqs[2], turn: 1 })

    const watermark: unknown = JSON.parse(
      await readFile(join(stack.storageRoot, 'repetition_miner', 'watermarks', 'session-a.json'), 'utf8'),
    )
    const record = (watermark as { record: { seq: number; minedAt: number } }).record
    expect(record.seq).toBe(events[events.length - 1]?.seq)
    expect(record.minedAt).toBeGreaterThan(0)
    // The next run has nothing left to mine, which is exactly what the advanced watermark means.
    expect((await stack.ctx.repetitionMiner.mine()).eventsScanned).toBe(0)
  })

  it('records failure rate from the turn outcome and never invents one', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const call = readCall(workspace, 'src/app.ts')
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls: [call] }, { calls: [call], end: 'blocked' }]),
    )
    await stack.ctx.repetitionMiner.mine()

    const note = findPattern(await stack.ctx.repetitionMiner.patterns(), ['read'])
    expect(note?.attributedOccurrences).toBe(2)
    expect(note?.failedOccurrences).toBe(1)
    expect(note?.failureRate).toBe(0.5)
    // The fixture's appended closer is a real recorded outcome, so nothing here is unattributed.
    expect(note?.class).toBe('note')
  })

  it('keeps distinct malformed argument strings as distinct patterns and never throws', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const alpha = { name: 'read', arguments: '{"file_path": "alpha.txt"' }
    const beta = { name: 'read', arguments: '{"file_path": "beta.txt"' }
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls: [alpha] }, { calls: [alpha] }, { calls: [beta] }, { calls: [beta] }]),
    )

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.newPatterns).toBe(2)
    const notes = toolPatterns(await stack.ctx.repetitionMiner.patterns()).filter(record => record.steps.length === 1)
    expect(notes).toHaveLength(2)
    expect(new Set(notes.map(record => record.steps[0]?.normalised)).size).toBe(2)
    expect(notes.map(record => record.occurrences)).toEqual([2, 2])
    for (const note of notes) expect(note.class).toBe('note')
  })

  it('excludes subagent child Sessions by default and mines them on request', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-parent', workspace, 2_000),
      sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }]),
    )
    const childCall = readCall(workspace, 'src/child.ts')
    const child = childSessionEvents([childCall, childCall])
    await storeSession(
      stack.ctx.sessionPersistence,
      childHeader('session-child', 'session-parent', workspace),
      child.events,
      child.inheritedEventCount,
    )

    const topOnly = await stack.ctx.repetitionMiner.mine()
    expect(topOnly.sessionsScanned).toBe(1)
    expect((await stack.ctx.repetitionMiner.patterns()).patterns.some(record => record.sessions.includes(SessionId('session-child')))).toBe(false)

    const withChild = await stack.ctx.repetitionMiner.mine({ includeSubagents: true })
    expect(withChild.sessionsScanned).toBe(2)
    expect((await stack.ctx.repetitionMiner.patterns()).patterns.some(record => record.sessions.includes(SessionId('session-child')))).toBe(true)
  })

  it('mines only the requested Sessions and refuses a full run over a partial selection', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace, 1_000),
      sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }]),
    )
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-b', workspace, 2_000),
      sessionEvents([{ calls: [readCall(workspace, 'src/app.ts')] }, { calls: [readCall(workspace, 'src/app.ts')] }], { startTime: 5_000 }),
    )

    const run = await stack.ctx.repetitionMiner.mine({ sessionIds: ['session-b' as SessionId] })
    expect(run.sessionsScanned).toBe(1)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.patterns.map(record => record.sessions)).toEqual([['session-b']])

    await expect(stack.ctx.repetitionMiner.mine({ full: true, limit: 1 })).rejects.toThrow('cannot be combined')
    await expect(stack.ctx.repetitionMiner.mine({ limit: 0 })).rejects.toThrow('positive safe integer')
  })

  it('records a refused stored Session without aborting the run', { timeout: 60_000 }, async () => {
    const ctx = (await bootRefusingSessions()).ctx
    const run: MineResult = await ctx.repetitionMiner.mine()
    expect(run.source).toBe('user-request')
    expect(run.sessionsScanned).toBe(0)
    expect(run.eventsScanned).toBe(0)
    expect(run.refused).toEqual([{ sessionId: 'session-refused', reason: 'unreadable stored log' }])
    expect(await ctx.repetitionMiner.runs(1)).toEqual([
      expect.objectContaining({ source: 'user-request', sessionsScanned: 0, newPatterns: 0, updatedPatterns: 0 }),
    ])
  })

  it('reports a refusal whose thrown value is not an Error', { timeout: 60_000 }, async () => {
    const ctx = (await bootRefusingSessions('read exploded', 'tool-sequence')).ctx
    const run: MineResult = await ctx.repetitionMiner.mine()
    expect(run.source).toBe('tool-sequence')
    expect(run.refused).toEqual([{ sessionId: 'session-refused', reason: 'read exploded' }])
  })

  it('defaults the source to user-request, the table cap to 20000, score pruning to on, and the per-Session entry cap to 50000', () => {
    expect(RepetitionMinerService.Config({})).toEqual({
      source: 'user-request',
      maxPatterns: 20_000,
      pruneLowestScore: true,
      maxWindowsPerSession: 50_000,
    })
  })

  it('stores a score on every pattern and ranks the query by it rather than by occurrences', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const note = { name: 'list_agents', arguments: '{}' }
    const judgement = [readCall(workspace, 'src/app.ts'), editCall(workspace, 'src/app.ts'), shellCall('npm test')]
    const turns = [...Array.from({ length: 5 }, () => ({ calls: [note] })), { calls: judgement }, { calls: judgement }]
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), sessionEvents(turns, { startTime: 1_000 }))
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-b', workspace, 2_000), sessionEvents([{ calls: judgement }], { startTime: 5_000 }))

    await stack.ctx.repetitionMiner.mine()
    const page = await stack.ctx.repetitionMiner.patterns()
    for (const record of page.patterns) expect(record.score).toBeGreaterThan(0)
    const scores = page.patterns.map(record => record.score)
    expect(scores).toEqual([...scores].sort((left, right) => right - left))

    // The five-occurrence note stays visible as occurrences, but the two-Session skill outranks it.
    const top = findPattern(page, ['read', 'edit', 'pwsh'])
    expect(top?.class).toBe('skill')
    expect(top?.steps.map(step => step.name)).toEqual(['read', 'edit', 'pwsh'])
    const noteIndex = page.patterns.findIndex(record => record.occurrences === 5)
    expect(page.patterns[noteIndex]?.class).toBe('note')
    expect(noteIndex).toBeGreaterThan(0)  })

  it('prunes the lowest-scoring records, notes first, when a run would exceed maxPatterns', { timeout: 60_000 }, async () => {
    const stack = await bootWith({ maxPatterns: 6 })
    const turns: TurnSpec[] = []
    for (let index = 0; index < 5; index += 1) {
      const calls = [readCall(workspace, `src/file-${String(index)}.ts`), editCall(workspace, `src/file-${String(index)}.ts`)]
      turns.push({ calls }, { calls })
    }
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents(turns))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.prunedPatterns).toBe(4)
    expect(run.newPatterns).toBe(6)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(6)
    // Ten candidates (five skills, five notes) minus four evicted notes: every skill survives and one note does.
    expect(page.patterns.filter(record => record.class === 'note')).toHaveLength(1)
    expect(page.patterns.filter(record => record.class === 'skill')).toHaveLength(5)
  })

  it('evicts the least recently seen record when score pruning is off', { timeout: 60_000 }, async () => {
    const stack = await bootWith({ maxPatterns: 1, pruneLowestScore: false })
    const early = readCall(workspace, 'src/early.ts')
    const late = readCall(workspace, 'src/late.ts')
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls: [early] }, { calls: [early] }, { calls: [late] }, { calls: [late] }], { startTime: 1_000 }),
    )

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.prunedPatterns).toBe(1)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(1)
    expect(toolPatterns(page)[0]?.steps[0]?.normalised).toContain('late.ts')
  })

  it('removes a stored pattern once a longer pattern with the same prefix is recorded', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const short = [readCall(workspace, 'src/app.ts'), editCall(workspace, 'src/app.ts'), shellCall('npm test')]
    const firstLog = sessionEvents([{ calls: short }, { calls: short }], { startTime: 1_000 })
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), firstLog)
    await stack.ctx.repetitionMiner.mine()
    expect(findPattern(await stack.ctx.repetitionMiner.patterns(), ['read', 'edit', 'pwsh'])).toBeDefined()

    const longer = [...short, shellCall('npm run lint')]
    const appended = sessionEvents([{ calls: longer }, { calls: longer }], {
      startTime: 9_000,
      firstTurn: 3,
      firstSeq: firstLog.length,
    })
    await appendSession(stack.ctx.sessionPersistence, 'session-a', appended)
    await stack.ctx.repetitionMiner.mine()

    const page = await stack.ctx.repetitionMiner.patterns()
    expect(findPattern(page, ['read', 'edit', 'pwsh'])).toBeUndefined()
    expect(findPattern(page, ['read', 'edit', 'pwsh', 'pwsh'])).toBeDefined()
  })

  it('caps the unseen windows one Session adds to the running table and reports the dropped count', { timeout: 60_000 }, async () => {
    const stack = await bootWith({ maxWindowsPerSession: 3 })
    const calls = [readCall(workspace, 'src/a.ts'), readCall(workspace, 'src/b.ts'), readCall(workspace, 'src/c.ts')]
    // One turn of three calls yields six windows, so two turns yield six distinct windows twice over.
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls }, { calls }]),
    )

    const run = await stack.ctx.repetitionMiner.mine()
    // Three windows are kept and the other three of each turn are dropped, twice.
    expect(run.droppedWindows).toBe(6)
    expect(run.newPatterns).toBe(3)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.total).toBe(3)
    expect(toolPatterns(page).every(record => record.steps.length === 1)).toBe(true)
    expect(page.patterns.map(record => record.occurrences)).toEqual([2, 2, 2])
  })

  it('reports no dropped windows when every Session stays under the cap', { timeout: 60_000 }, async () => {
    const stack = await bootWith({ maxWindowsPerSession: 1_000 })
    const turns = [{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }]
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents(turns))

    const run = await stack.ctx.repetitionMiner.mine()
    expect(run.droppedWindows).toBe(0)
    expect(run.newPatterns).toBeGreaterThan(0)
  })

  it.skipIf(RSS_IS_UNMEASURABLE)('keeps a full scan of thousands of windows near the process baseline it started from', { timeout: 180_000 }, async () => {
    const stack = await boot()
    const sessions = 8
    const turnsPerSession = 3
    const callsPerTurn = 120
    for (let session = 0; session < sessions; session += 1) {
      const turns: TurnSpec[] = []
      for (let turn = 0; turn < turnsPerSession; turn += 1) {
        // Every call in the bulk is distinct, so the scan accumulates thousands of windows that it
        // discards as singletons without writing a pattern record for any of them.
        const calls = Array.from({ length: callsPerTurn }, (_unused, index) => (
          readCall(workspace, `src/session-${String(session)}-turn-${String(turn)}-file-${String(index)}.ts`)
        ))
        turns.push({ calls })
      }
      // One repeated pair per Session keeps the run's own write path in the measurement.
      const repeated = readCall(workspace, 'src/shared.ts')
      turns.push({ calls: [repeated, repeated] })
      await storeSession(
        stack.ctx.sessionPersistence,
        fixtureHeader(`session-${String(session)}`, workspace, 1_000 + session),
        sessionEvents(turns),
      )
    }

    // A full scan holds one Session's decoded log and window stream at a time; the corpus behind it is eight
    // times larger, so retaining any of it across Sessions shows up as a multiple of this baseline.
    const baseline = process.memoryUsage().rss
    const samples: number[] = []
    const sampler = setInterval(() => samples.push(process.memoryUsage().rss), 50)
    let run: MineResult
    try {
      run = await stack.ctx.repetitionMiner.mine({ full: true })
    } finally {
      clearInterval(sampler)
    }
    const peak = Math.max(baseline, ...samples)
    const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`
    const budget = baseline * RSS_BUDGET_MULTIPLE

    expect(run.sessionsScanned).toBe(sessions)
    expect(run.eventsScanned).toBeGreaterThan(5_000)
    // The bulk contributes only singletons; the repeated pairs are what this run stores.
    expect((await stack.ctx.repetitionMiner.patterns()).total).toBeGreaterThan(0)
    expect(run.droppedWindows).toBe(0)
    expect(peak, `peak RSS ${megabytes(peak)} against a ${megabytes(baseline)} baseline `
      + `(${(peak / baseline).toFixed(2)}x, budget ${String(RSS_BUDGET_MULTIPLE)}x); a full scan must hold `
      + 'one Session at a time instead of retaining the corpus').toBeLessThanOrEqual(budget)
  })
})

describe('repetitionMiner Session selection', () => {
  it('mines at most the requested number of Sessions, newest created first', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace, 1_000),
      sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }]),
    )
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-b', workspace, 2_000),
      sessionEvents([{ calls: [readCall(workspace, 'src/app.ts')] }, { calls: [readCall(workspace, 'src/app.ts')] }], { startTime: 5_000 }),
    )

    const run = await stack.ctx.repetitionMiner.mine({ limit: 1 })

    expect(run.sessionsScanned).toBe(1)
    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.patterns.every(record => record.sessions.every(id => String(id) === 'session-b'))).toBe(true)
  })

  it('selects the lower Session id first when two Sessions share a creation time', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const read = [readCall(workspace, 'src/app.ts')]
    const edit = [editCall(workspace, 'src/other.ts')]
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-b', workspace, 1_000), sessionEvents([{ calls: read }, { calls: read }]))
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace, 1_000), sessionEvents([{ calls: edit }, { calls: edit }]))

    await stack.ctx.repetitionMiner.mine({ limit: 1 })

    const page = await stack.ctx.repetitionMiner.patterns()
    expect(page.patterns).toHaveLength(1)
    expect(page.patterns[0]?.sessions.map(String)).toEqual(['session-a'])
  })

  it('lists every stored run even when two runs share one start time', { timeout: 60_000 }, async () => {
    const stack = await boot()
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }]),
    )
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    await stack.ctx.repetitionMiner.mine()
    await stack.ctx.repetitionMiner.mine()

    const runs = await stack.ctx.repetitionMiner.runs(10)

    expect(runs).toHaveLength(2)
    // The first run mined the corpus; the second found nothing left behind the watermark.
    expect(runs.filter(record => record.eventsScanned > 0)).toHaveLength(1)
    expect(runs.filter(record => record.eventsScanned === 0)).toHaveLength(1)
  })

  it('normalises against a workspace root the Session moved to', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const elsewhere = join(root, 'elsewhere')
    const read = readCall(elsewhere, 'src/app.ts')
    // Two Sessions record the same call; only one moved its workspace root first.
    await storeSession(
      stack.ctx.sessionPersistence,
      fixtureHeader('session-a', workspace),
      sessionEvents([{ calls: [read] }, { calls: [read] }], { startTime: 1_000 }),
    )
    const moved = sessionEvents([{ calls: [read] }, { calls: [read] }], { startTime: 5_000 })
    const change: SessionEvent[] = [{
      type: 'workspace-root/change',
      seq: SessionSeq(moved.length),
      time: 6_000,
      data: { cwd: elsewhere },
    }]
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-b', workspace), [...moved, ...change])

    await stack.ctx.repetitionMiner.mine()

    const normalised = toolPatterns(await stack.ctx.repetitionMiner.patterns()).map(record => record.steps[0]?.normalised ?? '')
    // The Session that moved masks the path; the one that did not keeps its absolute form.
    expect(normalised.some(text => text.includes('<workspace>/app.ts'))).toBe(true)
    expect(normalised.some(text => text.includes('elsewhere'))).toBe(true)
  })

  it('stops adding evidence to a pattern once it holds the evidence bound', { timeout: 60_000 }, async () => {
    const stack = await boot()
    const read = readCall(workspace, 'src/app.ts')
    const turns = Array.from({ length: 7 }, () => ({ calls: [read] }))
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', workspace), sessionEvents(turns))

    await stack.ctx.repetitionMiner.mine()

    const note = findPattern(await stack.ctx.repetitionMiner.patterns(), ['read'])
    expect(note?.occurrences).toBe(7)
    expect(note?.evidence).toHaveLength(5)
  })
})

/** One stub snapshot for the refusing persistence fixture. */
function snapshot(id: string): SessionPersistenceSnapshot {
  return {
    header: { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1_000, isSeeded: false },
    revision: SessionPersistenceRevision(`rev:${id}`),
  }
}

/**
 * Boot a miner over a persistence backend that refuses every body read.
 * @param refusal - value each read rejects with; the default is an Error.
 * @param source - extraction to mine; defaults to `user-request`.
 * @returns the booted stack, registered for teardown.
 */
async function bootRefusingSessions(refusal?: unknown, source: PatternSource = 'user-request'): Promise<BootedStack> {
  const created = await createStackRoot()
  roots.push(created.root)
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(created.root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  new RefusingPersistence(ctx, [snapshot('session-refused')], refusal)
  await ctx.plugin(RepetitionMinerService, { source })
  const stack: BootedStack = {
    ctx,
    root: created.root,
    workspace: created.workspace,
    sessionsRoot: join(created.root, 'sessions'),
    storageRoot: join(created.root, 'storage'),
  }
  stacks.push(stack)
  return stack
}

/** A persistence backend that lists one snapshot and refuses every body read. */
class RefusingPersistence extends SessionPersistence {
  /**
   * @param ctx - context the service mounts on.
   * @param listed - snapshots the listing reports.
   * @param refusal - value every body read rejects with.
   */
  constructor(
    ctx: Context,
    private readonly listed: readonly SessionPersistenceSnapshot[],
    private readonly refusal: unknown = new Error('unreadable stored log'),
  ) {
    super(ctx)
  }

  create(): never {
    throw new Error('unused')
  }

  open(): Promise<never> {
    // oxlint-disable-next-line prefer-promise-reject-errors -- the fixture rejects with a non-Error on purpose.
    return Promise.reject(this.refusal)
  }

  flush(): Promise<void> {
    return Promise.resolve()
  }

  stat(): Promise<undefined> {
    return Promise.resolve(undefined)
  }

  list(): Promise<readonly SessionPersistenceSnapshot[]> {
    return Promise.resolve(this.listed)
  }
}
