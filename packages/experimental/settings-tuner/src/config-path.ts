/**
 * Dotted Config paths: reading the current value out of a resolved row config,
 * writing one value back without disturbing its siblings, and comparing two
 * JSON values by content.
 * @module @deepseek-ai/dsh-settings-tuner/config-path
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/**
 * Split and validate a dotted config path.
 * @param path - caller-supplied dotted path, for example `readMaxBytes` or `spill.maxInlineTokens`.
 * @returns its non-empty segments.
 * @throws {@link HarnessError} `SETTINGS_TUNER_INVALID_ARGUMENT` when a segment is empty.
 */
export function configPathSegments(path: string): string[] {
  const segments = path.split('.')
  if (path.length === 0 || segments.some(segment => segment.length === 0)) {
    throw new HarnessError(
      `configPath ${JSON.stringify(path)} must be a dotted path with no empty segment`,
      'SETTINGS_TUNER_INVALID_ARGUMENT',
    )
  }
  return segments
}

/**
 * Read the value a dotted path addresses inside one resolved row config.
 * @param config - complete resolved row config.
 * @param path - validated dotted path.
 * @returns the value, or undefined when the path does not resolve to a leaf.
 */
export function configValueAt(config: Readonly<Record<string, JsonValue>>, path: string): JsonValue | undefined {
  let value: JsonValue = config
  for (const segment of configPathSegments(path)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    if (!Object.hasOwn(value, segment)) return undefined
    value = value[segment] as JsonValue
  }
  return value
}

/**
 * Copy one resolved row config with the value at a dotted path replaced. Every
 * sibling key keeps its value, because a `config` row operation carries the
 * complete config and a partial one would drop what an earlier layer set.
 * @param config - complete resolved row config.
 * @param path - validated dotted path.
 * @param value - value to set at that path.
 * @returns the copy; the intermediate objects along the path are copied, not mutated.
 */
export function withConfigValue(
  config: Readonly<Record<string, JsonValue>>,
  path: string,
  value: JsonValue,
): Record<string, JsonValue> {
  const [head, ...rest] = configPathSegments(path)
  /* v8 ignore next -- configPathSegments rejects an empty path, so a head always exists. */
  if (head === undefined) return { ...config }
  if (rest.length === 0) return { ...config, [head]: value }
  const existing = config[head]
  const nested = existing !== null && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}
  return { ...config, [head]: withConfigValue(nested, rest.join('.'), value) }
}

/**
 * Order-independent canonical text of one JSON value.
 * @param value - value to canonicalise.
 * @returns text that two equal values always share.
 */
function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key] as JsonValue)}`).join(',')}}`
}

/**
 * Compare two JSON values by content, so object key order and array identity do
 * not decide whether a ladder value equals the current one.
 * @param left - first value.
 * @param right - second value.
 * @returns whether both serialise to the same canonical text.
 */
export function sameJsonValue(left: JsonValue, right: JsonValue): boolean {
  return canonicalJson(left) === canonicalJson(right)
}
