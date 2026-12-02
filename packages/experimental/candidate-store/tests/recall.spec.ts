/**
 * Recall revalidation: the environment recorded at validation is diffed against
 * the current world, the diff is stored as the revalidation brief, and the
 * re-proposed candidate starts without a measurement.
 */

import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recallRecord } from '../src/spec.ts'
import type { ProposeRequest } from '../src/types.ts'
import { DAY, bootStack, bootStackAt, createPaths, mediumTable, proposeRequest, rejectionOf } from './support.ts'
import type { Stack, StackPaths } from './support.ts'

let stack: Stack | undefined
let extraPaths: StackPaths | undefined

afterEach(async () => {
  await stack?.dispose()
  stack = undefined
  if (extraPaths !== undefined) {
    await rm(extraPaths.root, { recursive: true, force: true })
    extraPaths = undefined
  }
})

/** Promote, archive with two sweeps, and return the archived candidate id. */
async function archiveOne(
  current: Stack,
  overrides: Partial<ProposeRequest> = {},
): Promise<{ id: string; patternId: string; name: string }> {
  const store = current.ctx.candidateStore
  const request = proposeRequest(current, overrides)
  const proposed = await store.propose(request)
  await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
  await store.promote(proposed.id, 'human-approved')
  const now = Date.now()
  await store.sweep(now + 31 * DAY)
  await store.sweep(now + 32 * DAY)
  return { id: proposed.id, patternId: request.patternId ?? '', name: proposed.name }
}

describe('candidate-store recall', () => {
  it('reports a project root that no longer resolves, and re-proposes without a measurement', async () => {
    stack = await bootStack({ storage: 'memory', toolVersions: { node: '22.0.0' } })
    const archived = await archiveOne(stack)
    await rm(stack.workspace, { recursive: true, force: true })

    const recall = await stack.ctx.candidateStore.recallRequest(archived.patternId)
    expect(recall).toBeDefined()
    if (recall === undefined) throw new Error('expected a recall')
    expect(recall.diff.projectRoot).toEqual({ recorded: stack.workspace, current: null })
    expect(recall.diff.changed).toEqual(['projectRoot'])
    expect(recall.diff.commandShapes.recorded).toEqual(['git status', 'npm test'])
    expect(recall.diff.commandShapes.current).toEqual(['git status', 'npm test'])
    expect(recall.diff.toolVersions).toEqual([{ name: 'node', recorded: '22.0.0', current: '22.0.0' }])
    expect(recall.brief).toContain('no longer resolves')

    const candidate = stack.ctx.candidateStore.get(recall.candidateId)
    expect(candidate?.state).toBe('proposed')
    expect(candidate?.measurement).toBeUndefined()
    expect(candidate?.environment.projectRoot).toBe(stack.workspace)
    expect(await rejectionOf(stack.ctx.candidateStore.promote(recall.candidateId, 'measured'))).toBe('CANDIDATE_UNMEASURED')
  })

  it('returns undefined when the pattern has no archived candidate', async () => {
    stack = await bootStack({ storage: 'memory' })
    expect(await stack.ctx.candidateStore.recallRequest('pattern-never-seen')).toBeUndefined()
    const request = proposeRequest(stack)
    const proposed = await stack.ctx.candidateStore.propose(request)
    expect(await stack.ctx.candidateStore.recallRequest(request.patternId ?? '')).toBeUndefined()
    expect(stack.ctx.candidateStore.get(proposed.id)?.state).toBe('proposed')
  })

  it('stores the recall and its diff, and keeps both across a reopen', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths, { storage: 'memory', toolVersions: { node: '22.0.0' } })
    let recallId = ''
    let candidateId = ''
    let archivedId = ''
    try {
      const archived = await archiveOne(first)
      archivedId = archived.id
      const recall = await first.ctx.candidateStore.recallRequest(archived.patternId, {
        projectRoot: paths.workspace,
        commandShapes: ['git status --short', 'npm test'],
        toolVersions: { node: '24.0.0' },
      })
      if (recall === undefined) throw new Error('expected a recall')
      recallId = recall.id
      candidateId = recall.candidateId
      expect(recall.diff.changed).toEqual(['commandShapes', 'toolVersions'])
      const stored = recallRecord.parse(mediumTable(first, 'recalls')?.get(recall.id))
      expect(stored.recallCount).toBe(1)
      expect(stored.diff.changed).toEqual(['commandShapes', 'toolVersions'])
      expect(stored.brief).toContain('re-enters as proposed')
    } finally {
      await first.dispose()
    }

    // Reopen the same medium: the recalled record, the new candidate, and the recall survive.
    stack = await bootStackAt(paths, { storage: 'memory', media: first.media, toolVersions: { node: '22.0.0' } })
    expect(mediumTable(stack, 'recalls')?.has(recallId)).toBe(true)
    expect(stack.ctx.candidateStore.get(archivedId)?.state).toBe('recalled')
    const reopened = stack.ctx.candidateStore.get(candidateId)
    expect(reopened?.state).toBe('proposed')
    expect(reopened?.recallCount).toBe(1)
    expect(reopened?.recalledFrom).toBe(archivedId)
    expect(await stack.ctx.candidateStore.recallRequest(reopened?.patternId ?? '')).toBeUndefined()
  })

  it('recalls the candidate one sweep archived last by sequence, not by id', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    // Candidate ids are random UUIDs, so repeating the scenario shows the choice
    // follows the archive sequence rather than whichever id happens to sort higher.
    const iterations = 12
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      const patternId = `pattern-batch-archive-${String(iteration)}`
      // Alternate the order the two candidates enter the store, so the candidate
      // archived last is not always the one created last.
      const order = iteration % 2 === 0
        ? ['first-archived-skill', 'second-archived-skill']
        : ['second-archived-skill', 'first-archived-skill']
      const ids: string[] = []
      for (const name of order) {
        const request = proposeRequest(stack, { patternId, name })
        const proposed = await store.propose(request)
        await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
        await store.promote(proposed.id, 'human-approved')
        ids.push(proposed.id)
      }

      // One sweep marks both stale, the next archives both at the same clock.
      const now = Date.now()
      await store.sweep(now + 31 * DAY)
      const sweep = await store.sweep(now + 32 * DAY)
      expect([...sweep.archived].sort()).toEqual([...ids].sort())

      const archived = ids.map((id) => {
        const record = store.get(id)
        if (record === undefined) throw new Error(`expected archived candidate "${id}"`)
        return record
      })
      // A single sweep clock: archivedAt is identical, so time cannot decide.
      expect(new Set(archived.map(record => record.archivedAt)).size).toBe(1)
      // The transition sequence is the only field that tells the two apart.
      expect(archived[0]?.sequence).not.toBe(archived[1]?.sequence)
      const newest = archived.reduce((left, right) => ((right.sequence ?? 0) > (left.sequence ?? 0) ? right : left))

      const recall = await store.recallRequest(patternId)
      expect(recall?.recalledCandidateId).toBe(newest.id)
      expect(recall?.recallCount).toBe(1)
      expect(store.get(newest.id)?.state).toBe('recalled')
      const proposed = store.get(recall?.candidateId ?? '')
      expect(proposed?.recallCount).toBe(1)
      expect(proposed?.recalledFrom).toBe(newest.id)
    }
  }, 60_000)

  it('loads a record written before the sequence field existed and orders it behind every sequenced record', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths)
    let legacyId = ''
    let patternId = ''
    try {
      const legacy = await archiveOne(first)
      legacyId = legacy.id
      patternId = legacy.patternId
    } finally {
      await first.dispose()
    }

    // Restate the stored document as the version 1 domain wrote it: no sequence.
    const documentPath = join(paths.storageRoot, 'candidate_store', 'candidates', `${legacyId}.json`)
    const document = JSON.parse(await readFile(documentPath, 'utf8')) as { version: number; record: Record<string, unknown> }
    expect(document.version).toBe(2)
    const record = { ...document.record }
    delete record['sequence']
    await writeFile(documentPath, `${JSON.stringify({ version: 1, record }, null, 2)}\n`)

    // The compatible version still loads, and the absent sequence is reported as absent.
    stack = await bootStackAt(paths)
    const loaded = stack.ctx.candidateStore.get(legacyId)
    expect(loaded?.state).toBe('archived')
    expect(loaded?.sequence).toBeUndefined()

    // A candidate transitioned after the field existed is the one a recall re-proposes.
    const sequenced = await archiveOne(stack, { name: 'sequenced-archived-skill' })
    expect(sequenced.patternId).toBe(patternId)
    const recall = await stack.ctx.candidateStore.recallRequest(patternId)
    expect(recall?.recalledCandidateId).toBe(sequenced.id)
    expect(recall?.recallCount).toBe(1)
  })
})
