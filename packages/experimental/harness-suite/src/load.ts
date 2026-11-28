/**
 * Strict loader for the on-disk harness suite format. Every invalid document,
 * missing file, or unusable `verify.argv` fails with `HARNESS_SUITE_INVALID`
 * naming the file and the field.
 * @module @deepseek-ai/dsh-harness-suite/load
 */

import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { ZodType } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import { suiteFileSchema, taskFileSchema } from './schema.ts'
import type { HarnessSuite, HarnessTask, SuiteId, TaskId } from './types.ts'

/** The only directory names admitted as task ids. */
const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/**
 * Shell syntax a verifier command must not contain. `verify.argv` is spawned
 * without a shell, so such a string reaches the child as one literal argument
 * and can never run the pipeline its author intended. Whitespace stays legal:
 * an absolute interpreter path such as `C:\Program Files\nodejs\node.exe`
 * contains it and is a legitimate command.
 */
const SHELL_METACHARACTERS = /[&|;<>()`$"']/

/**
 * Build one strict format failure.
 * @param file - path of the offending document.
 * @param field - document field the failure belongs to.
 * @param detail - what is wrong with that field.
 * @param cause - the underlying parse or validation error, when there is one.
 * @returns the error to throw.
 */
function invalid(file: string, field: string, detail: string, cause?: unknown): HarnessError {
  return new HarnessError(`${file}: ${field} ${detail}`, 'HARNESS_SUITE_INVALID', { cause })
}

/**
 * Read one required regular text file.
 * @param fs - filesystem provider to read through.
 * @param file - absolute path to read.
 * @param field - document field the file belongs to, for the error message.
 * @returns the decoded file content.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` when the path is missing
 *   or is not a regular file.
 */
async function readText(fs: FileSystem, file: string, field: string): Promise<string> {
  const target = await fs.resolve(file)
  const info = await fs.stat(target)
  if (info === undefined) throw invalid(file, field, 'is missing')
  if (info.type !== 'file') throw invalid(file, field, 'is not a regular file')
  return fs.readText(target)
}

/**
 * Parse and validate one YAML document.
 * @param schema - document schema to validate against.
 * @param file - path of the document, for the error message.
 * @param text - raw document text.
 * @returns the validated document.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` naming the file and the
 *   first invalid field.
 */
function parseDocument<T>(schema: ZodType<T>, file: string, text: string): T {
  let document: unknown
  try {
    document = parseYaml(text)
  } catch (error) {
    throw invalid(file, 'document', 'is not valid YAML', error)
  }
  const result = schema.safeParse(document)
  if (!result.success) {
    const field = result.error.issues.map(issue => issue.path.join('.') || 'document').join(', ')
    throw invalid(file, field, result.error.issues.map(issue => issue.message).join('; '), result.error)
  }
  return result.data
}

/**
 * List the task directories of one suite.
 * @param fs - filesystem provider to list through.
 * @param tasksRoot - absolute `tasks/` directory.
 * @returns the directory entries only; other entries are ignored.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` when `tasks/` cannot be listed.
 */
async function listTaskDirs(fs: FileSystem, tasksRoot: string): Promise<{ name: string }[]> {
  try {
    const target = await fs.resolve(tasksRoot)
    const entries = await fs.listDir(target)
    return entries.filter(entry => entry.type === 'directory')
  } catch (error) {
    throw invalid(tasksRoot, 'tasks', 'cannot be listed', error)
  }
}

/**
 * Reject a verifier command that a shell would have to interpret. Only the
 * first entry is a command; later entries are literal arguments passed through
 * unchanged, so shell syntax among them is harmless.
 * @param argv - the declared verifier argv.
 * @param file - `task.yaml` path, for the error message.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` naming `verify.argv[0]`.
 */
function assertVerifierArgv(argv: readonly string[], file: string): void {
  if (argv.some((argument, index) => index === 0 && SHELL_METACHARACTERS.test(argument))) {
    throw invalid(file, 'verify.argv[0]', `must not contain shell metacharacters: ${JSON.stringify(argv[0])}`)
  }
}

/**
 * Load and validate one suite rooted at `root`.
 * @param fs - filesystem provider to read through.
 * @param root - directory holding `suite.yaml` and `tasks/`.
 * @returns the validated suite, with tasks sorted by id.
 * @throws {@link HarnessError} `HARNESS_SUITE_INVALID` for any invalid document,
 *   missing task file, or unusable verifier argv, and
 *   `HARNESS_SUITE_UNSPLITTABLE` for fewer than two tasks.
 */
export async function loadSuite(fs: FileSystem, root: string): Promise<HarnessSuite> {
  const suiteRoot = fs.processPath(await fs.resolve(root))
  const suiteFile = join(suiteRoot, 'suite.yaml')
  const suite = parseDocument(suiteFileSchema, suiteFile, await readText(fs, suiteFile, 'suite.yaml'))

  const tasksRoot = join(suiteRoot, 'tasks')
  const entries = await listTaskDirs(fs, tasksRoot)
  const tasks: HarnessTask[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const id = entry.name
    if (!TASK_ID_PATTERN.test(id)) {
      throw invalid(join(tasksRoot, id), 'task id', `"${id}" must match ${String(TASK_ID_PATTERN)}`)
    }
    /* v8 ignore next 2 -- task ids are directory names, which cannot repeat within one listing. */
    if (seen.has(id)) throw invalid(join(tasksRoot, id), 'task id', `"${id}" is declared twice`)
    seen.add(id)
    const taskRoot = join(tasksRoot, id)
    const instruction = await readText(fs, join(taskRoot, 'task.md'), 'task.md')
    const taskFile = join(taskRoot, 'task.yaml')
    const task = parseDocument(taskFileSchema, taskFile, await readText(fs, taskFile, 'task.yaml'))
    assertVerifierArgv(task.verify.argv, taskFile)
    const fixturePath = join(taskRoot, 'fixture')
    const fixture = await fs.stat(await fs.resolve(fixturePath))
    if (fixture !== undefined && fixture.type !== 'directory') {
      throw invalid(fixturePath, 'fixture', 'is not a directory')
    }
    tasks.push({
      id: brandString<TaskId>(id),
      title: task.title,
      instruction,
      verify: { argv: [...task.verify.argv] },
      timeoutMs: task.timeoutMs ?? suite.defaultTimeoutMs,
      env: { ...task.env },
      fixtureDir: fixture === undefined ? undefined : fixturePath,
    })
  }
  tasks.sort((left, right) => Buffer.compare(Buffer.from(left.id, 'utf8'), Buffer.from(right.id, 'utf8')))
  if (tasks.length < 2) {
    throw new HarnessError(
      `suite "${suite.id}" at ${suiteRoot} has ${tasks.length} task(s); a split needs at least two`,
      'HARNESS_SUITE_UNSPLITTABLE',
    )
  }
  return {
    id: brandString<SuiteId>(suite.id),
    root: suiteRoot,
    description: suite.description,
    tasks,
  }
}
