/**
 * The model-facing `settings_tuner` tool through the real tool registry: the run
 * it reports, the coded refusals it returns as values, and the call it presents.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import * as SettingsTunerTools from '../src/tools.ts'
import { bootTuner, disposeTuner, SUITE_PATH, tunerNotices } from './support.ts'
import type { BootedTuner, ScriptedRun } from './support.ts'

let booted: BootedTuner | undefined

afterEach(async () => {
  await disposeTuner(booted)
  booted = undefined
})

/** One scripted arm of 1,000 tokens with the given outcome and context. */
function run(score: number, contextBytes: number): ScriptedRun {
  return { score, totalTokens: 1_000, contextBytes, requests: 10 }
}

/** The measured run the tool reports, projected through its JSON render. */
interface ToolRun {
  /** Whether the run produced a report. */
  ok: boolean
  /** Run outcome. */
  status?: 'tuned' | 'budget-limited'
  /** Row the run addressed. */
  rowId?: string
  /** Field the run addressed. */
  configPath?: string
  /** Measured arms in run order. */
  arms?: { value: JsonValue; admissible: boolean }[]
  /** Pareto winner. */
  winner?: { value: JsonValue }
  /** Proposed change, present only when the winner differs. */
  proposal?: { value: JsonValue; overlayYaml: string; reason: string }
  /** Token allowance the run was given. */
  maxTokens?: number
  /** Provider tokens every measured arm spent. */
  spentTokens?: number
  /** Whether a notice was delivered. */
  notice?: 'emitted' | 'not-needed' | 'failed'
  /** Coded refusal. */
  error?: { code: string; message: string }
}

/** Boot the tuner and mount its tool on the same context. */
async function boot(script: readonly ScriptedRun[]): Promise<BootedTuner> {
  const tuner = await bootTuner(script)
  await tuner.ctx.plugin(SettingsTunerTools)
  return tuner
}

/** Build one tool call's arguments against the fixture row. */
function args(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rowId: 'tool-fs',
    configPath: 'readMaxBytes',
    candidates: [24_576],
    suitePath: SUITE_PATH,
    maxTokens: 10_000,
    ...overrides,
  }
}

/**
 * Execute one `settings_tuner` call through the mounted tool runtime.
 * @param tuner - the booted composition holding the registered tool.
 * @param callArgs - argument object the model would send.
 * @param options - whether the batch names a calling agent.
 * @returns the settled tool result.
 */
async function call(
  tuner: BootedTuner,
  callArgs: Record<string, unknown>,
  options: { agent: boolean } = { agent: true },
) {
  const batch = await tuner.ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('tune-call'), name: 'settings_tuner', arguments: JSON.stringify(callArgs) }],
    signal: new AbortController().signal,
    ...options.agent ? { agent: tuner.agent } : {},
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('settings_tuner produced no outcome')
  return outcome.result
}

/**
 * Parse the tool result's JSON text.
 * @param result - the settled result.
 * @returns the value the tool returned.
 */
function valueOf(result: { content: readonly ContentBlock[] }): ToolRun {
  const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('')
  return JSON.parse(text) as ToolRun
}

describe('settings_tuner', () => {
  it('reports every measured arm, the winning overlay, its reason, and the notice', async () => {
    booted = await boot([run(1, 40_000), run(1, 12_000)])
    const result = await call(booted, args())

    expect(result.isError).toBe(false)
    const value = valueOf(result)
    expect(value.ok).toBe(true)
    expect(value.status).toBe('tuned')
    expect(value.rowId).toBe('tool-fs')
    expect(value.configPath).toBe('readMaxBytes')
    expect(value.arms?.map(entry => entry.value)).toEqual([51_200, 24_576])
    expect(value.arms?.every(entry => entry.admissible)).toBe(true)
    expect(value.winner?.value).toBe(24_576)
    expect(value.proposal?.overlayYaml).toContain('readMaxBytes: 24576')
    expect(value.proposal?.reason).toContain('Chose readMaxBytes=24576')
    expect(value.notice).toBe('emitted')
    expect(value.maxTokens).toBe(10_000)
    expect(value.spentTokens).toBe(2_000)
    expect(tunerNotices(booted.agent)).toHaveLength(1)
    // The tool omitted `profile`, so the arm boots the trial service's default.
    expect(booted.trial.requests.map(request => request.profile)).toEqual(['headless', 'headless'])
  })

  it('reports a budget-limited run without a winner or a proposal', async () => {
    booted = await boot([run(1, 40_000), run(1, 30_000)])
    const result = await call(booted, args({ candidates: [4_096, 24_576, 8_192], maxTokens: 1_500 }))

    expect(result.isError).toBe(false)
    const value = valueOf(result)
    expect(value.ok).toBe(true)
    expect(value.status).toBe('budget-limited')
    expect(value.arms).toHaveLength(2)
    expect(value.spentTokens).toBe(2_000)
    expect(value).not.toHaveProperty('winner')
    expect(value).not.toHaveProperty('proposal')
    expect(value.notice).toBe('not-needed')
  })

  it('returns a tuner refusal as a coded value, not a failed call', async () => {
    booted = await boot([])
    const result = await call(booted, args({ rowId: 'not-a-row' }))

    expect(result.isError).toBe(false)
    const value = valueOf(result)
    expect(value.ok).toBe(false)
    expect(value.error?.code).toBe('SETTINGS_TUNER_UNKNOWN_ROW')
    expect(value.error?.message).toContain('not in the resolved composition')
    expect(booted.trial.requests).toHaveLength(0)
  })

  it('refuses a call that names no calling agent', async () => {
    booted = await boot([])
    const result = await call(booted, args(), { agent: false })

    expect(result.isError).toBe(false)
    expect(valueOf(result).error?.code).toBe('SETTINGS_TUNER_NO_AGENT')
    expect(booted.trial.requests).toHaveLength(0)
  })

  it('fails the call when the run throws an error the tuner cannot report', async () => {
    // An empty script makes the trial service reject, which is not a tuner refusal.
    booted = await boot([])
    const result = await call(booted, args())

    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('the tool call should have failed')
    expect(result.error.message).toContain('no scripted arm left')
  })

  it('presents the call and the completed run generically', async () => {
    booted = await boot([])
    const definition = booted.ctx.tools.get('settings_tuner')
    if (definition === undefined) throw new Error('settings_tuner is not registered')

    const callArgs = args()
    expect(definition.presentCall?.(callArgs))
      .toEqual({ card: 'generic', title: 'Tune a settings field', kind: 'other', rawInput: [24_576] })
    expect(definition.presentResult?.(callArgs, { content: [], isError: false }))
      .toEqual({ card: 'generic', title: 'Settings tuner', kind: 'other' })
  })
})
