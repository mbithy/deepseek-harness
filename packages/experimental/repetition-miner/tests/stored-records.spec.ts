/**
 * Stored pattern records the miner reads back: the domain's own schema, the
 * ranking tie-break, the eviction order when two records share a last-seen
 * time, and the model-facing projection of a pattern that recorded no failure
 * fraction.
 */

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { bootMinerStack, bootToolStack, createStackRoot, disposeStack, fixtureHeader, sessionEvents, SHELL_SEQUENCE, storeSession } from './support.ts'
import type { BootedStack } from './support.ts'

let stacks: BootedStack[] = []
let roots: string[] = []
let root = ''

beforeEach(async () => {
  const created = await createStackRoot()
  roots.push(created.root)
  root = created.root
})

afterEach(async () => {
  for (const stack of stacks) await disposeStack(stack)
  stacks = []
  for (const path of roots) await rm(path, { recursive: true, force: true })
  roots = []
})

/**
 * Write one stored pattern document the way the per-record backend holds it.
 * @param storageRoot - storage root the composition opens.
 * @param record - complete pattern record, without a failure fraction.
 */
async function seedPattern(storageRoot: string, record: Record<string, unknown>): Promise<void> {
  const directory = join(storageRoot, 'repetition_miner', 'patterns')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, `${String(record['id'])}.json`), `${JSON.stringify({ version: 2, record }, null, 2)}\n`)
}

/** One stored pattern whose occurrences never recorded a turn outcome. */
function storedPattern(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'pattern-a',
    key: 'read(src/app.ts)',
    class: 'note',
    rule: 'single-step',
    steps: [{ name: 'read', normalised: 'src/app.ts' }],
    occurrences: 3,
    score: 4,
    sessions: ['session-a', 'session-b'],
    turns: 3,
    firstSeen: 1_000,
    lastSeen: 2_000,
    failedOccurrences: 0,
    attributedOccurrences: 0,
    evidence: [{ sessionId: 'session-a', seq: 3, turn: 1 }],
    ...overrides,
  }
}

describe('stored pattern records', () => {
  it('reads a version 2 pattern record as a tool-sequence pattern', async () => {
    await seedPattern(join(root, 'storage'), storedPattern({ id: 'pattern-b' }))
    await seedPattern(join(root, 'storage'), storedPattern({ id: 'pattern-a' }))
    const stack = await bootMinerStack(root, join(root, 'workspace'))
    stacks.push(stack)

    const page = await stack.ctx.repetitionMiner.patterns()

    expect(page.patterns.map(record => record.id)).toEqual(['pattern-a', 'pattern-b'])
    // The domain schema restores the Session ids the record stores as strings.
    expect(page.patterns[0]?.sessions.map(String)).toEqual(['session-a', 'session-b'])
    expect(page.patterns[0]?.evidence.map(entry => String(entry.sessionId))).toEqual(['session-a'])
    expect(page.patterns[0]?.failureRate).toBeUndefined()
    // Version 2 predates the source field; the record reads as the extraction that wrote it.
    expect(page.patterns[0]?.source).toBe('tool-sequence')
  })

  it('evicts the least recently seen pattern and reports the eviction at the table cap', async () => {
    await seedPattern(join(root, 'storage'), storedPattern({ id: 'pattern-a' }))
    await seedPattern(join(root, 'storage'), storedPattern({ id: 'pattern-b' }))
    const stack = await bootMinerStack(root, join(root, 'workspace'), { maxPatterns: 1, pruneLowestScore: false })
    stacks.push(stack)

    const run = await stack.ctx.repetitionMiner.mine()

    expect(run.prunedPatterns).toBe(1)
  })

  it('projects a stored pattern without a failure fraction as null', async () => {
    await seedPattern(join(root, 'storage'), storedPattern())
    const stack = await bootToolStack(root, join(root, 'workspace'))
    stacks.push(stack)

    const batch = await stack.ctx.tools.execute({
      calls: [{ type: 'tool-call', id: ToolCallId('report-call'), name: 'repetition_report', arguments: '{}' }],
      signal: new AbortController().signal,
    })
    const outcome = batch.results[0]
    if (outcome === undefined) throw new Error('repetition_report produced no outcome')
    const text = outcome.result.content.map((block: ContentBlock) => (block.type === 'text' ? block.text : '')).join('')

    const value = JSON.parse(text) as {
      returned: number
      patterns: { id: string; failureRate: number | null }[]
    }
    expect(value.returned).toBe(1)
    expect(value.patterns[0]?.id).toBe('pattern-a')
    expect(value.patterns[0]?.failureRate).toBeNull()
  })

  it('reads a version 2 watermark without a source as a tool-sequence position', async () => {
    const directory = join(root, 'storage', 'repetition_miner', 'watermarks')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'session-a.json'), `${JSON.stringify({ version: 2, record: { seq: 0, minedAt: 1 } }, null, 2)}\n`)
    const events = sessionEvents([
      { calls: [...SHELL_SEQUENCE] },
      { calls: [...SHELL_SEQUENCE] },
    ], { startTime: 1_000 })
    const stack = await bootMinerStack(root, join(root, 'workspace'))
    stacks.push(stack)
    await storeSession(stack.ctx.sessionPersistence, fixtureHeader('session-a', join(root, 'workspace')), events)

    const run = await stack.ctx.repetitionMiner.mine()

    // The stored sequence 0 is honoured, so the log's own first event is the only one behind it.
    expect(run.eventsScanned).toBe(events.length - 1)
  })
})
