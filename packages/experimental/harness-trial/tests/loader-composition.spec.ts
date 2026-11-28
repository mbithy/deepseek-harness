/** The trial service and tool through a real Loader composition, and the load-time frozen guard. */

import { afterEach, describe, expect, it } from 'vitest'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { bootComposition, disposeComposition } from './composition.ts'
import type { BootedComposition } from './composition.ts'
import type { ResolvedEntry } from '../src/types.ts'

let composition: BootedComposition | undefined

afterEach(async () => {
  if (composition !== undefined) await disposeComposition(composition)
  composition = undefined
})

describe('harness-trial through a real cordis.yml Loader composition', () => {
  it('resolves the composition in process with evaluated expressions and schema defaults', async () => {
    composition = await bootComposition()
    const entries: readonly ResolvedEntry[] = await composition.ctx.harnessTrial.resolvedEntries()
    const trial = entries.find(entry => entry.id === 'harness-trial')
    expect(trial).toBeDefined()
    // The `!!js` expression in cordis.yml is evaluated, not returned as text.
    expect(trial?.config['trialsRoot']).toBe(composition.trialRoot)
    // A schema default the YAML never wrote is applied.
    expect(trial?.config['profile']).toBe('headless')
    const ids = new Set(entries.map(entry => entry.id))
    for (const id of ['agent-loop', 'system-prompt', 'tools', 'session', 'storage', 'storage-json', 'storage-domain', 'sandbox', 'sandbox-policy', 'permission', 'approval', 'harness-trial']) {
      expect(ids.has(id)).toBe(true)
    }
  })

  it('provides ctx.harnessTrial and the harness_trial tool', async () => {
    composition = await bootComposition()
    expect(composition.ctx.get('harnessTrial')).toBeDefined()
    expect(composition.ctx.get('harnessSuite')).toBeDefined()
    expect(composition.ctx.tools.get('harness_trial')).toBeDefined()
    const entry = [...composition.ctx.loader.entries()].find(candidate => candidate.options.id === 'harness-trial')
    await entry?.fiber?.dispose()
    expect(composition.ctx.get('harnessTrial')).toBeUndefined()
  })

  it('fails the trial service at load when a frozen row is missing', async () => {
    composition = await bootComposition({ omitFrozenRow: 'approval' })
    const entry = [...composition.ctx.loader.entries()].find(candidate => candidate.options.id === 'harness-trial')
    expect(entry).toBeDefined()
    let failure: unknown
    try {
      await entry?.fiber?.await()
    } catch (error) {
      failure = error
    }
    if (!(failure instanceof HarnessError)) throw new Error(`expected a HarnessError, got ${String(failure)}`)
    expect(failure.code).toBe('HARNESS_FROZEN_ROW_UNRESOLVED')
    expect(composition.ctx.get('harnessTrial')).toBeUndefined()
  })
})
