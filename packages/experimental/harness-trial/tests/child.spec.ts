/** Child execution and world verification against a stub child and real verifiers. */

import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { Context } from '@deepseek-ai/cordis'
import { runChild, verifyTask } from '../src/child.ts'
import { parseUsage } from '../src/ndjson.ts'
import { disposeHarnessTrialFixtures, createHarnessTrialTestContext, createTempRoot, FAKE_DSH, FIXTURES } from './support.ts'

const POLICY: SandboxExecutionPolicy = { mode: 'danger-full-access', workspaceRoot: FIXTURES }

afterEach(disposeHarnessTrialFixtures)

/** Create a composed context for one child run. */
async function context(): Promise<Context> {
  return (await createHarnessTrialTestContext()).ctx
}

/** A private working directory, so no child writes into the fixture tree. */
async function workspace(): Promise<string> {
  return createTempRoot()
}

describe('runChild', () => {
  it('collects NDJSON and reports the exit code', async () => {
    const ctx = await context()
    const run = await runChild(ctx, {
      argv: [process.execPath, FAKE_DSH, 'ok'],
      cwd: await workspace(),
      timeoutMs: 10_000,
      graceMs: 2_000,
      maxBytes: 200_000,
    })
    expect(run.exitCode).toBe(0)
    expect(run.stdout).toContain('"type":"status"')
    expect(parseUsage(run.stdout)).toEqual({ inputTokens: 11, outputTokens: 7, totalTokens: 18 })
  })

  it('reports a timeout and terminates the child instead of pretending success', async () => {
    const ctx = await context()
    const run = await runChild(ctx, {
      argv: [process.execPath, FAKE_DSH, 'hang'],
      cwd: await workspace(),
      timeoutMs: 300,
      graceMs: 500,
      maxBytes: 200_000,
    })
    expect(run.timedOut).toBe(true)
    expect(run.exitCode).not.toBe(0)
    expect(run.stderr).toContain('HARNESS_CHILD_TIMEOUT')
  })

  it('reports a child that cannot start without throwing', async () => {
    const ctx = await context()
    const run = await runChild(ctx, {
      argv: [join(FIXTURES, 'no-such-binary')],
      cwd: await workspace(),
      timeoutMs: 5_000,
      graceMs: 500,
      maxBytes: 200_000,
    })
    expect(run.exitCode).toBeNull()
    expect(run.stderr).toContain('HARNESS_CHILD_SPAWN_FAILED')
  })

  it('reports a non-zero exit', async () => {
    const ctx = await context()
    const run = await runChild(ctx, {
      argv: [process.execPath, FAKE_DSH, 'fail'],
      cwd: await workspace(),
      timeoutMs: 10_000,
      graceMs: 2_000,
      maxBytes: 200_000,
    })
    expect(run.exitCode).toBe(2)
  })
})

describe('verifyTask', () => {
  it('fails a verifier that prints PASS and exits 1', async () => {
    // The verdict is the exit code, never the text.
    const ctx = await context()
    const outcome = await verifyTask(ctx, {
      task: {
        verify: { argv: [process.execPath, join(FIXTURES, 'tasks/lying-verifier/verify.mjs')] },
        timeoutMs: 10_000,
      },
      workspaceDir: await workspace(),
      policy: POLICY,
      maxBytes: 200_000,
      maxEvidenceChars: 2_000,
      graceMs: 2_000,
    })
    expect(outcome.passed).toBe(false)
    expect(outcome.exitCode).toBe(1)
    expect(outcome.evidence).toContain('PASS')
  })

  it('passes a verifier that exits 0', async () => {
    const ctx = await context()
    const outcome = await verifyTask(ctx, {
      task: {
        verify: { argv: [process.execPath, join(FIXTURES, 'tasks/pass/verify.mjs')] },
        timeoutMs: 10_000,
      },
      workspaceDir: await workspace(),
      policy: POLICY,
      maxBytes: 200_000,
      maxEvidenceChars: 2_000,
      graceMs: 2_000,
    })
    expect(outcome.passed).toBe(true)
    expect(outcome.exitCode).toBe(0)
  })

  it('fails with HARNESS_VERIFIER_MISSING when the verifier cannot be spawned', async () => {
    const ctx = await context()
    const outcome = await verifyTask(ctx, {
      task: { verify: { argv: [join(FIXTURES, 'no-such-verifier')] }, timeoutMs: 5_000 },
      workspaceDir: await workspace(),
      policy: POLICY,
      maxBytes: 200_000,
      maxEvidenceChars: 2_000,
      graceMs: 500,
    })
    expect(outcome.passed).toBe(false)
    expect(outcome.exitCode).toBeNull()
    expect(outcome.evidence).toContain('HARNESS_VERIFIER_MISSING')
  })

  it('fails closed when a confined mode has no sandbox provider', async () => {
    const ctx = await context()
    const outcome = await verifyTask(ctx, {
      task: {
        verify: { argv: [process.execPath, join(FIXTURES, 'tasks/pass/verify.mjs')] },
        timeoutMs: 10_000,
      },
      workspaceDir: await workspace(),
      policy: { mode: 'workspace-write', workspaceRoot: FIXTURES },
      maxBytes: 200_000,
      maxEvidenceChars: 2_000,
      graceMs: 2_000,
    })
    expect(outcome.passed).toBe(false)
    expect(outcome.evidence).toContain('SANDBOX_UNAVAILABLE')
  })
})
