/** Shared temporary roots and booted compositions for the candidate-store specs. */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import Storage, { storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import CandidateStoreService, { CandidateStoreError } from '../src/index.ts'
import { candidateStoreDomain } from '../src/spec.ts'
import type { ProposeRequest } from '../src/types.ts'
import * as CandidateStoreTools from '../src/tools.ts'

/** Milliseconds in one test day. */
export const DAY = 24 * 60 * 60 * 1000

/**
 * Resolve the rejection code of one coded store failure.
 * @param promise - the operation expected to fail.
 * @returns the `CandidateStoreError` code.
 */
export async function rejectionOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    if (error instanceof CandidateStoreError) return error.code
    throw error
  }
  throw new Error('expected the operation to reject')
}

/** The temporary directories one composition uses. */
export interface StackPaths {
  /** Temporary root holding every other directory. */
  readonly root: string
  /** Workspace the fixture pattern occurs in. */
  readonly workspace: string
  /** Body root the store writes drafts under. */
  readonly bodiesRoot: string
  /** Active skills directory the store activates into. */
  readonly skillsDir: string
  /** Storage root the JSON backend writes the domain under. */
  readonly storageRoot: string
}

/** One booted candidate-store composition. */
export interface Stack extends StackPaths {
  /** Booted context. */
  readonly ctx: Context
  /** Medium of a memory-backed stack; hand it to the next boot to reopen the same records. */
  readonly media?: MemoryMediaPool
  /** Dispose the composition and remove its temporary root. */
  dispose(): Promise<void>
}

/** Options for one booted composition. */
export interface StackOptions {
  /**
   * Medium the domain records live on. `json` writes every record through the
   * durable backend; `memory` keeps the same domain layer and store behavior
   * without the per-record fsync.
   */
  readonly storage?: 'json' | 'memory'
  /** Medium to reopen for a memory-backed stack; omitted starts an empty one. */
  readonly media?: MemoryMediaPool | undefined
  /** Project roots the deployment declares active; defaults to the workspace, pass `[]` for none. */
  readonly activeProjectRoots?: readonly string[]
  /** Current tool versions the deployment declares. */
  readonly toolVersions?: Readonly<Record<string, string>>
  /** Staleness age in days; omitted uses the store default. */
  readonly staleAfterDays?: number
  /** Deletion age in days; omitted uses the store default. */
  readonly deleteAfterDays?: number
  /** Mount the tool registry and the `candidate_store` tool. */
  readonly withTools?: boolean
}

/** One propose request with deterministic evidence. */
export function proposeRequest(paths: StackPaths, overrides: Partial<ProposeRequest> = {}): ProposeRequest {
  return {
    patternId: 'pattern-repeatable-deploy-check',
    klass: 'skill',
    name: 'repeatable-deploy-check',
    description: 'Check the deploy before shipping.',
    whenToUse: 'Use before a release.',
    body: '# Deploy check\n\n1. Run the test suite.\n2. Compare the build artifact.\n',
    projectRoot: paths.workspace,
    evidence: {
      occurrences: 3,
      sessions: ['session-a', 'session-b'],
      commandShapes: ['git status', 'npm test'],
      toolVersions: { node: '22.0.0' },
      note: 'Repeated across two Sessions.',
    },
    ...overrides,
  }
}

/** Create one temporary root tree without booting anything. */
export async function createPaths(): Promise<StackPaths> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-candidate-store-')))
  const workspace = join(root, 'workspace')
  const bodiesRoot = join(root, 'bodies')
  const skillsDir = join(root, 'skills')
  const storageRoot = join(root, 'storage')
  await mkdir(workspace, { recursive: true })
  return { root, workspace, bodiesRoot, skillsDir, storageRoot }
}

/**
 * Boot the storage backends, the filesystem, and the candidate store over one
 * existing directory tree.
 * @param paths - temporary directories to reuse.
 * @param options - storage medium, active projects, tool versions, ages, and whether to mount the tool.
 * @returns the booted stack; the caller disposes it.
 */
export async function bootStackAt(paths: StackPaths, options: StackOptions = {}): Promise<Stack> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  let media: MemoryMediaPool | undefined
  if (options.storage === 'memory') {
    media = options.media ?? new MemoryMediaPool()
    const backend = new MemoryStorageBackend(media)
    ctx.storage.backend.register('memory', backend)
    ctx.provide(storageBackendServiceKey('memory'), backend)
    ctx.effect(() => () => backend.close())
    await ctx.plugin(StorageDomain, { backend: 'memory' })
  } else {
    await ctx.plugin(StorageJson, { root: paths.storageRoot })
    await ctx.plugin(StorageDomain, { backend: 'json' })
  }
  await ctx.plugin(LocalFileSystem)
  if (options.withTools === true) {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
  }
  await ctx.plugin(CandidateStoreService, {
    root: paths.bodiesRoot,
    activeSkillsDir: paths.skillsDir,
    activeProjectRoots: options.activeProjectRoots === undefined
      ? [paths.workspace]
      : [...options.activeProjectRoots],
    ...options.toolVersions === undefined ? {} : { toolVersions: { ...options.toolVersions } },
    ...options.staleAfterDays === undefined ? {} : { staleAfterDays: options.staleAfterDays },
    ...options.deleteAfterDays === undefined ? {} : { deleteAfterDays: options.deleteAfterDays },
  })
  if (options.withTools === true) await ctx.plugin(CandidateStoreTools)
  return {
    ...paths,
    ...media === undefined ? {} : { media },
    ctx,
    async dispose(): Promise<void> {
      await ctx.fiber.dispose()
    },
  }
}

/**
 * Create a temporary tree and boot one composition over it.
 * @param options - storage medium, active projects, tool versions, ages, and whether to mount the tool.
 * @returns the booted stack; disposing it also removes the temporary root.
 */
export async function bootStack(options: StackOptions = {}): Promise<Stack> {
  const paths = await createPaths()
  const stack = await bootStackAt(paths, options)
  return {
    ...stack,
    async dispose(): Promise<void> {
      await stack.dispose()
      await rm(paths.root, { recursive: true, force: true })
    },
  }
}

/** Remove one temporary root tree. */
export async function removePaths(paths: StackPaths): Promise<void> {
  await rm(paths.root, { recursive: true, force: true })
}

/**
 * One table of a memory-backed stack's medium, as the backend holds it.
 * @param stack - the booted stack.
 * @param table - declared table name.
 * @returns the stored records, or `undefined` when the stack writes through the durable backend.
 */
export function mediumTable(stack: Stack, table: string): ReadonlyMap<string, unknown> | undefined {
  return stack.media?.media.get(candidateStoreDomain.name)?.tables.get(table)
}
