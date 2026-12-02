/**
 * The store's refusals and its optional inputs: what a caller observes when an
 * argument is malformed, when a transition is not allowed, and when a proposal
 * omits the pattern or the when-to-use line.
 */

import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProposeRequest } from '../src/types.ts'
import { DAY, bootStack, bootStackAt, createPaths, proposeRequest, rejectionOf } from './support.ts'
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

/** Promote with a human approval, archive with two sweeps, and return the archived id. */
async function archiveOne(current: Stack, overrides: Partial<ProposeRequest> = {}): Promise<string> {
  const store = current.ctx.candidateStore
  const proposed = await store.propose(proposeRequest(current, overrides))
  await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
  await store.promote(proposed.id, 'human-approved')
  const now = Date.now()
  await store.sweep(now + 31 * DAY)
  await store.sweep(now + 32 * DAY)
  return proposed.id
}

describe('malformed requests', () => {
  it('refuses evidence that names no Session', async () => {
    stack = await bootStack({ storage: 'memory' })
    const request = proposeRequest(stack, { evidence: { occurrences: 2, sessions: [], commandShapes: [] } })
    expect(await rejectionOf(stack.ctx.candidateStore.propose(request))).toBe('CANDIDATE_INVALID_ARGUMENT')
  })

  it('refuses a list limit that is not a positive integer', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    expect(() => store.list({ limit: 0 })).toThrow(/positive safe integer/u)
    expect(() => store.list({ limit: 1.5 })).toThrow(/positive safe integer/u)

    await store.propose(proposeRequest(stack))
    expect(store.list({ limit: 1 })).toHaveLength(1)
  })

  it('filters a list by project root', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))

    expect(store.list({ projectRoot: stack.workspace }).map(record => record.id)).toEqual([proposed.id])
    expect(store.list({ projectRoot: join(stack.workspace, 'elsewhere') })).toEqual([])
  })

  it('refuses a sweep clock that is not a finite non-negative number', async () => {
    stack = await bootStack({ storage: 'memory' })
    await expect(stack.ctx.candidateStore.sweep(Number.NaN)).rejects.toThrow(/finite non-negative/u)
    await expect(stack.ctx.candidateStore.sweep(-1)).rejects.toThrow(/finite non-negative/u)
  })

  it('refuses a relative current project root', async () => {
    stack = await bootStack({ storage: 'memory' })
    const archived = await archiveOne(stack)
    const patternId = stack.ctx.candidateStore.get(archived)?.patternId ?? ''
    await expect(stack.ctx.candidateStore.recallRequest(patternId, {
      projectRoot: 'relative/root',
      commandShapes: [],
      toolVersions: {},
    })).rejects.toMatchObject({ code: 'CANDIDATE_INVALID_ARGUMENT' })
  })
})

describe('transitions the state forbids', () => {
  it('refuses use recording for a candidate that is not in the catalog', async () => {
    stack = await bootStack({ storage: 'memory' })
    const proposed = await stack.ctx.candidateStore.propose(proposeRequest(stack))
    expect(await rejectionOf(stack.ctx.candidateStore.touch(proposed.id))).toBe('CANDIDATE_STATE')
  })

  it('refuses a promotion of an archived candidate and points at the recall', async () => {
    stack = await bootStack({ storage: 'memory' })
    const archived = await archiveOne(stack)
    expect(await rejectionOf(stack.ctx.candidateStore.promote(archived, 'measured'))).toBe('CANDIDATE_STATE')
  })
})

describe('a candidate without the optional proposal fields', () => {
  it('stores no pattern and no when-to-use line, and promotes without one', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack, { patternId: undefined, whenToUse: undefined }))
    expect(proposed.patternId).toBeUndefined()
    expect(proposed.whenToUse).toBeUndefined()

    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    const active = await store.promote(proposed.id, 'human-approved')
    expect(active.state).toBe('active')

    // The promoted skill file carries the name and description only.
    const text = await readFile(join(stack.skillsDir, proposed.name, 'SKILL.md'), 'utf8')
    expect(text).toContain(`name: ${proposed.name}`)
    expect(text).not.toContain('whenToUse')
  })

  it('recalls a candidate that recorded a pattern but no when-to-use line', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const archivedId = await archiveOne(stack, { whenToUse: undefined, name: 'no-when-to-use' })
    const patternId = store.get(archivedId)?.patternId ?? ''

    const recall = await store.recallRequest(patternId)
    if (recall === undefined) throw new Error('expected a recall')
    const recalled = store.get(recall.candidateId)
    expect(recalled?.whenToUse).toBeUndefined()
    expect(recalled?.patternId).toBe(patternId)
  })
})

describe('a current environment that no longer resolves', () => {
  it('keeps the recorded project root when the caller reports none', async () => {
    stack = await bootStack({ storage: 'memory' })
    const archivedId = await archiveOne(stack)
    const store = stack.ctx.candidateStore
    const patternId = store.get(archivedId)?.patternId ?? ''

    const recall = await store.recallRequest(patternId, { projectRoot: null, commandShapes: [], toolVersions: {} })
    if (recall === undefined) throw new Error('expected a recall')
    expect(recall.environment.projectRoot).toBeNull()
    expect(recall.diff.changed).toContain('projectRoot')
    expect(store.get(recall.candidateId)?.projectRoot).toBe(stack.workspace)
  })

  it('reports the tool versions the deployment gained and lost', async () => {
    stack = await bootStack({ storage: 'memory', toolVersions: { node: '22.0.0' } })
    const archivedId = await archiveOne(stack)
    const store = stack.ctx.candidateStore
    const patternId = store.get(archivedId)?.patternId ?? ''

    const recall = await store.recallRequest(patternId, {
      projectRoot: stack.workspace,
      commandShapes: ['git status', 'npm test'],
      toolVersions: { pnpm: '9.0.0' },
    })
    if (recall === undefined) throw new Error('expected a recall')
    expect(recall.diff.toolVersions).toEqual([
      { name: 'node', recorded: '22.0.0', current: null },
      { name: 'pnpm', recorded: null, current: '9.0.0' },
    ])
    expect(recall.diff.changed).toEqual(['toolVersions'])
    expect(recall.brief).toContain('node 22.0.0 -> none')
  })
})

describe('the active skills directory', () => {
  it('refuses a promotion when an entry that is not a file occupies the skill path', async () => {
    const paths = await createPaths()
    extraPaths = paths
    stack = await bootStackAt(paths, { storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    await mkdir(join(paths.skillsDir, proposed.name, 'SKILL.md'), { recursive: true })

    expect(await rejectionOf(store.promote(proposed.id, 'human-approved'))).toBe('CANDIDATE_NAME_IN_USE')
    expect(store.get(proposed.id)?.state).toBe('measured')
  })
})
