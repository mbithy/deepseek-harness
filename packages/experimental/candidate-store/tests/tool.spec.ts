/**
 * The model-facing `candidate_store` tool through the real executor: bounded
 * list and show output, a refusal code for an unmeasured promotion rather than a
 * thrown failure, and the recall value with its diff and count.
 */

import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { DAY, bootStack, proposeRequest } from './support.ts'
import type { Stack } from './support.ts'

let stack: Stack | undefined

/** Stable per-call identity for the executor's result table. */
let callCounter = 0

afterEach(async () => {
  vi.restoreAllMocks()
  await stack?.dispose()
  stack = undefined
})

/** One tool result as the model receives it. */
interface ToolOutcome {
  /** Whether the executor marked the call failed. */
  readonly isError: boolean
  /** Parsed JSON value, or undefined for a non-JSON failure. */
  readonly value?: Record<string, unknown>
  /** Raw text of the result. */
  readonly text: string
}

/** Execute one `candidate_store` call through the mounted tool runtime. */
async function call(ctx: Context, args: Record<string, unknown>): Promise<ToolOutcome> {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId(`candidate-store-${String(++callCounter)}`), name: 'candidate_store', arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('candidate_store produced no outcome')
  const text = outcome.result.content.map((block: ContentBlock) => (block.type === 'text' ? block.text : '')).join('')
  let value: Record<string, unknown> | undefined
  try {
    value = JSON.parse(text) as Record<string, unknown>
  } catch {
    value = undefined
  }
  return { isError: outcome.result.isError, text, ...value === undefined ? {} : { value } }
}

/** The propose arguments one tool call sends. */
function proposeArgs(current: Stack, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const request = proposeRequest(current)
  return {
    operation: 'propose',
    patternId: request.patternId,
    klass: request.klass,
    name: request.name,
    description: request.description,
    whenToUse: request.whenToUse,
    body: request.body,
    projectRoot: request.projectRoot,
    occurrences: request.evidence.occurrences,
    sessions: request.evidence.sessions,
    commandShapes: request.evidence.commandShapes,
    note: request.evidence.note,
    ...overrides,
  }
}

/** Extract one nested object from a tool value. */
function objectOf(value: Record<string, unknown> | undefined, key: string): Record<string, unknown> {
  const nested = value?.[key]
  if (typeof nested !== 'object' || nested === null) throw new Error(`expected object field ${key}`)
  return nested as Record<string, unknown>
}

describe('candidate_store tool', () => {
  it('proposes, lists, shows, refuses an unmeasured promotion, and promotes an approval', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    expect(ctx.tools.get('candidate_store')?.description).toContain('Promotion requires a measurement')

    const proposed = await call(ctx, proposeArgs(stack))
    expect(proposed.isError).toBe(false)
    const candidate = objectOf(proposed.value, 'candidate')
    expect(candidate.state).toBe('proposed')
    expect(candidate.recallCount).toBe(0)
    const candidateId = candidate.id as string

    const listed = await call(ctx, { operation: 'list', limit: 5 })
    expect(listed.value?.total).toBe(1)
    expect(listed.value?.returned).toBe(1)
    expect(listed.value?.truncated).toBe(false)
    const rows = listed.value?.candidates as Record<string, unknown>[]
    expect(rows[0]?.recallCount).toBe(0)
    expect(rows[0]?.state).toBe('proposed')

    const shown = await call(ctx, { operation: 'show', candidateId })
    expect(shown.value?.body).toContain('Deploy check')
    expect(shown.value?.bodyTruncated).toBe(false)

    const refused = await call(ctx, { operation: 'promote', candidateId, reason: 'measured' })
    expect(refused.isError).toBe(false)
    expect(refused.value?.ok).toBe(false)
    expect(objectOf(refused.value, 'refusal').code).toBe('CANDIDATE_UNMEASURED')

    const promoted = await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    expect(promoted.isError).toBe(false)
    expect(promoted.value?.ok).toBe(true)
    expect(objectOf(promoted.value, 'candidate').state).toBe('active')

    const foreignFile = await call(ctx, { operation: 'show', candidateId: 'missing-candidate' })
    expect(objectOf(foreignFile.value, 'refusal').code).toBe('CANDIDATE_NOT_FOUND')
  })

  it('archives, recalls with the diff and count, and promotes the recalled candidate with a trial', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true, toolVersions: { node: '22.0.0' } })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string
    const archived = await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    expect(archived.value?.ok).toBe(true)

    const now = Date.now()
    await ctx.candidateStore.sweep(now + 31 * DAY)
    const swept = await call(ctx, { operation: 'sweep' })
    expect(swept.isError).toBe(false)
    expect(typeof objectOf(swept.value, 'sweep').sweptAt).toBe('string')
    expect(Array.isArray(objectOf(swept.value, 'sweep').archived)).toBe(true)
    await ctx.candidateStore.sweep(now + 32 * DAY)
    expect(ctx.candidateStore.get(candidateId)?.state).toBe('archived')

    const recalled = await call(ctx, { operation: 'recall', patternId: 'pattern-repeatable-deploy-check' })
    expect(recalled.isError).toBe(false)
    const recall = objectOf(recalled.value, 'recall')
    expect(recall.recallCount).toBe(1)
    expect(typeof recall.brief).toBe('string')
    expect(Array.isArray(objectOf(recall, 'diff').changed)).toBe(true)
    const recalledCandidate = objectOf(recalled.value, 'candidate')
    expect(recalledCandidate.state).toBe('proposed')
    expect(recalledCandidate.recallCount).toBe(1)

    const listed = await call(ctx, { operation: 'list', state: 'proposed' })
    const rows = listed.value?.candidates as Record<string, unknown>[]
    expect(rows[0]?.recallCount).toBe(1)

    const repeatRecall = await call(ctx, { operation: 'recall', patternId: 'pattern-repeatable-deploy-check' })
    expect(objectOf(repeatRecall.value, 'refusal').code).toBe('CANDIDATE_NOT_ARCHIVED')

    // A recalled candidate is promoted only with a new measurement; promote takes it inline.
    const promoted = await call(ctx, {
      operation: 'promote',
      candidateId: recalledCandidate.id,
      reason: 'measured',
      trialId: 'trial-recall',
      suiteId: 'suite',
      revisionId: 'revision',
      baselineScore: 0.5,
      candidateScore: 0.6,
    })
    expect(promoted.value?.ok).toBe(true)
    expect(objectOf(promoted.value, 'candidate').state).toBe('active')
  })

  it('reports incomplete trial fields as a refusal and rejects an out-of-range limit', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string
    const incomplete = await call(ctx, { operation: 'promote', candidateId, reason: 'measured', trialId: 'trial-only' })
    expect(incomplete.value?.ok).toBe(false)
    expect(objectOf(incomplete.value, 'refusal').code).toBe('CANDIDATE_INVALID_ARGUMENT')

    const tooMany = await call(ctx, { operation: 'list', limit: 26 })
    expect(tooMany.isError).toBe(true)
    expect(tooMany.text).toContain('limit must be at most 25')

    const unknown = await call(ctx, { operation: 'unknown' })
    expect(unknown.isError).toBe(true)
  })

  it('bounds a long description and reports the fields a proposal omitted', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true, toolVersions: { node: '22.0.0', pnpm: '9.0.0' } })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack, {
      patternId: undefined,
      whenToUse: undefined,
      description: 'x'.repeat(400),
    }))
    expect(proposed.isError).toBe(false)
    const candidateId = objectOf(proposed.value, 'candidate').id as string

    const shown = await call(ctx, { operation: 'show', candidateId })
    const candidate = objectOf(shown.value, 'candidate')
    const description = candidate.description
    expect(typeof description).toBe('string')
    expect((description as string).length).toBe(300)
    expect((description as string).endsWith('…')).toBe(true)
    expect(candidate.whenToUse).toBeNull()
    expect(candidate.patternId).toBeNull()
    expect(candidate.recalledFrom).toBeNull()
    expect(candidate.promoteReason).toBeNull()
    const environment = objectOf(candidate, 'environment')
    expect((environment.toolVersions as { tool: string }[]).map(entry => entry.tool)).toEqual(['node', 'pnpm'])

    const listed = await call(ctx, { operation: 'list' })
    const row = (listed.value?.candidates as Record<string, unknown>[])[0]
    expect(row?.patternId).toBeNull()
  })

  it('reports a human approval note and leaves an active candidate unchanged', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string

    const promoted = await call(ctx, {
      operation: 'promote',
      candidateId,
      reason: 'human-approved',
      approvedBy: 'reviewer',
      approvalNote: 'Matches the deploy checklist.',
    })
    expect(promoted.value?.ok).toBe(true)
    const shown = await call(ctx, { operation: 'show', candidateId })
    const measurement = objectOf(objectOf(shown.value, 'candidate'), 'measurement')
    expect(measurement.kind).toBe('human-approval')
    expect(measurement.note).toBe('Matches the deploy checklist.')

    // A second promotion of an active candidate returns it unchanged.
    const again = await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer-2' })
    expect(again.value?.ok).toBe(true)
    expect(objectOf(again.value, 'candidate').state).toBe('active')
    expect(ctx.candidateStore.get(candidateId)?.measurement?.kind).toBe('human-approval')
  })

  it('reports a regressed trial as a coded refusal', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string

    const regressed = await call(ctx, {
      operation: 'promote',
      candidateId,
      reason: 'measured',
      trialId: 'trial-regressed',
      suiteId: 'suite',
      revisionId: 'revision',
      baselineScore: 0.8,
      candidateScore: 0.2,
    })
    expect(regressed.isError).toBe(false)
    expect(regressed.value?.ok).toBe(false)
    expect(objectOf(regressed.value, 'refusal').code).toBe('CANDIDATE_MEASUREMENT_REGRESSED')
  })

  it('refuses an operation that is missing its required inputs', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const shown = await call(ctx, { operation: 'show' })
    expect(objectOf(shown.value, 'refusal').message).toBe('show requires candidateId')

    const promoted = await call(ctx, { operation: 'promote' })
    expect(objectOf(promoted.value, 'refusal').message).toBe('promote requires candidateId')

    const noReason = await call(ctx, { operation: 'promote', candidateId: 'candidate-1' })
    expect(objectOf(noReason.value, 'refusal').message).toBe('promote requires reason')

    const unknownPromotion = await call(ctx, { operation: 'promote', candidateId: 'missing', reason: 'measured' })
    expect(objectOf(unknownPromotion.value, 'refusal').code).toBe('CANDIDATE_NOT_FOUND')

    const recalled = await call(ctx, { operation: 'recall' })
    expect(objectOf(recalled.value, 'refusal').message).toBe('recall requires patternId')

    const incomplete = await call(ctx, { operation: 'propose', klass: 'skill', name: 'incomplete-skill' })
    expect(objectOf(incomplete.value, 'refusal').message).toContain('propose requires klass, name, description')
  })

  it('filters a list by pattern and reports an unreadable body', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string

    const listed = await call(ctx, { operation: 'list', patternId: 'pattern-repeatable-deploy-check' })
    expect(listed.value?.total).toBe(1)
    const other = await call(ctx, { operation: 'list', patternId: 'pattern-absent' })
    expect(other.value?.total).toBe(0)

    const record = ctx.candidateStore.get(candidateId)
    if (record === undefined) throw new Error('expected the proposed candidate')
    await rm(join(stack.bodiesRoot, record.bodyPath))

    const shown = await call(ctx, { operation: 'show', candidateId })
    expect(shown.value?.ok).toBe(false)
    expect(objectOf(shown.value, 'refusal').code).toBe('CANDIDATE_BODY_UNAVAILABLE')
  })

  it('reports the recall timestamps of a recalled candidate', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string
    await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    const now = Date.now()
    await ctx.candidateStore.sweep(now + 31 * DAY)
    await ctx.candidateStore.sweep(now + 32 * DAY)
    await call(ctx, { operation: 'recall', patternId: 'pattern-repeatable-deploy-check' })

    const shown = await call(ctx, { operation: 'show', candidateId })
    const candidate = objectOf(shown.value, 'candidate')
    expect(candidate.state).toBe('recalled')
    expect(typeof candidate.archivedAt).toBe('string')
    expect(typeof candidate.recalledAt).toBe('string')
  })

  it('reports a retirement failure in the sweep value', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string
    const record = ctx.candidateStore.get(candidateId)
    if (record === undefined) throw new Error('expected the proposed candidate')
    await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    await ctx.candidateStore.sweep(Date.now() + 31 * DAY)
    const skillPath = join(stack.skillsDir, record.name, 'SKILL.md')
    await rm(skillPath, { force: true })
    await mkdir(skillPath)
    // The tool sweeps at its own clock, so the archiving sweep must see the advanced one.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 32 * DAY)

    const swept = await call(ctx, { operation: 'sweep' })
    const sweep = objectOf(swept.value, 'sweep')
    const failures = sweep.failures as { candidateId: string; operation: string }[]
    expect(failures).toHaveLength(1)
    expect(failures[0]?.candidateId).toBe(candidateId)
    expect(failures[0]?.operation).toBe('archive')
  })

  it('reports a coded proposal refusal', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const invalid = await call(ctx, proposeArgs(stack, { occurrences: 0 }))
    expect(invalid.isError).toBe(false)
    expect(invalid.value?.ok).toBe(false)
    expect(objectOf(invalid.value, 'refusal').code).toBe('CANDIDATE_INVALID_ARGUMENT')
  })

  it('fails the call when a promotion write failed without a code', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string

    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    media.failNextWrites = 1
    const uncoded = await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    expect(uncoded.isError).toBe(true)
    expect(uncoded.text).toContain('injected write failure')
  })

  it('reports a coded recall refusal', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string
    await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    const now = Date.now()
    await ctx.candidateStore.sweep(now + 31 * DAY)
    await ctx.candidateStore.sweep(now + 32 * DAY)
    const record = ctx.candidateStore.get(candidateId)
    if (record === undefined) throw new Error('expected the archived candidate')
    await rm(join(stack.bodiesRoot, record.bodyPath))

    const recalled = await call(ctx, { operation: 'recall', patternId: 'pattern-repeatable-deploy-check' })
    expect(recalled.isError).toBe(false)
    expect(objectOf(recalled.value, 'refusal').code).toBe('CANDIDATE_BODY_UNAVAILABLE')
  })

  it('fails the call when the store reports a failure that is not coded', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const media = stack.media
    if (media === undefined) throw new Error('expected a memory-backed stack')
    media.failNextWrites = 1

    const proposed = await call(stack.ctx, proposeArgs(stack))
    expect(proposed.isError).toBe(true)
    expect(proposed.text).toContain('injected write failure')
  })

  it('fails the call when the store lost the candidate its recall named', async () => {
    stack = await bootStack({ storage: 'memory', withTools: true })
    const ctx = stack.ctx
    const proposed = await call(ctx, proposeArgs(stack))
    const candidateId = objectOf(proposed.value, 'candidate').id as string
    await call(ctx, { operation: 'promote', candidateId, reason: 'human-approved', approvedBy: 'reviewer' })
    const now = Date.now()
    await ctx.candidateStore.sweep(now + 31 * DAY)
    await ctx.candidateStore.sweep(now + 32 * DAY)
    vi.spyOn(ctx.candidateStore, 'get').mockReturnValue(undefined)

    const recalled = await call(ctx, { operation: 'recall', patternId: 'pattern-repeatable-deploy-check' })
    expect(recalled.isError).toBe(true)
    expect(recalled.text).toContain('names a candidate the store no longer holds')
  })
})
