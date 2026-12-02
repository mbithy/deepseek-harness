/**
 * Behavior suite for the idle-maintenance pass: the free watermark check that
 * spawns nothing, exactly one child per pass that has material, failure and
 * deadline reporting that leave the watermark behind the log, the idle
 * predicate, and the report-only-on-change rule.
 */

import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import IdleMaintenanceService from '../src/index.ts'
import type { PassRecord } from '../src/types.ts'
import {
  appendSession,
  bootPass,
  createPassRoots,
  disposePass,
  fixtureHeader,
  gatedRow,
  mountPassComposition,
  ownerAgent,
  scanSummary,
  sessionEvents,
  SHELL_SEQUENCE,
  shellCall,
  storeSession,
} from './support.ts'
import type { BootedPass } from './support.ts'

let booted: BootedPass | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await disposePass(booted)
  booted = undefined
})

/** Seed one stored Session with one three-call turn and return its stored event count. */
async function seedSession(current: BootedPass, id = 'session-a'): Promise<number> {
  const events = sessionEvents([SHELL_SEQUENCE])
  await storeSession(current.ctx.sessionPersistence, fixtureHeader(id, current.workspace), events)
  return events.length
}

/** Append one more turn's worth of material after `stored` events. */
async function growSession(current: BootedPass, id: string, stored: number): Promise<void> {
  await appendSession(current.ctx.sessionPersistence, id, sessionEvents([[shellCall('git status')]], {
    firstSeq: stored,
    firstTurn: 2,
    startTime: 2_000,
  }))
}

/** Script one child run that prints the given rows and exits zero. */
function scriptRows(current: BootedPass, rows: Parameters<typeof scanSummary>[0]): void {
  current.subprocess.script.push({ exitCode: 0, stdout: JSON.stringify(scanSummary(rows)) })
}

/** The change notices the owner agent holds for its next step. */
function notices(agent: Agent): { text: string; summary: string }[] {
  const found: { text: string; summary: string }[] = []
  for (const message of agent.inbox.nextStep) {
    if (message.source.kind !== 'idle-maintenance') continue
    found.push({
      text: message.content.map(block => (block.type === 'text' ? block.text : '')).join(''),
      summary: message.source.form === 'notice' ? message.source.summary : '',
    })
  }
  return found
}

/** Make the persistence listing report an exact event count per stored Session. */
async function countEvents(current: BootedPass, count: number): Promise<void> {
  const list = current.ctx.sessionPersistence.list.bind(current.ctx.sessionPersistence)
  vi.spyOn(current.ctx.sessionPersistence, 'list')
    .mockImplementation(async () => (await list()).map(snapshot => ({ ...snapshot, eventCount: count })))
}

/** Wait for the automatic pass to store its first record. */
async function waitForPass(current: BootedPass): Promise<PassRecord> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const [record] = await current.ctx.idleMaintenance.history(1)
    if (record !== undefined) return record
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('no automatic pass completed within the timeout')
}

/** Wait for an automatic pass to log a warning. */
async function waitForWarnings(warnings: readonly string[]): Promise<void> {
  for (let attempt = 0; attempt < 500 && warnings.length === 0; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  if (warnings.length === 0) throw new Error('no automatic pass failure was logged within the timeout')
}

describe('idle-maintenance change detection', () => {
  it('does no scan and spawns no child while the corpus holds no new material', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    const beforeAnySession = await booted.ctx.idleMaintenance.runPass()
    expect(beforeAnySession.outcome).toBe('skipped')
    expect(beforeAnySession.skipReason).toBe('no-new-events')
    expect(booted.subprocess.spawns).toHaveLength(0)

    await seedSession(booted)
    const first = await booted.ctx.idleMaintenance.runPass()
    expect(first.outcome).toBe('reported')
    expect(booted.subprocess.spawns).toHaveLength(1)

    // Nothing was appended, so the listing still matches the watermark.
    const second = await booted.ctx.idleMaintenance.runPass()
    expect(second.outcome).toBe('skipped')
    expect(second.skipReason).toBe('no-new-events')
    expect(second.newEvents).toBe(0)
    expect(booted.subprocess.spawns).toHaveLength(1)
  })

  it('spawns exactly one child for one Session above minNewEvents', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('reported')
    // The JSONL backend reports no cheap event count, so the material is real but unmeasured.
    expect(record.unmeasuredMaterial).toBe(true)
    expect(booted.subprocess.spawns).toHaveLength(1)
    const argv = booted.subprocess.spawns[0]?.argv ?? []
    expect(argv[0]).toBe(process.execPath)
    expect(argv[1]?.endsWith('scan-child.js')).toBe(true)
    expect(argv.slice(2)).toEqual([
      '--sessions-root', booted.sessionsRoot,
      '--storage-root', booted.storageRoot,
    ])
  })
})

describe('idle-maintenance child failures', () => {
  it('reports a non-zero child and leaves the watermark for the next pass to retry', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 1, stderr: 'miner exploded' })
    const failed = await booted.ctx.idleMaintenance.runPass()
    expect(failed.outcome).toBe('failed')
    expect(failed.failure).toContain('exited with code 1')
    expect(failed.failure).toContain('miner exploded')

    // The watermark did not move, so the same material is still pending and the
    // pass spawns the child again rather than waiting for the corpus to grow.
    booted.subprocess.script.push({ exitCode: 1, stderr: 'still broken' })
    const retried = await booted.ctx.idleMaintenance.runPass()
    expect(retried.outcome).toBe('failed')
    expect(retried.unmeasuredMaterial).toBe(true)
    expect(booted.subprocess.spawns).toHaveLength(2)

    // No digest was stored, so the recovered pass reports every gated row as new.
    scriptRows(booted, [gatedRow()])
    const recovered: PassRecord = await booted.ctx.idleMaintenance.runPass()
    expect(recovered).toMatchObject({ outcome: 'reported', newPatterns: 1, failureCrossings: 0 })
  })

  it('terminates a child that exceeds the wall clock and reports it', async () => {
    booted = await bootPass({ minNewEvents: 1, maxWallClockMs: 20 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 0, hang: true })
    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).toContain('exceeded 20ms and was terminated')
    expect(booted.subprocess.terminated).toHaveLength(1)
    expect(booted.subprocess.spawns).toHaveLength(1)
  })

  it('reports an invalid child summary instead of trusting it', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 0, stdout: JSON.stringify({ run: {}, refused: 0 }) })
    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).toContain('invalid summary')
  })
})

describe('idle-maintenance idle predicate', () => {
  it('does not run while the owner agent is running', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    const owner = ownerAgent(booted)
    owner.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    expect(owner.status).toBe('running')
    try {
      const record = await booted.ctx.idleMaintenance.runPass()
      expect(record).toMatchObject({ outcome: 'skipped', skipReason: 'agent-busy' })
      expect(booted.subprocess.spawns).toHaveLength(0)
    } finally {
      owner.cancel({ kind: 'user' })
      await owner.whenIdle()
    }
  })

  it('does not run when the configured owner is not loaded', async () => {
    booted = await bootPass({ agent: 'ghost-session', minNewEvents: 1 }, { createOwner: false })
    await seedSession(booted)
    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record).toMatchObject({ outcome: 'skipped', skipReason: 'agent-unknown' })
    expect(booted.subprocess.spawns).toHaveLength(0)
  })
})

describe('idle-maintenance reporting', () => {
  it('reports nothing when a pass finds no change', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    const stored = await seedSession(booted)
    scriptRows(booted, [gatedRow()])
    const first = await booted.ctx.idleMaintenance.runPass()
    expect(first).toMatchObject({ outcome: 'reported', newPatterns: 1 })
    const owner = ownerAgent(booted)
    expect(notices(owner)).toHaveLength(1)

    await growSession(booted, 'session-a', stored)
    scriptRows(booted, [gatedRow()])
    const second = await booted.ctx.idleMaintenance.runPass()
    expect(second).toMatchObject({ outcome: 'unchanged', newPatterns: 0, failureCrossings: 0 })
    expect(second.notified).toBeUndefined()
    expect(notices(owner)).toHaveLength(1)
  })

  it('injects one bounded notice for a new gate-passing pattern and a failure-rate crossing', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    const stored = await seedSession(booted)
    const known = gatedRow({ id: 'pattern-known', key: 'pwsh(git status)' })
    const quiet = gatedRow({ id: 'pattern-quiet', class: 'note', key: 'pwsh(Get-Date)', failureRate: 0.1 })
    scriptRows(booted, [known, quiet])
    await booted.ctx.idleMaintenance.runPass()
    const owner = ownerAgent(booted)
    expect(notices(owner)).toHaveLength(1)

    await growSession(booted, 'session-a', stored)
    const failing = gatedRow({ id: 'pattern-known', key: 'pwsh(git status)', failureRate: 0.4 })
    const added = gatedRow({ id: 'pattern-added', class: 'skill', key: 'read > edit > pwsh(npm test)' })
    scriptRows(booted, [failing, quiet, added])
    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record).toMatchObject({ outcome: 'reported', newPatterns: 1, failureCrossings: 1, notified: true })

    const found = notices(owner)
    expect(found).toHaveLength(2)
    const text = found[1]?.text ?? ''
    expect(text).toContain('[IDLE MAINTENANCE]')
    expect(text).toContain('new_patterns: 1')
    expect(text).toContain('failure_rate_crossings: 1')
    expect(text).toContain('- new skill occurrences=3 sessions=2 failure_rate=none')
    expect(text).toContain('- failing script occurrences=3 sessions=2 failure_rate=0.40')
    expect(found[1]?.summary).toBe('idle maintenance: 1 new pattern(s), 1 failure-rate crossing(s)')
  })
})

describe('idle-maintenance configuration and history', () => {
  it('fails at load when enabled without the deployment values a pass needs', async () => {
    const roots = await createPassRoots()
    const ctx = new Context()
    try {
      await mountPassComposition(ctx, roots)
      await expect(ctx.plugin(IdleMaintenanceService, { enabled: true }))
        .rejects.toThrow(/a pass requires agent, sessionsRoot, storageRoot/)
    } finally {
      await ctx.fiber.dispose()
      await rm(roots.root, { recursive: true, force: true })
    }
  })

  it('refuses a manual pass the deployment did not configure', async () => {
    booted = await bootPass({ agent: '', sessionsRoot: '', storageRoot: '' }, { createOwner: false })
    await expect(booted.ctx.idleMaintenance.runPass())
      .rejects.toThrow(/a pass requires agent, sessionsRoot, storageRoot/)
    expect(booted.subprocess.spawns).toHaveLength(0)
  })

  it('keeps the last 20 passes and rejects an invalid history bound', async () => {
    booted = await bootPass({}, { createOwner: false })
    let last: PassRecord | undefined
    for (let index = 0; index < 21; index += 1) last = await booted.ctx.idleMaintenance.runPass()
    const history = await booted.ctx.idleMaintenance.history(50)
    expect(history).toHaveLength(20)
    expect(history.some(record => record.id === last?.id)).toBe(true)
    expect(history.every(record => record.skipReason === 'agent-unknown')).toBe(true)
    await expect(booted.ctx.idleMaintenance.history(0)).rejects.toThrow(TypeError)
  })

  it('names the one deployment value a pass is missing', async () => {
    booted = await bootPass({ agent: '' }, { createOwner: false })
    await expect(booted.ctx.idleMaintenance.runPass())
      .rejects.toThrow(/requires agent; set it in the plugin config/u)
  })

  it('orders passes that share one start time by id and keeps the newest', async () => {
    booted = await bootPass({}, { createOwner: false })
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const ids: string[] = []
    for (let index = 0; index < 21; index += 1) ids.push((await booted.ctx.idleMaintenance.runPass()).id)

    const history = await booted.ctx.idleMaintenance.history(50)
    expect(history).toHaveLength(20)
    // With one start time for every pass, the id decides the order.
    const returned = history.map(record => record.id)
    expect(returned).toEqual([...returned].sort((left, right) => right.localeCompare(left)))
    // The record just written always keeps its slot.
    expect(returned).toContain(ids[20])
    expect(ids.filter(id => !returned.includes(id))).toHaveLength(1)
  })
})

describe('idle-maintenance material floor with counted events', () => {
  it('applies the floor when the backend reports exact event counts', async () => {
    booted = await bootPass({ minNewEvents: 200 })
    await seedSession(booted)
    await countEvents(booted, 7)

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record).toMatchObject({ outcome: 'skipped', skipReason: 'below-min-new-events', newEvents: 14 })
    expect(record.unmeasuredMaterial).toBeUndefined()
    expect(booted.subprocess.spawns).toHaveLength(0)
  })

  it('reports counted material on a failed scan and on a completed one', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    await countEvents(booted, 7)

    booted.subprocess.script.push({ exitCode: 1, stderr: 'boom' })
    const failed = await booted.ctx.idleMaintenance.runPass()
    expect(failed).toMatchObject({ outcome: 'failed', newEvents: 14 })
    expect(failed.unmeasuredMaterial).toBeUndefined()

    scriptRows(booted, [gatedRow()])
    const reported = await booted.ctx.idleMaintenance.runPass()
    expect(reported).toMatchObject({ outcome: 'reported', newEvents: 14 })
    expect(reported.unmeasuredMaterial).toBeUndefined()
  })
})

describe('idle-maintenance child protocol failures', () => {
  it('reports a child the provider could not spawn', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 0, spawnFailure: new Error('no such executable') })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).toContain('could not be spawned')
    expect(record.failure).toContain('no such executable')
  })

  it('keeps the text of a spawn refusal that is not an Error', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 0, spawnFailure: 'spawn refused' })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).toContain('spawn refused')
  })

  it('reports a child whose exit facts could not be read', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 0, doneFailure: new Error('process table lost'), stdout: 'partial' })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).toContain('the scan child failed')
    expect(record.failure).toContain('process table lost')
    expect(record.failure).toContain('stdout: partial')
  })

  it('reports a child that reported no exit code', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: null })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).toContain('reported no exit code')
  })

  it('reports a child that printed no JSON summary', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 0, stdout: 'not json' })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).toContain('printed no JSON summary')
  })

  it('keeps the tail of each collected stream in the failure text', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 1, stdout: `ignored ${'o'.repeat(300)}`, stderr: `dropped ${'e'.repeat(300)}` })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    // Each stream contributes its last 120 characters, the head keeps the account.
    expect(record.failure).toContain(`stdout: ${'o'.repeat(120)}`)
    expect(record.failure?.endsWith(`stderr: ${'e'.repeat(120)}`)).toBe(true)
    expect(record.failure).toContain('exited with code 1')
  })

  it('omits a stream the provider did not collect', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    booted.subprocess.script.push({ exitCode: 1, omitStdout: true, stderr: 'boom' })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.outcome).toBe('failed')
    expect(record.failure).not.toContain('stdout:')
    expect(record.failure).toContain('stderr: boom')
  })
})

describe('idle-maintenance notice delivery', () => {
  it('reports a notice it could not deliver and keeps the scan', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    scriptRows(booted, [gatedRow()])
    const warnings: string[] = []
    booted.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof booted.ctx.logger.warn
    vi.spyOn(ownerAgent(booted), 'inject').mockImplementation(() => {
      throw new Error('inbox closed')
    })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record).toMatchObject({ outcome: 'reported', newPatterns: 1, notified: false })
    expect(warnings.some(message => message.includes('could not deliver the notice'))).toBe(true)
    expect(warnings.some(message => message.includes('inbox closed'))).toBe(true)
  })

  it('keeps the text of a delivery failure that is not an Error', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    await seedSession(booted)
    scriptRows(booted, [gatedRow()])
    const warnings: string[] = []
    booted.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof booted.ctx.logger.warn
    vi.spyOn(ownerAgent(booted), 'inject').mockImplementation(() => {
      throw 'idle inbox closed'
    })

    const record = await booted.ctx.idleMaintenance.runPass()
    expect(record.notified).toBe(false)
    expect(warnings.some(message => message.endsWith('idle inbox closed'))).toBe(true)
  })
})

describe('idle-maintenance automatic passes', () => {
  it('runs a pass when the interval elapses', async () => {
    booted = await bootPass({ enabled: true, intervalMs: 1_000, minNewEvents: 1 })
    await seedSession(booted)

    const record = await waitForPass(booted)
    expect(record.outcome).toBe('reported')
    expect(booted.subprocess.spawns).toHaveLength(1)
  }, 20_000)

  it('logs an automatic pass that failed', async () => {
    booted = await bootPass({ enabled: true, intervalMs: 1_000 })
    const warnings: string[] = []
    booted.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof booted.ctx.logger.warn
    vi.spyOn(booted.ctx.sessionPersistence, 'list').mockRejectedValue(new Error('listing unavailable'))

    await waitForWarnings(warnings)
    expect(warnings[0]).toContain('automatic pass failed')
    expect(warnings[0]).toContain('listing unavailable')
  }, 20_000)
})

describe('idle-maintenance queue', () => {
  it('rejects a manual pass whose listing failed and keeps later passes running', async () => {
    booted = await bootPass({ minNewEvents: 1 })
    vi.spyOn(booted.ctx.sessionPersistence, 'list').mockRejectedValueOnce(new Error('listing unavailable'))

    await expect(booted.ctx.idleMaintenance.runPass()).rejects.toThrow(/listing unavailable/u)
    const after = await booted.ctx.idleMaintenance.runPass()
    expect(after).toMatchObject({ outcome: 'skipped', skipReason: 'no-new-events' })
  })
})
