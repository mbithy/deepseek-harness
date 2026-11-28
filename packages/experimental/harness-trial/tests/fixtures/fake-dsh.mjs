/** Test fixtures: a stub `dsh` child that applies the overlays it is handed. */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'

const args = process.argv.slice(2)
const mode = args[0] ?? 'ok'
writeFileSync(join(process.cwd(), 'argv.json'), JSON.stringify({ argv: process.argv.slice(1) }))

/** Fold the patch files in application order, exactly as a later `--patch` wins. */
function resolvedRows() {
  const rows = new Map()
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== '--patch') continue
    const file = args[index + 1]
    const document = parseYaml(readFileSync(file, 'utf8')) ?? []
    for (const entry of document) {
      if (Array.isArray(entry.insert)) {
        for (const child of entry.insert) rows.set(child.id, child)
        continue
      }
      const current = rows.get(entry.id) ?? {}
      rows.set(entry.id, { ...current, ...entry })
    }
  }
  return rows
}

const rows = resolvedRows()
const sessionsRoot = rows.get('session-persistence-jsonl')?.config?.root
const storageRoot = rows.get('storage-json')?.config?.root

if (typeof sessionsRoot === 'string') {
  mkdirSync(sessionsRoot, { recursive: true })
  writeFileSync(join(sessionsRoot, 'child-session.jsonl'), '{"type":"stub"}\n')
}
if (typeof storageRoot === 'string') {
  mkdirSync(storageRoot, { recursive: true })
  writeFileSync(join(storageRoot, 'child-storage.json'), '{}\n')
}

if (mode === 'hang') {
  setInterval(() => {}, 1000)
  await new Promise(() => {})
}

if (mode === 'fail') {
  process.stdout.write(`${JSON.stringify({ type: 'session', sessionId: 'stub-failed' })}\n`)
  process.exit(2)
}

const usage = { inputTokens: 11, outputTokens: 7, totalTokens: 18 }
process.stdout.write(`${JSON.stringify({ type: 'session', sessionId: 'stub-session', cwd: process.cwd() })}\n`)
process.stdout.write(`${JSON.stringify({ type: 'text', text: 'stub answered' })}\n`)
if (mode !== 'no-usage') {
  process.stdout.write(`${JSON.stringify({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage })}\n`)
}

if (mode === 'counter') {
  const counterPath = process.env.FAKE_COUNTER
  const previous = Number(readFileSync(counterPath, 'utf8'))
  const current = previous + 1
  writeFileSync(counterPath, String(current))
  writeFileSync(join(process.cwd(), 'effect.txt'), current % 2 === 0 ? 'pass' : 'fail')
} else {
  writeFileSync(join(process.cwd(), 'effect.txt'), 'pass')
}

process.stdout.write(`${JSON.stringify({ type: 'final', sessionId: 'stub-session', reason: null, text: 'done' })}\n`)
process.exit(0)
