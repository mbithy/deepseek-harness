/**
 * The lifecycle round trip, the measured promotion gate, the two-sweep stale
 * then archive sequence, explicit deletion, and the recall that re-enters as
 * proposed. Every age is injected through the sweep clock; nothing sleeps.
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { DAY, bootStack, bootStackAt, createPaths, mediumTable, proposeRequest, rejectionOf } from './support.ts'
import type { Stack, StackPaths } from './support.ts'

let stack: Stack | undefined
let extraPaths: StackPaths | undefined

afterEach(async () => {
  await stack?.dispose()
  stack = undefined
  if (extraPaths !== undefined) {
    const { rm } = await import('node:fs/promises')
    await rm(extraPaths.root, { recursive: true, force: true })
    extraPaths = undefined
  }
})

/** Read one promoted skill file and split its YAML frontmatter from its body. */
async function readSkill(path: string): Promise<{ frontmatter: Record<string, unknown>; body: string }> {
  const text = await readFile(path, 'utf8')
  const match = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/u.exec(text)
  if (match?.[1] === undefined || match[2] === undefined) throw new Error(`not a skill file:\n${text}`)
  const parsed: unknown = parseYaml(match[1])
  if (typeof parsed !== 'object' || parsed === null) throw new Error('frontmatter is not a mapping')
  return { frontmatter: parsed as Record<string, unknown>, body: match[2] }
}

describe('candidate-store lifecycle', () => {
  it('keeps a proposal invisible, then activates, goes stale, archives, and recalls as proposed', async () => {
    stack = await bootStack({ storage: 'memory', toolVersions: { node: '22.0.0' } })
    const store = stack.ctx.candidateStore
    const request = proposeRequest(stack)
    const proposed = await store.propose(request)
    expect(proposed.state).toBe('proposed')
    expect(proposed.recallCount).toBe(0)
    expect(proposed.environment.toolVersions).toEqual({ node: '22.0.0' })

    // The draft lives under the body root with its evidence, and nowhere the loader scans.
    const draftPath = join(stack.bodiesRoot, proposed.bodyPath)
    expect(await readFile(draftPath, 'utf8')).toBe(`${request.body.replace(/\n+$/u, '')}\n`)
    const evidence = JSON.parse(await readFile(join(stack.bodiesRoot, proposed.id, 'evidence.json'), 'utf8')) as {
      proposedAt: number
      projectRoot: string
      evidence: { occurrences: number; sessions: string[] }
    }
    expect(evidence.proposedAt).toBe(proposed.createdAt)
    expect(evidence.projectRoot).toBe(stack.workspace)
    expect(evidence.evidence.occurrences).toBe(3)
    expect(evidence.evidence.sessions).toEqual(['session-a', 'session-b'])
    const skillPath = join(stack.skillsDir, proposed.name, 'SKILL.md')
    expect(existsSync(skillPath)).toBe(false)

    // Promotion is refused until a measurement exists.
    expect(await rejectionOf(store.promote(proposed.id, 'measured'))).toBe('CANDIDATE_UNMEASURED')
    expect(await rejectionOf(store.promote(proposed.id, 'human-approved'))).toBe('CANDIDATE_UNMEASURED')

    const measured = await store.attachMeasurement(proposed.id, {
      kind: 'trial',
      trialId: 'trial-1',
      suiteId: 'suite-1',
      revisionId: 'revision-1',
      baselineScore: 0.5,
      candidateScore: 0.75,
    })
    expect(measured.state).toBe('measured')

    const active = await store.promote(proposed.id, 'measured')
    expect(active.state).toBe('active')
    expect(active.promoteReason).toBe('measured')
    const skill = await readSkill(skillPath)
    expect(skill.frontmatter.name).toBe(proposed.name)
    expect(skill.frontmatter.description).toBe(request.description)
    expect(skill.frontmatter.whenToUse).toBe('Use before a release.')
    expect(skill.body.trim()).toBe(request.body.trim())

    // Use is recorded, so the age sweep measures use rather than proposal time.
    const activeRecord = store.get(proposed.id)
    expect(activeRecord?.lastUsedAt).toBe(proposed.createdAt)

    // First sweep flags staleness and keeps the artifact in the catalog.
    const now = Date.now()
    const stale = await store.sweep(now + 31 * DAY)
    expect(stale.markedStale).toEqual([proposed.id])
    expect(store.get(proposed.id)?.state).toBe('stale')
    expect(existsSync(skillPath)).toBe(true)
    expect(mediumTable(stack, 'sweeps')?.has(stale.sweepId)).toBe(true)

    // Second sweep archives: the file leaves the catalog, body and evidence stay.
    const archived = await store.sweep(now + 32 * DAY)
    expect(archived.archived).toEqual([proposed.id])
    expect(store.get(proposed.id)?.state).toBe('archived')
    expect(existsSync(skillPath)).toBe(false)
    expect(existsSync(draftPath)).toBe(true)
    expect(existsSync(join(stack.bodiesRoot, proposed.id, 'evidence.json'))).toBe(true)

    // A recall re-enters as proposed with a real diff and no measurement.
    const recall = await store.recallRequest(proposed.patternId ?? '', {
      projectRoot: join(stack.workspace, 'moved'),
      commandShapes: ['git status --short'],
      toolVersions: { node: '24.0.0' },
    })
    expect(recall).toBeDefined()
    if (recall === undefined) throw new Error('expected a recall')
    expect(recall.recallCount).toBe(1)
    expect(recall.recalledCandidateId).toBe(proposed.id)
    expect(recall.diff.changed).toEqual(['projectRoot', 'commandShapes', 'toolVersions'])
    expect(recall.diff.projectRoot.current).toBe(join(stack.workspace, 'moved'))
    expect(recall.diff.commandShapes.current).toEqual(['git status --short'])
    expect(recall.diff.toolVersions).toEqual([{ name: 'node', recorded: '22.0.0', current: '24.0.0' }])
    expect(recall.brief).toContain('the project root moved to')
    expect(store.get(proposed.id)?.state).toBe('recalled')
    const recalled = store.get(recall.candidateId)
    expect(recalled?.state).toBe('proposed')
    expect(recalled?.measurement).toBeUndefined()
    expect(recalled?.recallCount).toBe(1)
    expect(recalled?.recalledFrom).toBe(proposed.id)
    expect(existsSync(join(stack.bodiesRoot, recalled?.bodyPath ?? 'missing'))).toBe(true)
    expect(existsSync(join(stack.skillsDir, proposed.name, 'SKILL.md'))).toBe(false)

    // A recalled candidate cannot skip revalidation.
    expect(await rejectionOf(store.promote(recall.candidateId, 'measured'))).toBe('CANDIDATE_UNMEASURED')
    expect(await rejectionOf(store.promote(recall.candidateId, 'human-approved'))).toBe('CANDIDATE_UNMEASURED')
  })

  it('returns a stale candidate to active when a consumer records a use', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    await store.promote(proposed.id, 'human-approved')
    await store.sweep(Date.now() + 31 * DAY)
    expect(store.get(proposed.id)?.state).toBe('stale')

    const beforeTouch = Date.now()
    await store.touch(proposed.id)
    const touched = store.get(proposed.id)
    expect(touched?.state).toBe('active')
    expect(touched?.lastUsedAt).toBeGreaterThanOrEqual(beforeTouch)
    expect(touched?.staleAt).toBeDefined()
    expect(await rejectionOf(store.touch('missing'))).toBe('CANDIDATE_NOT_FOUND')
  })

  it('leaves the record unchanged when the active skills directory rejects the write', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const { writeFile } = await import('node:fs/promises')
    const blocker = join(paths.root, 'blocker')
    await writeFile(blocker, 'not a directory\n')
    stack = await bootStackAt({ ...paths, skillsDir: join(blocker, 'skills') }, { storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    expect(await rejectionOf(store.promote(proposed.id, 'human-approved'))).toBe('CANDIDATE_ACTIVATION_FAILED')
    expect(store.get(proposed.id)?.state).toBe('measured')
    expect(store.get(proposed.id)?.activatedAt).toBeUndefined()
    expect(existsSync(join(paths.skillsDir, proposed.name, 'SKILL.md'))).toBe(false)
  })

  it('deletes only an eligible archived candidate, and only when the sweep is asked', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths, { storage: 'memory', activeProjectRoots: [paths.workspace] })
    try {
      const proposed = await first.ctx.candidateStore.propose(proposeRequest(first))
      await first.ctx.candidateStore.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
      await first.ctx.candidateStore.promote(proposed.id, 'human-approved')
      const now = Date.now()
      await first.ctx.candidateStore.sweep(now + 31 * DAY)
      await first.ctx.candidateStore.sweep(now + 32 * DAY)
      expect(first.ctx.candidateStore.get(proposed.id)?.state).toBe('archived')
    } finally {
      await first.dispose()
    }

    // The project is no longer active: the archived candidate becomes delete-eligible.
    stack = await bootStackAt(paths, { storage: 'memory', media: first.media, activeProjectRoots: [] })
    const store = stack.ctx.candidateStore
    const archivedRecord = store.list({ state: 'archived' })[0]
    expect(archivedRecord).toBeDefined()
    if (archivedRecord === undefined) throw new Error('expected an archived candidate')
    const bodyPath = join(paths.bodiesRoot, archivedRecord.bodyPath)
    const evidencePath = join(paths.bodiesRoot, archivedRecord.id, 'evidence.json')
    const deletionClock = Date.now() + 366 * DAY

    const deferred = await store.sweep(deletionClock)
    expect(deferred.deleted).toEqual([])
    expect(deferred.deleteEligible).toEqual([archivedRecord.id])
    expect(store.get(archivedRecord.id)?.state).toBe('archived')
    expect(existsSync(bodyPath)).toBe(true)

    const deleted = await store.sweep(deletionClock, { deleteArchived: true })
    expect(deleted.deleted).toEqual([archivedRecord.id])
    expect(store.get(archivedRecord.id)).toBeUndefined()
    expect(existsSync(bodyPath)).toBe(false)
    expect(existsSync(evidencePath)).toBe(false)
  })

  it('increments recallCount across two archive and recall rounds', async () => {
    stack = await bootStack({ storage: 'memory', toolVersions: { node: '22.0.0' } })
    const store = stack.ctx.candidateStore
    const request = proposeRequest(stack)
    const first = await store.propose(request)
    await store.attachMeasurement(first.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    await store.promote(first.id, 'human-approved')
    const firstClock = Date.now()
    await store.sweep(firstClock + 31 * DAY)
    await store.sweep(firstClock + 32 * DAY)
    const firstRecall = await store.recallRequest(request.patternId ?? '')
    expect(firstRecall?.recallCount).toBe(1)

    const second = store.get(firstRecall?.candidateId ?? '')
    expect(second?.recallCount).toBe(1)
    if (second === undefined) throw new Error('expected the recalled candidate')
    await store.attachMeasurement(second.id, { kind: 'human-approval', approvedBy: 'reviewer-2' })
    await store.promote(second.id, 'human-approved')
    const secondClock = Date.now()
    await store.sweep(secondClock + 31 * DAY)
    await store.sweep(secondClock + 32 * DAY)
    const secondRecall = await store.recallRequest(request.patternId ?? '')
    expect(secondRecall?.recallCount).toBe(2)
    const third = store.get(secondRecall?.candidateId ?? '')
    expect(third?.recallCount).toBe(2)
    expect(third?.state).toBe('proposed')
    expect(third?.recalledFrom).toBe(second.id)
    expect(store.list({ patternId: request.patternId }).map(record => record.state).sort()).toEqual(['proposed', 'recalled', 'recalled'])
  })

  it('writes a proposal to the durable backend and reads it back after a reopen', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths)
    let proposedId = ''
    try {
      const proposed = await first.ctx.candidateStore.propose(proposeRequest(paths))
      proposedId = proposed.id
      expect(existsSync(join(paths.storageRoot, 'candidate_store', 'candidates', `${proposed.id}.json`))).toBe(true)
    } finally {
      await first.dispose()
    }

    stack = await bootStackAt(paths)
    const reopened = stack.ctx.candidateStore.get(proposedId)
    expect(reopened?.state).toBe('proposed')
    expect(reopened?.recallCount).toBe(0)
    expect(reopened?.evidence.occurrences).toBe(3)
    expect(await stack.ctx.candidateStore.readBody(proposedId)).toContain('Deploy check')
  })
})
