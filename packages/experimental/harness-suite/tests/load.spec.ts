import { afterEach, describe, expect, it } from 'vitest'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { loadSuite } from '../src/load.ts'
import {
  createFsTestContext,
  createTempSuite,
  disposeHarnessSuiteFixtures,
} from './support.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures')

afterEach(disposeHarnessSuiteFixtures)

/** One `suite.yaml` document for the temporary suites. */
function suiteYaml(id = 'generated', version = 1): string {
  return `version: ${version}\nid: ${id}\ndefaultTimeoutMs: 1000\n`
}

/** One `task.yaml` document with the given verifier argv. */
function taskYaml(argv: readonly string[]): string {
  return `version: 1\ntitle: A generated task\nverify:\n  argv: ${JSON.stringify(argv)}\n`
}

/** Load one suite expected to fail and return its error. */
async function loadFailure(ctx: Context, path: string): Promise<HarnessError> {
  try {
    await loadSuite(ctx.fs, path)
  } catch (error) {
    if (error instanceof HarnessError) return error
    throw error
  }
  throw new Error(`expected ${path} to be rejected`)
}

describe('loadSuite', () => {
  it('loads tasks in code-unit id order with parsed verify argv', async () => {
    const ctx = await createFsTestContext()
    const suite = await loadSuite(ctx.fs, join(FIXTURES, 'mini-suite'))
    expect(suite.id).toBe('mini')
    expect(suite.description).toBe('Two containerless report tasks')
    expect(isAbsolute(suite.root)).toBe(true)
    expect(suite.tasks.map(task => task.id)).toEqual(['alpha', 'beta'])

    const alpha = suite.tasks[0]!
    expect(alpha.title).toBe('Write the alpha report')
    expect(alpha.instruction).toContain('alpha')
    expect(alpha.verify.argv).toEqual(['node', 'verify.mjs'])
    expect(alpha.env).toEqual({ TASK_MODE: 'strict' })
    expect(alpha.timeoutMs).toBe(1000)
    expect(alpha.fixtureDir).toBe(join(suite.root, 'tasks', 'alpha', 'fixture'))

    const beta = suite.tasks[1]!
    expect(beta.timeoutMs).toBe(2500)
    expect(beta.env).toEqual({})
    expect(beta.fixtureDir).toBeUndefined()
  })

  it('orders tasks by id rather than by directory listing order', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/zeta/task.md': 'Zeta.\n',
      'tasks/zeta/task.yaml': taskYaml(['node', 'verify.mjs']),
      'tasks/alpha/task.md': 'Alpha.\n',
      'tasks/alpha/task.yaml': taskYaml(['node', 'verify.mjs']),
    })
    const ctx = await createFsTestContext()
    const suite = await loadSuite(ctx.fs, root)
    expect(suite.tasks.map(task => task.id)).toEqual(['alpha', 'zeta'])
  })

  it('accepts an absolute interpreter path containing a space', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/alpha/task.md': 'Alpha.\n',
      'tasks/alpha/task.yaml': taskYaml([String.raw`C:\Program Files\nodejs\node.exe`, 'verify.mjs']),
      'tasks/beta/task.md': 'Beta.\n',
      'tasks/beta/task.yaml': taskYaml(['node', 'verify.mjs']),
    })
    const ctx = await createFsTestContext()
    const suite = await loadSuite(ctx.fs, root)
    expect(suite.tasks[0]?.verify.argv).toEqual([String.raw`C:\Program Files\nodejs\node.exe`, 'verify.mjs'])
  })

  it('ignores a non-directory entry under tasks/', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/README.md': 'Suite authoring notes.\n',
      'tasks/alpha/task.md': 'Alpha.\n',
      'tasks/alpha/task.yaml': taskYaml(['node', 'verify.mjs']),
      'tasks/beta/task.md': 'Beta.\n',
      'tasks/beta/task.yaml': taskYaml(['node', 'verify.mjs']),
    })
    const ctx = await createFsTestContext()
    const suite = await loadSuite(ctx.fs, root)
    expect(suite.tasks.map(task => task.id)).toEqual(['alpha', 'beta'])
  })

  it('rejects a shell pipeline in verify.argv[0]', async () => {
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, join(FIXTURES, 'shell-verify-suite'))
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('verify.argv[0]')
    expect(error.message).toContain('shell metacharacters')
  })

  it('rejects a suite with fewer than two tasks', async () => {
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, join(FIXTURES, 'one-task-suite'))
    expect(error.code).toBe('HARNESS_SUITE_UNSPLITTABLE')
  })

  it('rejects an unknown document version', async () => {
    const root = await createTempSuite({ 'suite.yaml': suiteYaml('generated', 2) })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('suite.yaml: version')
  })

  it('rejects an empty verify argv', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/alpha/task.md': 'Alpha.\n',
      'tasks/alpha/task.yaml': taskYaml([]),
      'tasks/beta/task.md': 'Beta.\n',
      'tasks/beta/task.yaml': taskYaml(['node', 'verify.mjs']),
    })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('task.yaml: verify.argv')
  })

  it('rejects a task id outside the admitted pattern', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/Bad_Id/task.md': 'Bad.\n',
      'tasks/Bad_Id/task.yaml': taskYaml(['node', 'verify.mjs']),
    })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('Bad_Id: task id')
  })

  it('rejects a task without a task.md', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/alpha/task.md': 'Alpha.\n',
      'tasks/alpha/task.yaml': taskYaml(['node', 'verify.mjs']),
      'tasks/beta/task.yaml': taskYaml(['node', 'verify.mjs']),
    })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('task.md is missing')
  })

  it('rejects a task.md that is not a regular file', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/alpha/task.md/': '',
      'tasks/alpha/task.yaml': taskYaml(['node', 'verify.mjs']),
    })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('task.md is not a regular file')
  })

  it('rejects a suite document that is not valid YAML', async () => {
    const root = await createTempSuite({ 'suite.yaml': 'version: [1\n' })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('suite.yaml: document is not valid YAML')
  })

  it('rejects a suite document that is not an object', async () => {
    const root = await createTempSuite({ 'suite.yaml': '42\n' })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('suite.yaml: document ')
  })

  it('rejects a suite without a tasks directory', async () => {
    const root = await createTempSuite({ 'suite.yaml': suiteYaml() })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('tasks cannot be listed')
  })

  it('rejects a fixture entry that is not a directory', async () => {
    const root = await createTempSuite({
      'suite.yaml': suiteYaml(),
      'tasks/alpha/task.md': 'Alpha.\n',
      'tasks/alpha/task.yaml': taskYaml(['node', 'verify.mjs']),
      'tasks/alpha/fixture': 'not a directory\n',
    })
    const ctx = await createFsTestContext()
    const error = await loadFailure(ctx, root)
    expect(error.code).toBe('HARNESS_SUITE_INVALID')
    expect(error.message).toContain('fixture is not a directory')
  })
})
