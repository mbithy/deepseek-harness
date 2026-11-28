/**
 * Measurement labels for every reported metric. Byte counts, record counts, and
 * provider usage are read or derived from recorded values; token shares and
 * compaction shadow prices come from the token-meter's fixed-density estimator.
 * @module @deepseek-ai/dsh-context-report/exactness
 */

import type { ExactnessMap } from './types.ts'

/** The measurement label of every metric in a focus profile and its corpus aggregate. */
export const FOCUS_EXACTNESS: ExactnessMap = Object.freeze({
  requests: 'exact',
  contextBytes: 'exact',
  'share.bytes': 'exact',
  'share.tokens': 'approximate',
  supersededRuntimeContext: 'exact',
  toolSurface: 'exact',
  skillCatalog: 'exact',
  resultBytes: 'exact',
  largestResults: 'exact',
  toolResultCost: 'exact',
  waste: 'exact',
  tokens: 'exact',
  'compaction.count': 'exact',
  'compaction.shadowedTokenCount': 'approximate',
})
