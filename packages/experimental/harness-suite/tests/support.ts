/** Test contexts and isolated suite roots for the harness-suite specs. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import HarnessSuiteService from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []

/**
 * Mount a bare local filesystem context.
 * @returns the context, tracked for disposal by {@link disposeHarnessSuiteFixtures}.
 */
export async function createFsTestContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, {})
  contexts.push(ctx)
  return ctx
}

/**
 * Mount the local filesystem and the harness-suite service.
 * @returns the context, tracked for disposal by {@link disposeHarnessSuiteFixtures}.
 */
export async function createHarnessSuiteTestContext(): Promise<Context> {
  const ctx = await createFsTestContext()
  await ctx.plugin(HarnessSuiteService)
  return ctx
}

/**
 * Allocate one isolated temporary root.
 * @returns the new directory, tracked for removal by {@link disposeHarnessSuiteFixtures}.
 */
export async function createTempRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-harness-suite-')))
  roots.push(root)
  return root
}

/**
 * Write a relative file tree under one root. A key ending in `/` creates only
 * the directory, so a test can describe an empty directory or a directory that
 * occupies a file's expected path.
 * @param root - absolute root directory to write under.
 * @param tree - relative path to content, or to nothing for a directory key.
 */
export async function writeTree(root: string, tree: Readonly<Record<string, string>>): Promise<void> {
  for (const [relative, content] of Object.entries(tree)) {
    const path = join(root, relative)
    if (relative.endsWith('/')) {
      await mkdir(path, { recursive: true })
      continue
    }
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content)
  }
}

/**
 * Allocate one temporary suite root holding `tree`.
 * @param tree - relative path to content, or to nothing for a directory key.
 * @returns the new root, tracked for removal by {@link disposeHarnessSuiteFixtures}.
 */
export async function createTempSuite(tree: Readonly<Record<string, string>>): Promise<string> {
  const root = await createTempRoot()
  await writeTree(root, tree)
  return root
}

/** Dispose every context and remove every temporary root allocated by this module. */
export async function disposeHarnessSuiteFixtures(): Promise<void> {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
}
