/** Real Loader composition from a test-only cordis.yml; no model and no child process. */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import HarnessSuiteService from '../src/index.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const SUITE_SERVICE = 'cordis:@deepseek-ai/dsh-harness-suite'

let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Boot the two packages through a generated `cordis.yml` and await every entry. */
async function load(): Promise<Context> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-harness-suite-loader-')))
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-harness-suite', HarnessSuiteService],
  ])
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [...modules.keys()].map(name => `- name: 'cordis:${name}'\n`).join(''))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  for (const [specifier, plugin] of modules) ctx.loader.builtins[specifier] = plugin
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  return ctx
}

describe('harness-suite through a real cordis.yml Loader composition', () => {
  it('provides the suite service, splits a loaded suite, and disposes it', async () => {
    const ctx = await load()
    expect(ctx.get('harnessSuite')).toBeDefined()

    const suite = await ctx.harnessSuite.load(join(FIXTURES, 'mini-suite'))
    expect(suite.tasks.map(task => task.id)).toEqual(['alpha', 'beta'])

    const split = ctx.harnessSuite.split(suite, { heldOutRatio: 0.5, salt: 'loader' })
    expect(split.heldOut).toHaveLength(1)
    const evolve = ctx.harnessSuite.select(split, 'evolve')
    expect(evolve.map(task => task.id)).toEqual(split.evolve)
    expect(evolve[0]?.instruction).toContain(evolve[0]?.id)

    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === SUITE_SERVICE)
    expect(entry).toBeDefined()
    await entry?.fiber?.dispose()
    expect(ctx.get('harnessSuite')).toBeUndefined()
  })
})
