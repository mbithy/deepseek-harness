/**
 * Usage extraction from the headless `--json` stream. Token accounting appears
 * only on a `status` record with `phase: 'step_end'`; every other record type the
 * stream emits carries no usage at all.
 * @module @deepseek-ai/dsh-harness-trial/ndjson
 */

import type { TrialUsage } from './types.ts'

/** Token accounting as one `step_end` record reports it. */
interface StepUsageSample {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens?: number
}

/**
 * Read one non-negative token count, rejecting a non-finite or negative value.
 * @param value - raw field value from a decoded record.
 * @returns the count, or undefined when the field is not a usable count.
 */
function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Decode one `step_end` usage sample.
 * @param value - the record's `usage` field.
 * @returns the sample, or undefined when it is not usable accounting.
 */
function usageSample(value: unknown): StepUsageSample | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const fields = value as Record<string, unknown>
  const inputTokens = tokenCount(fields['inputTokens'])
  const outputTokens = tokenCount(fields['outputTokens'])
  if (inputTokens === undefined || outputTokens === undefined) return undefined
  const totalTokens = tokenCount(fields['totalTokens'])
  return { inputTokens, outputTokens, ...totalTokens === undefined ? {} : { totalTokens } }
}

/**
 * Sum the usage the headless stream reported for one child run.
 *
 * A malformed trailing line — the normal shape of output from a child killed
 * mid-write — is ignored. Absence of any usable sample is reported as
 * `undefined` rather than a zero total: a zero would make an unaccounted run
 * look free, and the cost term is what a trial exists to measure.
 * @param ndjson - the child's collected stdout.
 * @returns the summed usage, or undefined when no step reported a usable sample.
 */
export function parseUsage(ndjson: string): TrialUsage | undefined {
  let sample: TrialUsage | undefined
  for (const line of ndjson.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    let record: unknown
    try {
      record = JSON.parse(trimmed)
    } catch {
      // A kill can leave a partial final line; usage already seen stays valid.
      continue
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) continue
    const fields = record as Record<string, unknown>
    if (fields['type'] !== 'status' || fields['phase'] !== 'step_end') continue
    const step = usageSample(fields['usage'])
    if (step === undefined) continue
    const previous = sample ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    sample = {
      inputTokens: previous.inputTokens + step.inputTokens,
      outputTokens: previous.outputTokens + step.outputTokens,
      totalTokens: previous.totalTokens + (step.totalTokens ?? step.inputTokens + step.outputTokens),
    }
  }
  return sample
}

/**
 * Read the child session id from the opening `session` record.
 * @param ndjson - the child's collected stdout.
 * @returns the session id, or undefined when the child never opened one.
 */
export function parseSessionId(ndjson: string): string | undefined {
  for (const line of ndjson.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    let record: unknown
    try {
      record = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) continue
    const fields = record as Record<string, unknown>
    if (fields['type'] !== 'session') continue
    return typeof fields['sessionId'] === 'string' ? fields['sessionId'] : undefined
  }
  return undefined
}
