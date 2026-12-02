/**
 * The store's failure paths: what a caller observes when the disk, the durable
 * records, or a cleanup step rejects, and the compensation each operation runs
 * before it reports the failure.
 */

import { existsSync } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DAY, bootStack, bootStackAt, createPaths, proposeRequest, rejectionOf } from './support.ts'
import type { Stack, StackPaths } from './support.ts'

let stack: Stack | undefined
let extraPaths: StackPaths | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await stack?.dispose()
  stack = undefined
  if (extraPaths !== undefined) {
    await rm(extraPaths.root, { recursive: true, force: true })
    extraPaths = undefined
  }
})

/** Provision one active candidate so a failure test has something to archive. */
async function staged(current: Stack, name = 'repeatable-deploy-check'): Promise<string> {
  const store = current.ctx.candidateStore
  const proposed = await store.propose(proposeRequest(current, { name }))
  await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
  await store.promote(proposed.id, 'human-approved')
  return proposed.id
}

/** Provision one archived candidate. */
async function archived(current: Stack, name = 'repeatable-deploy-check'): Promise<string> {
  const id = await staged(current, name)
  const now = Date.now()
  await current.ctx.candidateStore.sweep(now + 31 * DAY)
  await current.ctx.candidateStore.sweep(now + 32 * DAY)
  return id
}

/** Every draft file currently under the body root. */
async function draftFiles(current: Stack): Promise<string[]> {
  try {
    const entries = await readdir(current.bodiesRoot, { recursive: true, withFileTypes: true })
    return entries.filter(entry => entry.isFile()).map(entry => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

describe('a draft that cannot be written', () => {
  it('reports the failed draft and leaves no candidate record behind', async () => {
    stack = await bootStack({ storage: 'memory' })
    vi.spyOn(stack.ctx.fs, 'writeText').mockRejectedValue(new Error('disk full'))

    expect(await rejectionOf(stack.ctx.candidateStore.propose(proposeRequest(stack)))).toBe('CANDIDATE_DRAFT_FAILED')
    expect(stack.ctx.candidateStore.list()).toHaveLength(0)
    expect(await draftFiles(stack)).toEqual([])
  })
})

describe('a durable write the medium refused', () => {
  it('reports the refused proposal and removes the draft it already wrote', async () => {
    stack = await bootStack({ storage: 'memory' })
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    media.failNextWrites = 1

    await expect(stack.ctx.candidateStore.propose(proposeRequest(stack))).rejects.toThrow(/injected write failure/u)
    expect(stack.ctx.candidateStore.list()).toHaveLength(0)
    // The body and evidence the draft wrote are gone, so no orphan is left to be scanned.
    expect(await draftFiles(stack)).toEqual([])
  })

  it('reports the refused promotion and removes the skill file it already wrote', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    media.failNextWrites = 1

    await expect(store.promote(proposed.id, 'human-approved')).rejects.toThrow(/injected write failure/u)
    // The record still says measured, so the rollback removed the file it wrote.
    expect(store.get(proposed.id)?.state).toBe('measured')
    expect(existsSync(join(stack.skillsDir, proposed.name, 'SKILL.md'))).toBe(false)
  })

  it('reports the file a failed rollback could not remove', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    const warnings: string[] = []
    stack.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof stack.ctx.logger.warn
    vi.spyOn(stack.ctx.fs, 'deleteFile').mockRejectedValue(new Error('read-only mount'))
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    media.failNextWrites = 1

    await expect(store.promote(proposed.id, 'human-approved')).rejects.toThrow(/injected write failure/u)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('could not remove')
    expect(warnings[0]).toContain('read-only mount')
  })

  it('reports the refused activation when the skills directory rejects the write', async () => {
    const paths = await createPaths()
    extraPaths = paths
    stack = await bootStackAt(paths, { storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    vi.spyOn(stack.ctx.fs, 'writeText').mockRejectedValueOnce(new Error('permission denied'))

    expect(await rejectionOf(store.promote(proposed.id, 'human-approved'))).toBe('CANDIDATE_ACTIVATION_FAILED')
    expect(store.get(proposed.id)?.state).toBe('measured')
  })
})

describe('a recall that cannot be committed', () => {
  it('reports a recall whose first write the medium refused', async () => {
    stack = await bootStack({ storage: 'memory' })
    const archivedId = await archived(stack)
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    media.failNextWrites = 1

    expect(await rejectionOf(stack.ctx.candidateStore.recallRequest('pattern-repeatable-deploy-check')))
      .toBe('CANDIDATE_RECALL_FAILED')
    expect(stack.ctx.candidateStore.get(archivedId)?.state).toBe('archived')
    // The archived candidate keeps its draft; the failed recall left no second copy.
    const drafts = await draftFiles(stack)
    expect(drafts.filter(file => file === 'body.md')).toHaveLength(1)
    expect(drafts.filter(file => file === 'evidence.json')).toHaveLength(1)
  })

  it('restores the archived record and removes the record it proposed', async () => {
    stack = await bootStack({ storage: 'memory' })
    const archivedId = await archived(stack)
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    // Fail only the recall-row write, after both candidate writes succeeded.
    let armed = false
    stack.ctx.on('domain/changed', (change) => {
      if (armed || change.table !== 'candidates' || change.operation !== 'put' || change.key !== archivedId) return
      armed = true
      media.failNextWrites = 1
    })

    expect(await rejectionOf(stack.ctx.candidateStore.recallRequest('pattern-repeatable-deploy-check')))
      .toBe('CANDIDATE_RECALL_FAILED')
    expect(stack.ctx.candidateStore.get(archivedId)?.state).toBe('archived')
    expect(stack.ctx.candidateStore.list({ state: 'proposed' })).toHaveLength(0)
    // Only the archived candidate's retained draft survives; the failed recall's is gone.
    expect((await draftFiles(stack)).filter(file => file === 'body.md')).toHaveLength(1)
    expect((await draftFiles(stack)).filter(file => file === 'evidence.json')).toHaveLength(1)
  })

  it('logs both compensations it could not complete', async () => {
    stack = await bootStack({ storage: 'memory' })
    const archivedId = await archived(stack)
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    const errors: string[] = []
    stack.ctx.logger.error = ((message: string) => void errors.push(message)) as typeof stack.ctx.logger.error
    // Fail the recall row and both compensating writes behind it.
    let armed = false
    stack.ctx.on('domain/changed', (change) => {
      if (armed || change.table !== 'candidates' || change.operation !== 'put' || change.key !== archivedId) return
      armed = true
      media.failNextWrites = 3
    })

    expect(await rejectionOf(stack.ctx.candidateStore.recallRequest('pattern-repeatable-deploy-check')))
      .toBe('CANDIDATE_RECALL_FAILED')
    expect(errors).toHaveLength(2)
    expect(errors[0]).toContain('could not restore candidate')
    expect(errors[1]).toContain('could not remove candidate')
  })
})

describe('a body that cannot be read', () => {
  it('reports a body file that is gone', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await rm(join(stack.bodiesRoot, proposed.bodyPath))

    expect(await rejectionOf(store.readBody(proposed.id))).toBe('CANDIDATE_BODY_UNAVAILABLE')
  })

  it('keeps the text of a read failure that is not an Error', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    vi.spyOn(stack.ctx.fs, 'readText').mockRejectedValue('body vanished')

    await expect(store.readBody(proposed.id)).rejects.toThrow(/body vanished/u)
  })
})

describe('retirement failures', () => {
  it('reports an archived body it could not delete instead of failing the sweep', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths, { storage: 'memory' })
    const archivedId = await archived(first)
    const record = first.ctx.candidateStore.get(archivedId)
    if (record === undefined) throw new Error('expected the archived candidate')
    const bodyPath = join(paths.bodiesRoot, record.bodyPath)
    // The body is a directory and the evidence file is already gone.
    await rm(bodyPath)
    await mkdir(bodyPath)
    await rm(join(paths.bodiesRoot, record.id, 'evidence.json'))
    await first.dispose()

    stack = await bootStackAt(paths, { storage: 'memory', media: first.media, activeProjectRoots: [] })
    const sweeps = await stack.ctx.candidateStore.sweep(Date.now() + 366 * DAY, { deleteArchived: true })
    expect(sweeps.deleted).toEqual([archivedId])
    expect(sweeps.failures).toEqual([])
  })

  it('logs a body it could not inspect while deleting', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths, { storage: 'memory' })
    const archivedId = await archived(first)
    await first.dispose()

    stack = await bootStackAt(paths, { storage: 'memory', media: first.media, activeProjectRoots: [] })
    const warnings: string[] = []
    stack.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof stack.ctx.logger.warn
    vi.spyOn(stack.ctx.fs, 'stat').mockRejectedValueOnce(new Error('permission denied'))

    const sweeps = await stack.ctx.candidateStore.sweep(Date.now() + 366 * DAY, { deleteArchived: true })
    expect(sweeps.deleted).toEqual([archivedId])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('could not remove')
    expect(warnings[0]).toContain('permission denied')
  })

  it('reports a deletion the medium refused without aborting the sweep', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths, { storage: 'memory' })
    const archivedId = await archived(first)
    await first.dispose()

    stack = await bootStackAt(paths, { storage: 'memory', media: first.media, activeProjectRoots: [] })
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    media.failNextWrites = 1

    const sweeps = await stack.ctx.candidateStore.sweep(Date.now() + 366 * DAY, { deleteArchived: true })
    expect(sweeps.deleted).toEqual([])
    expect(sweeps.failures).toEqual([{ candidateId: archivedId, operation: 'delete', reason: 'injected write failure' }])
    expect(stack.ctx.candidateStore.get(archivedId)?.state).toBe('archived')
  })

  it('archives a stale candidate whose skill file is already gone', async () => {
    stack = await bootStack({ storage: 'memory' })
    const id = await staged(stack)
    const record = stack.ctx.candidateStore.get(id)
    if (record === undefined) throw new Error('expected the active candidate')
    const now = Date.now()
    await stack.ctx.candidateStore.sweep(now + 31 * DAY)
    await rm(join(stack.skillsDir, record.name, 'SKILL.md'))

    const sweeps = await stack.ctx.candidateStore.sweep(now + 32 * DAY)
    expect(sweeps.archived).toEqual([id])
  })

  it('reports an archived candidate whose skill path is not a file', async () => {
    stack = await bootStack({ storage: 'memory' })
    const id = await staged(stack)
    const record = stack.ctx.candidateStore.get(id)
    if (record === undefined) throw new Error('expected the active candidate')
    const now = Date.now()
    await stack.ctx.candidateStore.sweep(now + 31 * DAY)
    const skillPath = join(stack.skillsDir, record.name, 'SKILL.md')
    await rm(skillPath)
    await mkdir(skillPath)

    const sweeps = await stack.ctx.candidateStore.sweep(now + 32 * DAY)
    expect(sweeps.archived).toEqual([])
    expect(sweeps.failures).toEqual([{ candidateId: id, operation: 'archive', reason: 'repeatable-deploy-check/SKILL.md is not a regular file' }])
  })

  it('reports a project root it could not inspect', async () => {
    stack = await bootStack({ storage: 'memory' })
    const archivedId = await archived(stack)
    const warnings: string[] = []
    stack.ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof stack.ctx.logger.warn
    const patternId = stack.ctx.candidateStore.get(archivedId)?.patternId ?? ''
    vi.spyOn(stack.ctx.fs, 'stat').mockRejectedValueOnce(new Error('permission denied'))

    const recall = await stack.ctx.candidateStore.recallRequest(patternId)
    expect(recall?.environment.projectRoot).toBeNull()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('could not inspect project root')
  })
})
