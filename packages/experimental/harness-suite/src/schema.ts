/**
 * Zod documents for the on-disk suite format: `suite.yaml` and each task's
 * `task.yaml`. Both reject unknown fields so a misspelled field fails loud
 * instead of being dropped.
 * @module @deepseek-ai/dsh-harness-suite/schema
 */

import { z as zod } from 'zod'
import type { ZodType } from 'zod'

/** Shape of one parsed `suite.yaml`, before defaults and task loading. */
interface SuiteFile {
  readonly version: 1
  readonly id: string
  readonly description?: string | undefined
  readonly defaultTimeoutMs: number
}

/** Shape of one parsed `task.yaml`, before defaults and task loading. */
interface TaskFile {
  readonly version: 1
  readonly title: string
  readonly verify: { readonly argv: readonly string[] }
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
}

/** `suite.yaml`; `1` is the only accepted document version. */
export const suiteFileSchema: ZodType<SuiteFile> = zod.object({
  version: zod.literal(1),
  id: zod.string().min(1),
  description: zod.string().min(1).optional(),
  defaultTimeoutMs: zod.number().int().positive(),
}).strict()

/** `task.yaml`; `verify.argv` must name at least the verifier executable. */
export const taskFileSchema: ZodType<TaskFile> = zod.object({
  version: zod.literal(1),
  title: zod.string().min(1),
  verify: zod.object({
    argv: zod.array(zod.string().min(1)).min(1),
  }).strict(),
  timeoutMs: zod.number().int().positive().optional(),
  env: zod.record(zod.string(), zod.string()).optional(),
}).strict()
