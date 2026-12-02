/**
 * The measured promotion gate: no measurement refuses with CANDIDATE_UNMEASURED,
 * either source allows promotion, a regressed trial is stored and refused, and
 * the activation step respects an existing name and a foreign skill file.
 */

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { bootStack, proposeRequest, rejectionOf } from './support.ts'
import type { Stack } from './support.ts'

let stack: Stack | undefined

afterEach(async () => {
  await stack?.dispose()
  stack = undefined
})

describe('candidate-store promotion gate', () => {
  it('refuses promotion with neither a measurement nor an approval', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    expect(await rejectionOf(store.promote(proposed.id, 'measured'))).toBe('CANDIDATE_UNMEASURED')
    expect(await rejectionOf(store.promote(proposed.id, 'human-approved'))).toBe('CANDIDATE_UNMEASURED')
    expect(store.get(proposed.id)?.state).toBe('proposed')
  })

  it('promotes with a trial that is not worse than its baseline, including an equal score', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const equal = await store.propose(proposeRequest(stack, { name: 'equal-trial', description: 'Equal score.' }))
    await store.attachMeasurement(equal.id, {
      kind: 'trial', trialId: 'trial-equal', suiteId: 'suite', revisionId: 'rev', baselineScore: 0.5, candidateScore: 0.5,
    })
    const activatedEqual = await store.promote(equal.id, 'measured')
    expect(activatedEqual.state).toBe('active')
    expect(activatedEqual.promoteReason).toBe('measured')

    const better = await store.propose(proposeRequest(stack, { name: 'better-trial', description: 'Better score.' }))
    await store.attachMeasurement(better.id, {
      kind: 'trial', trialId: 'trial-better', suiteId: 'suite', revisionId: 'rev', baselineScore: 0.5, candidateScore: 0.9,
    })
    expect((await store.promote(better.id, 'measured')).state).toBe('active')
  })

  it('stores a regressed trial and refuses to promote it', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    const measured = await store.attachMeasurement(proposed.id, {
      kind: 'trial', trialId: 'trial-worse', suiteId: 'suite', revisionId: 'rev', baselineScore: 0.8, candidateScore: 0.2,
    })
    expect(measured.state).toBe('measured')
    expect(measured.measurement).toMatchObject({ baselineScore: 0.8, candidateScore: 0.2 })
    expect(await rejectionOf(store.promote(proposed.id, 'measured'))).toBe('CANDIDATE_MEASUREMENT_REGRESSED')
    expect(store.get(proposed.id)?.state).toBe('measured')
    expect(existsSync(join(stack.skillsDir, proposed.name, 'SKILL.md'))).toBe(false)
  })

  it('promotes with a human approval, and each source refuses the other', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const approved = await store.propose(proposeRequest(stack, { name: 'approved-skill', description: 'Human approved.' }))
    await store.attachMeasurement(approved.id, { kind: 'human-approval', approvedBy: 'reviewer', note: 'Read the body.' })
    expect(await rejectionOf(store.promote(approved.id, 'measured'))).toBe('CANDIDATE_UNMEASURED')
    const active = await store.promote(approved.id, 'human-approved')
    expect(active.state).toBe('active')
    expect(active.promoteReason).toBe('human-approved')
    expect(active.measurement).toMatchObject({ kind: 'human-approval', approvedBy: 'reviewer', note: 'Read the body.' })

    const tested = await store.propose(proposeRequest(stack, { name: 'tested-skill', description: 'Trial measured.' }))
    await store.attachMeasurement(tested.id, {
      kind: 'trial', trialId: 'trial', suiteId: 'suite', revisionId: 'rev', baselineScore: 0.5, candidateScore: 0.6,
    })
    expect(await rejectionOf(store.promote(tested.id, 'human-approved'))).toBe('CANDIDATE_APPROVAL_MISSING')
  })

  it('replaces an earlier measurement with the latest one', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, {
      kind: 'trial', trialId: 'trial-1', suiteId: 'suite', revisionId: 'rev', baselineScore: 0.9, candidateScore: 0.1,
    })
    expect(await rejectionOf(store.promote(proposed.id, 'measured'))).toBe('CANDIDATE_MEASUREMENT_REGRESSED')
    await store.attachMeasurement(proposed.id, {
      kind: 'trial', trialId: 'trial-2', suiteId: 'suite', revisionId: 'rev', baselineScore: 0.9, candidateScore: 0.95,
    })
    const active = await store.promote(proposed.id, 'measured')
    expect(active.measurement).toMatchObject({ trialId: 'trial-2', candidateScore: 0.95 })
  })

  it('refuses a malformed measurement and a malformed proposal', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    expect(await rejectionOf(store.attachMeasurement(proposed.id, {
      kind: 'trial', trialId: 'trial', suiteId: 'suite', revisionId: 'rev', baselineScore: 0.5, candidateScore: 1.5,
    }))).toBe('CANDIDATE_INVALID_ARGUMENT')
    expect(await rejectionOf(store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: '  ' }))).toBe('CANDIDATE_INVALID_ARGUMENT')
    expect(await rejectionOf(store.propose(proposeRequest(stack, { name: 'Not A Skill Name' })))).toBe('CANDIDATE_INVALID_ARGUMENT')
    expect(await rejectionOf(store.propose(proposeRequest(stack, { projectRoot: 'relative/project' })))).toBe('CANDIDATE_INVALID_ARGUMENT')
    expect(await rejectionOf(store.propose(proposeRequest(stack, {
      evidence: { occurrences: 0, sessions: ['s1'], commandShapes: [] },
    })))).toBe('CANDIDATE_INVALID_ARGUMENT')
  })

  it('activates only a skill artifact', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const script = await store.propose(proposeRequest(stack, { klass: 'script', name: 'deploy-script', description: 'A script body.' }))
    await store.attachMeasurement(script.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    expect(await rejectionOf(store.promote(script.id, 'human-approved'))).toBe('CANDIDATE_CLASS_UNSUPPORTED')
    expect(store.get(script.id)?.state).toBe('measured')
  })

  it('refuses a skill name another active candidate already holds', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const first = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(first.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    await store.promote(first.id, 'human-approved')

    const second = await store.propose(proposeRequest(stack, { description: 'A second body for the same name.' }))
    await store.attachMeasurement(second.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    expect(await rejectionOf(store.promote(second.id, 'human-approved'))).toBe('CANDIDATE_NAME_IN_USE')
    expect(store.get(second.id)?.state).toBe('measured')
  })

  it('refuses to overwrite a skill file this store did not write', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    const directory = join(stack.skillsDir, proposed.name)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'SKILL.md'), '---\nname: repeatable-deploy-check\ndescription: A hand-written skill.\n---\n\nHand written.\n')
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    expect(await rejectionOf(store.promote(proposed.id, 'human-approved'))).toBe('CANDIDATE_NAME_IN_USE')
    expect(await readFile(join(directory, 'SKILL.md'), 'utf8')).toContain('Hand written.')
  })

  it('returns an active candidate unchanged instead of measuring it again', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const proposed = await store.propose(proposeRequest(stack))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    const active = await store.promote(proposed.id, 'human-approved')
    expect(await store.promote(proposed.id, 'human-approved')).toBe(active)
    expect(await rejectionOf(store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' }))).toBe('CANDIDATE_STATE')
  })

  it('writes frontmatter that parses even when the description contains YAML punctuation', async () => {
    stack = await bootStack({ storage: 'memory' })
    const store = stack.ctx.candidateStore
    const description = 'Decide: re-record the fixture, not "edit" it — when the diff is only timestamps.'
    const proposed = await store.propose(proposeRequest(stack, { description }))
    await store.attachMeasurement(proposed.id, { kind: 'human-approval', approvedBy: 'reviewer' })
    await store.promote(proposed.id, 'human-approved')
    const text = await readFile(join(stack.skillsDir, proposed.name, 'SKILL.md'), 'utf8')
    const match = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/u.exec(text)
    if (match?.[1] === undefined) throw new Error(`no frontmatter in ${text}`)
    const frontmatter = parseYaml(match[1]) as Record<string, unknown>
    expect(frontmatter.name).toBe(proposed.name)
    expect(frontmatter.description).toBe(description)
    expect(frontmatter.whenToUse).toBe('Use before a release.')
  })
})
