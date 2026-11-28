/**
 * Pure folds: one Session's durable events into its focus profile, and a set of
 * profiles into a corpus aggregate. Nothing here writes, mutates an input, or
 * reads storage.
 * @module @deepseek-ai/dsh-context-report/fold
 */

import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, Message, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { EpochHeader, SessionEvent, SessionHeader, SurfaceEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { hasSpillNotice } from '@deepseek-ai/dsh-spill-policy/notice'
import { FOCUS_EXACTNESS } from './exactness.ts'
import type {
  CompactionProfile,
  CorpusAggregate,
  NamedBytes,
  ResultBytesAggregate,
  ResultBytesProfile,
  SessionFocusProfile,
  ShareComponent,
  ShareEntry,
  ShareProfile,
  SkillCatalogAggregate,
  SkillCatalogProfile,
  TokenProfile,
  ToolResultCost,
  ToolSurfaceAggregate,
  ToolSurfaceProfile,
  WasteProfile,
} from './types.ts'

/** Number of results retained by the largest-results ranking. */
const LARGEST_RESULT_COUNT = 5

/** The five share components in render order. */
const SHARE_COMPONENTS: readonly ShareComponent[] = [
  'systemPrompt',
  'runtimeContext',
  'toolResults',
  'skillCatalog',
  'conversation',
]

/** The catalog entries a skill-catalog source published. */
interface CatalogEntry {
  /** Skill name. */
  readonly name: string
  /** Catalogued description. */
  readonly description: string
}

/**
 * The durable message-source fields this fold consumes. The runtime-context and
 * skill-catalog source declarations belong to their producing plugins, so this
 * read-only instrument reads only the fields it needs instead of requiring
 * those plugins as peers.
 */
interface RecordedSource {
  /** Producer kind recorded on the message. */
  readonly kind: string
  /** Context form recorded beside a producer kind. */
  readonly form?: string
  /** Catalog entries recorded by a skill-catalog producer. */
  readonly entries?: readonly CatalogEntry[]
}

/** Read the recorded source fields of one message. */
function recordedSource(message: Message): RecordedSource {
  return message.source
}

/** One surface node: the message it projects plus the event that placed it. */
interface SurfaceNode {
  /** The event occupying the surface position. */
  readonly event: SurfaceEvent
  /** The model-visible message the event projects. */
  readonly message: Message
}

/** One result in the deterministic largest-results ranking. */
interface RankedResult {
  /** Recorded tool name. */
  readonly name: string
  /** Exact UTF-8 bytes of the recorded text. */
  readonly bytes: number
  /** Stable insertion order used to break ties deterministically. */
  readonly order: number
}

/** One recorded tool or sub-call result. */
interface ResultRecord extends RankedResult {
  /** Whether the recorded text ends with a spill-policy notice. */
  readonly spilled: boolean
}

/** Mutable token counters accumulated while folding. */
interface TokenCounters {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
}

/** Mutable result cost accumulated per tool name. */
interface ToolCostCounters {
  calls: number
  resultBytes: number
  errors: number
  resultCount: number
}

/** Mutable counters accumulated while folding. */
interface FoldCounters {
  readonly tokens: TokenCounters
  readonly pendingCalls: Map<string, string>
  readonly callKeys: Map<string, number>
  readonly readPaths: Map<string, number>
  readonly steps: Map<string, boolean>
  readonly results: ResultRecord[]
  readonly toolCosts: Map<string, ToolCostCounters>
  readonly callNames: Set<string>
  compactionCount: number
  compactionSummaries: number
  compactionPrunes: number
  shadowedTokenCount: number
}

/**
 * Fold one Session's events into its focus profile.
 *
 * The caller supplies exactly the events to analyze. A subagent child's
 * inherited prefix belongs to its ancestors, so a corpus read passes only the
 * child-owned `events.slice(inheritedEventCount)`.
 *
 * @param header - the stored header, supplying Session identity, creation time, and delegation depth.
 * @param events - durable events in seq order; `seq` is authoritative and `time` is never read.
 * @returns the Session profile; every metric carries its measured-or-estimated label.
 */
export function foldSessionFocus(header: SessionHeader, events: readonly SessionEvent[]): SessionFocusProfile {
  const counters = createCounters()
  let surface: SurfaceNode[] = []
  let latestHeader: EpochHeader | undefined
  let requests = 0
  let requestBytesTotal = 0
  let finalSurface: readonly SurfaceNode[] = []
  let finalHeader: EpochHeader | undefined

  /** Snapshot the surface a request observed, excluding its own settlement event. */
  const observeRequest = (): void => {
    requests += 1
    requestBytesTotal += surfaceTextBytes(surface)
    finalSurface = [...surface]
    finalHeader = latestHeader
  }

  for (const event of events) {
    if (event.type === 'assistant/message') {
      observeRequest()
      if (event.data.usage !== undefined) addUsage(counters.tokens, event.data.usage)
    } else if (event.type === 'assistant/attempt') {
      observeRequest()
      const usage = lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
      if (usage !== undefined) addUsage(counters.tokens, usage)
    } else if (event.type === 'request/header') {
      latestHeader = event.data.header
    } else if (event.type === 'tool/call') {
      counters.callNames.add(event.data.name)
      countCall(counters.callKeys, event.data.name, event.data.arguments)
      countRead(counters.readPaths, event.data.name, filePathOfArguments(event.data.arguments))
      toolCostCounters(counters.toolCosts, event.data.name).calls += 1
      counters.pendingCalls.set(String(event.data.callId), event.data.name)
      counters.steps.set(stepKey(event.data.turn, event.data.step), true)
    } else if (event.type === 'tool/result') {
      const callId = String(event.data.message.toolCallId)
      const name = counters.pendingCalls.get(callId) ?? '<unknown>'
      const text = textOfBlocks(event.data.message.content)
      const resultBytes = Buffer.byteLength(text, 'utf8')
      const cost = toolCostCounters(counters.toolCosts, name)
      cost.resultBytes += resultBytes
      cost.resultCount += 1
      if (event.data.message.isError === true) cost.errors += 1
      counters.results.push({ name, bytes: resultBytes, order: counters.results.length, spilled: hasSpillNotice(text) })
    } else if (event.type === 'tool/ptc-dispatch') {
      counters.callNames.add(event.data.name)
      countCall(counters.callKeys, event.data.name, JSON.stringify(event.data.arguments))
      countRead(counters.readPaths, event.data.name, filePathOfValue(event.data.arguments))
      const text = textOfBlocks(event.data.content)
      counters.results.push({
        name: event.data.name, bytes: Buffer.byteLength(text, 'utf8'), order: counters.results.length, spilled: hasSpillNotice(text),
      })
    } else if (event.type === 'step/start') {
      const key = stepKey(event.data.turn, event.data.step)
      if (!counters.steps.has(key)) counters.steps.set(key, false)
    } else if (event.type === 'compaction/summary') {
      counters.compactionCount += 1
      counters.compactionSummaries += 1
      counters.shadowedTokenCount += event.data.shadowedTokenCount
    } else if (event.type === 'compaction/prune') {
      counters.compactionCount += 1
      counters.compactionPrunes += 1
      counters.shadowedTokenCount += event.data.shadowedTokenCount
    }
    surface = applySurface(surface, event)
  }

  const runtimeSnapshots = finalSurface.filter(node => isRuntimeSnapshot(node.event))
  const superseded = runtimeSnapshots.slice(0, Math.max(0, runtimeSnapshots.length - 1))
  const tools = finalHeader?.tools ?? []
  const neverCalledNames = tools
    .map(tool => tool.name)
    .filter(name => !counters.callNames.has(name))
    .sort()

  return Object.freeze({
    sessionId: header.id,
    createdAt: header.createdAt,
    delegationDepth: header.delegationDepth ?? 0,
    isSubagent: header.origin === 'subagent',
    requests,
    contextBytes: meanOf(requestBytesTotal, requests),
    share: shareOf(finalSurface),
    supersededRuntimeContext: {
      count: superseded.length,
      bytes: surfaceTextBytes(superseded),
    },
    toolSurface: toolSurfaceOf(tools, neverCalledNames),
    skillCatalog: skillCatalogOf(latestSkillCatalog(finalSurface)),
    resultBytes: resultBytesOf(counters.results),
    toolResultCost: toolResultCostOf(counters.toolCosts),
    waste: wasteOf(counters),
    tokens: tokenProfileOf(counters.tokens),
    compaction: compactionOf(counters),
    exactness: FOCUS_EXACTNESS,
  })
}

/**
 * Aggregate per-Session profiles.
 *
 * Sums are used for every additive metric. `contextBytes` is the mean of the
 * per-Session means, so a long Session and a short one weigh the same. Component
 * shares are byte-weighted across the Sessions' final request surfaces.
 *
 * @param profiles - profiles to aggregate; an empty input yields zeroed metrics.
 * @returns the corpus aggregate with the same measurement labels as a Session profile.
 */
export function buildCorpusAggregate(profiles: readonly SessionFocusProfile[]): CorpusAggregate {
  const tokens = zeroTokens()
  const shareBytes = emptyShareCounts()
  const shareTokens = emptyShareCounts()
  const results: RankedResult[] = []
  const toolCosts = new Map<string, ToolCostCounters>()
  let requests = 0
  let contextBytes = 0
  let supersededCount = 0
  let supersededBytes = 0
  let advertisedCount = 0
  let deferredCount = 0
  let schemaBytes = 0
  let neverCalledCount = 0
  let entryCount = 0
  let descriptionBytes = 0
  let resultCount = 0
  let resultTotalBytes = 0
  let spilledCount = 0
  let repeatedCalls = 0
  let repeatedCallGroups = 0
  let repeatedReads = 0
  let emptySteps = 0
  let compactionCount = 0
  let compactionSummaries = 0
  let compactionPrunes = 0
  let shadowedTokenCount = 0

  for (const profile of profiles) {
    requests += profile.requests
    contextBytes += profile.contextBytes
    for (const component of SHARE_COMPONENTS) {
      shareBytes[component] += profile.share[component].bytes
      shareTokens[component] += profile.share[component].tokens
    }
    supersededCount += profile.supersededRuntimeContext.count
    supersededBytes += profile.supersededRuntimeContext.bytes
    advertisedCount += profile.toolSurface.advertisedCount
    deferredCount += profile.toolSurface.deferredCount
    schemaBytes += profile.toolSurface.schemaBytes
    neverCalledCount += profile.toolSurface.neverCalledCount
    entryCount += profile.skillCatalog.entryCount
    descriptionBytes += profile.skillCatalog.descriptionBytes
    resultCount += profile.resultBytes.count
    resultTotalBytes += profile.resultBytes.totalBytes
    spilledCount += profile.resultBytes.spilledCount
    repeatedCalls += profile.waste.repeatedCalls
    repeatedCallGroups += profile.waste.repeatedCallGroups
    repeatedReads += profile.waste.repeatedReads
    emptySteps += profile.waste.emptySteps
    for (const result of profile.resultBytes.largest) {
      results.push({ name: result.name, bytes: result.bytes, order: results.length })
    }
    for (const entry of profile.toolResultCost) {
      const cost = toolCostCounters(toolCosts, entry.name)
      cost.calls += entry.calls
      cost.resultBytes += entry.resultBytes
      cost.errors += entry.errors
      cost.resultCount += entry.resultCount
    }
    addTokenProfile(tokens, profile.tokens)
    compactionCount += profile.compaction.count
    compactionSummaries += profile.compaction.summaries
    compactionPrunes += profile.compaction.prunes
    shadowedTokenCount += profile.compaction.shadowedTokenCount
  }

  const sessions = profiles.length
  const resultBytes: ResultBytesAggregate = {
    count: resultCount,
    totalBytes: resultTotalBytes,
    spilledCount,
    largest: largestOf(results),
  }
  const toolSurface: ToolSurfaceAggregate = {
    advertisedCount,
    meanAdvertisedCount: meanOf(advertisedCount, sessions),
    deferredCount,
    schemaBytes,
    neverCalledCount,
  }
  const skillCatalog: SkillCatalogAggregate = {
    entryCount,
    meanEntryCount: meanOf(entryCount, sessions),
    descriptionBytes,
  }
  return Object.freeze({
    sessions,
    requests,
    meanRequestsPerSession: meanOf(requests, sessions),
    contextBytes: meanOf(contextBytes, sessions),
    share: buildShareProfile(shareBytes, shareTokens),
    supersededRuntimeContext: { count: supersededCount, bytes: supersededBytes },
    toolSurface,
    skillCatalog,
    resultBytes,
    toolResultCost: toolResultCostOf(toolCosts),
    waste: { repeatedCalls, repeatedCallGroups, repeatedReads, emptySteps },
    tokens: tokenProfileOf(tokens),
    compaction: {
      count: compactionCount,
      summaries: compactionSummaries,
      prunes: compactionPrunes,
      shadowedTokenCount,
    },
    exactness: FOCUS_EXACTNESS,
  })
}

/** Fresh mutable token counters. */
function zeroTokens(): TokenCounters {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }
}

/** Zero one share component per record. */
function emptyShareCounts(): Record<ShareComponent, number> {
  return { systemPrompt: 0, runtimeContext: 0, toolResults: 0, skillCatalog: 0, conversation: 0 }
}

/** Fresh mutable counters for one fold. */
function createCounters(): FoldCounters {
  return {
    tokens: zeroTokens(),
    pendingCalls: new Map(),
    callKeys: new Map(),
    readPaths: new Map(),
    steps: new Map(),
    results: [],
    toolCosts: new Map(),
    callNames: new Set(),
    compactionCount: 0,
    compactionSummaries: 0,
    compactionPrunes: 0,
    shadowedTokenCount: 0,
  }
}

/** Key one turn/step pair for the empty-step fold. */
function stepKey(turn: number, step: number): string {
  return `${String(turn)}:${String(step)}`
}

/** Record one observed call by its exact name and raw arguments. */
function countCall(counts: Map<string, number>, name: string, argumentsText: string): void {
  const key = `${name}\u0000${argumentsText}`
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

/** Record one `read` path when the call names one. */
function countRead(counts: Map<string, number>, name: string, path: string | undefined): void {
  if (name !== 'read' || path === undefined) return
  counts.set(path, (counts.get(path) ?? 0) + 1)
}

/** Read a `file_path` argument out of raw recorded call arguments. */
function filePathOfArguments(argumentsText: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsText)
  } catch {
    // Malformed model arguments are already visible in the recorded call and identify no file.
    return undefined
  }
  return filePathOfValue(parsed)
}

/** Read a `file_path` out of a JSON-normalized PTC dispatch argument value. */
function filePathOfValue(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const path = (value as { file_path?: unknown }).file_path
  return typeof path === 'string' ? path : undefined
}

/** Whether a surface event is a runtime-context snapshot. */
function isRuntimeSnapshot(event: SurfaceEvent): boolean {
  if (event.type !== 'user/message') return false
  const source = recordedSource(event.data)
  return source.kind === 'runtime-context' && source.form === 'snapshot'
}

/** The latest skill catalog source on a surface, when one exists. */
function latestSkillCatalog(surface: readonly SurfaceNode[]): RecordedSource | undefined {
  let found: RecordedSource | undefined
  for (const node of surface) {
    if (node.event.type === 'user/message' && recordedSource(node.event.data).kind === 'skill-catalog') {
      found = recordedSource(node.event.data)
    }
  }
  return found
}

/** Project the advertised schemas and their never-called names. */
function toolSurfaceOf(
  tools: NonNullable<EpochHeader['tools']>,
  neverCalledNames: readonly string[],
): ToolSurfaceProfile {
  return {
    advertisedCount: tools.length,
    deferredCount: tools.filter(tool => tool.deferLoading === true).length,
    schemaBytes: tools.length === 0 ? 0 : Buffer.byteLength(JSON.stringify(tools), 'utf8'),
    neverCalledCount: neverCalledNames.length,
    neverCalledNames: [...neverCalledNames],
  }
}

/** Project the latest catalog's cost. */
function skillCatalogOf(source: RecordedSource | undefined): SkillCatalogProfile {
  if (source === undefined) return { entryCount: 0, descriptionBytes: 0 }
  let entryCount = 0
  let descriptionBytes = 0
  for (const entry of source.entries ?? []) {
    entryCount += 1
    descriptionBytes += Buffer.byteLength(entry.description, 'utf8')
  }
  return { entryCount, descriptionBytes }
}

/** Project recorded results into totals plus the largest ranking. */
function resultBytesOf(results: readonly ResultRecord[]): ResultBytesProfile {
  let totalBytes = 0
  let spilledCount = 0
  for (const result of results) {
    totalBytes += result.bytes
    if (result.spilled) spilledCount += 1
  }
  return {
    count: results.length,
    totalBytes,
    spilledCount,
    largest: largestOf(results),
  }
}

/** Rank results deterministically and retain the largest few. */
function largestOf(results: readonly RankedResult[]): NamedBytes[] {
  return results
    .toSorted((left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name) || left.order - right.order)
    .slice(0, LARGEST_RESULT_COUNT)
    .map(result => ({ name: result.name, bytes: result.bytes }))
}

/** The zeroed cost counters for one tool name. */
function zeroToolCost(): ToolCostCounters {
  return { calls: 0, resultBytes: 0, errors: 0, resultCount: 0 }
}

/** Get or create one tool's mutable cost counters. */
function toolCostCounters(counts: Map<string, ToolCostCounters>, name: string): ToolCostCounters {
  const existing = counts.get(name)
  if (existing !== undefined) return existing
  const created = zeroToolCost()
  counts.set(name, created)
  return created
}

/** Project per-tool counters, descending by result bytes then tool name ascending. */
function toolResultCostOf(counts: ReadonlyMap<string, ToolCostCounters>): ToolResultCost[] {
  return [...counts]
    .map(([name, cost]) => ({
      name,
      calls: cost.calls,
      resultBytes: cost.resultBytes,
      errors: cost.errors,
      resultCount: cost.resultCount,
    }))
    .toSorted((left, right) => right.resultBytes - left.resultBytes || left.name.localeCompare(right.name))
}

/** Project repeated-work counters. */
function wasteOf(counters: FoldCounters): WasteProfile {
  let repeatedCalls = 0
  let repeatedCallGroups = 0
  for (const count of counters.callKeys.values()) {
    if (count > 1) {
      repeatedCallGroups += 1
      repeatedCalls += count - 1
    }
  }
  let repeatedReads = 0
  for (const count of counters.readPaths.values()) {
    if (count > 1) repeatedReads += count - 1
  }
  let emptySteps = 0
  for (const hasCall of counters.steps.values()) {
    if (!hasCall) emptySteps += 1
  }
  return { repeatedCalls, repeatedCallGroups, repeatedReads, emptySteps }
}

/** Add one provider usage sample to the counters. */
function addUsage(target: TokenCounters, usage: TokenUsage): void {
  const cacheReadTokens = usage.cacheReadTokens ?? 0
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0
  target.inputTokens += usage.inputTokens
  target.outputTokens += usage.outputTokens
  target.cacheReadTokens += cacheReadTokens
  target.cacheWriteTokens += cacheWriteTokens
  target.totalTokens += usage.totalTokens
    ?? (usage.inputTokens + usage.outputTokens + cacheReadTokens + cacheWriteTokens)
}

/** Add one already summarized token profile to the counters. */
function addTokenProfile(target: TokenCounters, profile: TokenProfile): void {
  target.inputTokens += profile.inputTokens
  target.outputTokens += profile.outputTokens
  target.cacheReadTokens += profile.cacheReadTokens
  target.cacheWriteTokens += profile.cacheWriteTokens
  target.totalTokens += profile.totalTokens
}

/** Project the summed provider usage. */
function tokenProfileOf(counters: TokenCounters): TokenProfile {
  const promptTokens = counters.inputTokens + counters.cacheReadTokens + counters.cacheWriteTokens
  return {
    inputTokens: counters.inputTokens,
    outputTokens: counters.outputTokens,
    cacheReadTokens: counters.cacheReadTokens,
    cacheWriteTokens: counters.cacheWriteTokens,
    totalTokens: counters.totalTokens,
    cacheReadShare: promptTokens === 0 ? 0 : counters.cacheReadTokens / promptTokens,
  }
}

/** Project the summed compaction records. */
function compactionOf(counters: FoldCounters): CompactionProfile {
  return {
    count: counters.compactionCount,
    summaries: counters.compactionSummaries,
    prunes: counters.compactionPrunes,
    shadowedTokenCount: counters.shadowedTokenCount,
  }
}

/** Divide two numbers, returning zero for an empty divisor. */
function meanOf(total: number, count: number): number {
  return count === 0 ? 0 : total / count
}

/** The five-component share view of one surface. */
function shareOf(surface: readonly SurfaceNode[]): ShareProfile {
  const bytes = emptyShareCounts()
  const tokens = emptyShareCounts()
  for (const node of surface) {
    const component = componentOf(node.event)
    bytes[component] += Buffer.byteLength(textOfBlocks(node.message.content), 'utf8')
    tokens[component] += estimateMessage(node.message)
  }
  return buildShareProfile(bytes, tokens)
}

/** Build the five share entries from summed component bytes and tokens. */
function buildShareProfile(
  bytes: Record<ShareComponent, number>,
  tokens: Record<ShareComponent, number>,
): ShareProfile {
  let totalBytes = 0
  let totalTokens = 0
  for (const component of SHARE_COMPONENTS) {
    totalBytes += bytes[component]
    totalTokens += tokens[component]
  }
  const entry = (component: ShareComponent): ShareEntry => ({
    bytes: bytes[component],
    byteShare: totalBytes === 0 ? 0 : bytes[component] / totalBytes,
    tokens: tokens[component],
    tokenShare: totalTokens === 0 ? 0 : tokens[component] / totalTokens,
  })
  return {
    systemPrompt: entry('systemPrompt'),
    runtimeContext: entry('runtimeContext'),
    toolResults: entry('toolResults'),
    skillCatalog: entry('skillCatalog'),
    conversation: entry('conversation'),
  }
}

/** Classify one surface event into the component partition. */
function componentOf(event: SurfaceEvent): ShareComponent {
  if (event.type === 'system/message') return 'systemPrompt'
  if (event.type === 'tool/result') return 'toolResults'
  if (event.type === 'user/message') {
    const source = recordedSource(event.data)
    if (source.kind === 'runtime-context') return 'runtimeContext'
    if (source.kind === 'skill-catalog') return 'skillCatalog'
  }
  return 'conversation'
}

/** Exact UTF-8 bytes of every text block in a surface. */
function surfaceTextBytes(nodes: readonly SurfaceNode[]): number {
  let bytes = 0
  for (const node of nodes) bytes += Buffer.byteLength(textOfBlocks(node.message.content), 'utf8')
  return bytes
}

/** Concatenate a message's text blocks; reasoning and tool-call blocks carry no message text. */
function textOfBlocks(blocks: readonly ContentBlock[]): string {
  let text = ''
  for (const block of blocks) {
    if (block.type === 'text') text += block.text
  }
  return text
}

/**
 * Apply one event's surface operation, mirroring the canonical fold: `append`
 * pushes and a `replace` splices the cited nodes before inserting the new one.
 * A replacement whose cited nodes are outside the analyzed window (a child-only
 * slice) appends instead, so the fold never drops a surviving node.
 * @param surface - current surface nodes, in request order.
 * @param event - the next durable event.
 * @returns the next surface.
 */
function applySurface(surface: SurfaceNode[], event: SessionEvent): SurfaceNode[] {
  const node = toSurfaceNode(event)
  if (node === undefined) return surface
  const op = node.event.surfaceOp
  if (op === 'append') {
    surface.push(node)
    return surface
  }
  const start = surface.findIndex(candidate => candidate.event.seq === op.startSeq)
  const end = surface.findIndex(candidate => candidate.event.seq === op.endSeq)
  if (start === -1 || end < start) {
    surface.push(node)
    return surface
  }
  surface.splice(start, end - start + 1, node)
  return surface
}

/** Project one surface event to its message, or ignore a log-only event. */
function toSurfaceNode(event: SessionEvent): SurfaceNode | undefined {
  switch (event.type) {
    case 'system/message':
      return { event, message: event.data.message }
    case 'developer/message':
      return { event, message: event.data.message }
    case 'user/message':
      return { event, message: event.data }
    case 'assistant/message':
      return { event, message: event.data.message }
    case 'tool/result':
      return { event, message: event.data.message }
    default:
      // SessionEventMap is merge-extensible; a producer-added log-only event has no surface position.
      return undefined
  }
}

