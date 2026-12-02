/**
 * Record ordering: the durable transition sequence decides recency, a legacy
 * record without one orders behind every sequenced record and falls back to its
 * last write time and id, and a restart continues above every stored value
 * whatever order the medium returns.
 */

import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { candidateStoreDomain } from '../src/spec.ts'
import type { CandidateRecord } from '../src/types.ts'
import { bootStackAt, createPaths, proposeRequest } from './support.ts'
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

describe('records that share a transition sequence', () => {
  it('orders them by their last write time, then by id, when neither carries a sequence', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths)
    const ids: string[] = []
    try {
      for (const name of ['first-legacy-skill', 'second-legacy-skill']) {
        ids.push((await first.ctx.candidateStore.propose(proposeRequest(first, { name }))).id)
      }
    } finally {
      await first.dispose()
    }

    // Restate both documents as the version 1 domain wrote them: no sequence, one write time.
    for (const id of ids) {
      const documentPath = join(paths.storageRoot, 'candidate_store', 'candidates', `${id}.json`)
      const document = JSON.parse(await readFile(documentPath, 'utf8')) as { version: number; record: Record<string, unknown> }
      const record: Record<string, unknown> = { ...document.record, updatedAt: 1_000 }
      delete record['sequence']
      await writeFile(documentPath, `${JSON.stringify({ ...document, record }, null, 2)}\n`)
    }

    stack = await bootStackAt(paths)
    expect(stack.ctx.candidateStore.list().map(record => record.id))
      .toEqual([...ids].sort((left, right) => right.localeCompare(left)))
  })
})

describe('a restart after records load out of order', () => {
  it('continues the transition sequence above the highest stored value', async () => {
    const paths = await createPaths()
    extraPaths = paths
    const first = await bootStackAt(paths, { storage: 'memory' })
    const sequences: number[] = []
    try {
      for (const name of ['first-ordered-skill', 'second-ordered-skill', 'third-ordered-skill']) {
        const proposed = await first.ctx.candidateStore.propose(proposeRequest(first, { name }))
        if (proposed.sequence !== undefined) sequences.push(proposed.sequence)
      }
      // Hand the medium back newest-first, the order a restart may see.
      const candidates = first.media?.media.get(candidateStoreDomain.name)?.tables.get('candidates')
      if (candidates === undefined) throw new Error('expected stored candidate records')
      const newestFirst = [...candidates.entries()]
        .sort(([, left], [, right]) => ((right as CandidateRecord).sequence ?? 0) - ((left as CandidateRecord).sequence ?? 0))
      candidates.clear()
      for (const [key, value] of newestFirst) candidates.set(key, value)
    } finally {
      await first.dispose()
    }

    const highest = Math.max(...sequences)
    stack = await bootStackAt(paths, { storage: 'memory', media: first.media })
    const proposed = await stack.ctx.candidateStore.propose(proposeRequest(stack, { name: 'fourth-ordered-skill' }))
    expect(proposed.sequence).toBe(highest + 1)
  })
})
