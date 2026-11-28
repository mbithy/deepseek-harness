/** The `harness_trial` tool through the real composition, the executor, and a real Agent. */

import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { bootComposition, disposeComposition } from './composition.ts'
import type { BootedComposition } from './composition.ts'

let composition: BootedComposition | undefined

afterEach(async () => {
  if (composition !== undefined) await disposeComposition(composition)
  composition = undefined
})

/** Invoke one `harness_trial` call through the real tool executor and return its result. */
async function invoke(
  booted: BootedComposition,
  args: Record<string, unknown>,
): Promise<ToolExecutionResult> {
  const agent = await booted.ctx.agentLoop.create(
    SessionId(`tool-agent-${String(Date.now())}`),
    { provider: 'test', model: 'test' },
    { cwd: join(booted.trialRoot, 'agent-cwd') },
  )
  const batch = await booted.ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('call-1'), name: 'harness_trial', arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
    agent,
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('the executor omitted the tool result')
  return outcome.result
}

describe('harness_trial tool', () => {
  it('runs a trial and returns the verified score with its token cost', async () => {
    composition = await bootComposition()
    const result = await invoke(composition, { suitePath: composition.suitePath, overlayOps: [] })
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({
      score: 1,
      totalUsage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
    })
    const tasks = (result.value as { tasks?: readonly { taskId: string; passed: boolean; rollouts: number }[] }).tasks ?? []
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.passed).toBe(true)
    expect(tasks[0]?.rollouts).toBe(1)
    expect(result.content[0]).toMatchObject({ type: 'text' })
  })

  it('returns a refusal result for a frozen-row op instead of throwing', async () => {
    composition = await bootComposition()
    const result = await invoke(composition, {
      suitePath: composition.suitePath,
      overlayOps: [{ kind: 'disable', rowId: 'approval' }],
    })
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ error: { code: 'HARNESS_CANDIDATE_FROZEN' } })
  })

  it('returns a refusal result for an invalid overlay operation', async () => {
    composition = await bootComposition()
    const result = await invoke(composition, {
      suitePath: composition.suitePath,
      overlayOps: [{ kind: 'remove', rowId: 'anything' }],
    })
    expect(result.value).toMatchObject({ error: { code: 'HARNESS_CANDIDATE_INVALID' } })
  })

  it('applies a config operation that completes a row against the resolved base', async () => {
    composition = await bootComposition()
    const result = await invoke(composition, {
      suitePath: composition.suitePath,
      overlayOps: [{ kind: 'config', rowId: 'harness-suite', config: {} }],
    })
    expect(result.value).toMatchObject({ score: 1 })
  })
})
