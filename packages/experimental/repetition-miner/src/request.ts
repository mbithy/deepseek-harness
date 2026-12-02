/**
 * The `user-request` source: the human prompt becomes a comparable request
 * shape, each occurrence is paired with the tool calls that answered it, and
 * near-identical shapes become deterministic clusters. Everything here is a
 * pure function of the recorded events and the accumulated records — no
 * embedding, no model, and no dependence on the order the corpus was mined in.
 *
 * A request shape is the prompt lowercased and whitespace-collapsed, with
 * absolute paths, UUIDs, dates, 8+ hexadecimal tokens, and bare numbers replaced
 * by placeholder tokens, leading fillers and trailing politeness removed, and
 * the result capped at {@link MAX_REQUEST_SHAPE_LENGTH}. Shapes are clustered by
 * token-set Jaccard similarity at {@link REQUEST_SIMILARITY_THRESHOLD}, taking
 * shapes in a canonical order so a cluster depends only on the set of shapes.
 * @module @deepseek-ai/dsh-repetition-miner/request
 */

import { createHash } from 'node:crypto'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { failureRateOf, patternId } from './mine.ts'
import { isShellTool, normaliseArguments } from './normalise.ts'
import { patternScore } from './score.ts'
import type {
  PatternClass,
  PatternEvidence,
  PatternStep,
  RequestHandling,
  RequestPatternRecord,
  RequestRule,
  RequestShapeRecord,
  RequestSolution,
} from './types.ts'

/** Longest request shape retained; a longer prompt keeps only its leading normalised characters. */
export const MAX_REQUEST_SHAPE_LENGTH = 400

/** Token-set Jaccard similarity at which two request shapes share a cluster. */
export const REQUEST_SIMILARITY_THRESHOLD = 0.8

/** Handlings one cluster record lists, most frequent first. */
export const MAX_CLUSTER_SOLUTIONS = 8

/** Occurrence references one accumulated record keeps. */
export const REQUEST_EVIDENCE_LIMIT = 5

/** One whitespace run, collapsed to a single space. */
const WHITESPACE = /\s+/gu

/** Canonical UUID. */
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g

/** ISO-8601 date or date-time; the shape is already lowercased. */
const DATE_PATTERN = /\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?\b/g

/** A hexadecimal token long enough to be a generated id. */
const HEX_PATTERN = /\b[0-9a-f]{8,}\b/g

/** A bare number, masked after dates and hexadecimal ids so each keeps its own token. */
const NUMBER_PATTERN = /\b\d+(?:\.\d+)?\b/g

/** An absolute Windows path, including a drive-relative `C:/` form. */
const WINDOWS_PATH_PATTERN = /\b[a-z]:[\\/][^\s"'<>|?;,]*/g

/** An absolute POSIX path, excluding URL and path interiors already after a word character. */
const POSIX_PATH_PATTERN = /(?<![\w:/])\/(?:[\w.@+-]+\/)*[\w.@+-]+/g

/** A placeholder token or one word; `.` and `/` stay inside a token so a file name is one token. */
const TOKEN_PATTERN = /<[a-z]+>|[a-z0-9][a-z0-9_-]*(?:[./][a-z0-9_-]+)*/g

/** Leading framing that does not change what is asked. */
const LEADING_FILLERS = ['can you', 'could you', 'would you', 'please', 'pls', 'hello', 'hey', 'hi', 'okay', 'ok', 'so', 'now']

/** One leading filler followed by a word boundary, so `ok` never matches `okay`. */
const LEADING_FILLER_PATTERN = new RegExp(`^(?:${LEADING_FILLERS.join('|')})(?!\\w)`, 'u')

/** Trailing politeness that does not change what is asked. */
const TRAILING_POLITENESS = ['thank you', 'thanks', 'please', 'pls', 'thx', 'cheers']

/** Leading whitespace or punctuation. */
const LEADING_PUNCTUATION = /^[\s.!?,;:…-]+/u

/** Trailing whitespace or punctuation. */
const TRAILING_PUNCTUATION = /[\s.!?,;:…]+$/u

/** One `user/message` request paired with the calls that followed it in its turn. */
export interface RequestOccurrence {
  /** Stable id derived from {@link RequestOccurrence.shape}. */
  readonly id: string
  /** Normalised request shape. */
  readonly shape: string
  /** Session holding the occurrence. */
  readonly sessionId: SessionId
  /** Turn holding the occurrence. */
  readonly turn: number
  /** Sequence of the request event. */
  readonly seq: number
  /** Event time in Unix epoch milliseconds. */
  readonly time: number
  /** Tool calls between the request and the end of its turn, in order. */
  readonly steps: readonly PatternStep[]
  /** How the occurrence's turn ended, or undefined when the log records no closer for it. */
  readonly outcome: 'completed' | 'failed' | undefined
}

/** What one Session contributes to a request mining run. */
export interface ObservedRequests {
  /** Occurrences handed to the visitor. */
  readonly requests: number
  /** Highest event sequence in the observed events, or -1 for an empty log. */
  readonly maxSeq: number
  /** Events whose sequence exceeds the watermark the Session was mined from. */
  readonly scanned: number
}

/**
 * Reduce one Session's events to the human requests the caller has not mined yet.
 *
 * A request is a `user/message` whose `source.kind` is `user` and whose text
 * normalises to a non-empty shape. Its solution is every normalised `tool/call`
 * after the request and before the turn closes. An occurrence counts as mined
 * exactly when its request sequence is at or below the watermark, so a turn that
 * a later append extends past the watermark never re-counts a request already
 * recorded, and a request first seen now is visited once with the calls the
 * stored log holds.
 *
 * @param sessionId - the Session the events belong to.
 * @param events - the events to observe, in sequence order.
 * @param cwd - the Session's effective working directory, used to normalise solution arguments.
 * @param watermarkSeq - highest sequence already mined, or -1 for none.
 * @param visit - receives each new occurrence, in turn then request order.
 * @param initialTurn - the turn already open before the first observed event, when a child slice starts inside an inherited turn.
 * @returns how many occurrences were visited, the highest sequence, and how many events were new.
 */
export function observeRequests(
  sessionId: SessionId,
  events: readonly SessionEvent[],
  cwd: string | undefined,
  watermarkSeq: number,
  visit: (occurrence: RequestOccurrence) => void,
  initialTurn?: number,
): ObservedRequests {
  let maxSeq = -1
  let scanned = 0
  let requests = 0
  let turn = initialTurn
  let calls: { seq: number; step: PatternStep }[] = []
  let pending: { seq: number; time: number; turn: number; shape: string; id: string }[] = []
  for (const event of events) {
    /* v8 ignore next -- the reader returns events in sequence order, so each one exceeds the previous maximum */
    if (event.seq > maxSeq) maxSeq = event.seq
    if (event.seq > watermarkSeq) scanned += 1
    switch (event.type) {
      case 'turn/start':
        turn = event.data.turn
        calls = []
        pending = []
        break
      case 'user/message': {
        // A human prompt is claimed into an open turn; one recorded outside it has no turn to pair with.
        if (turn === undefined || event.data.source.kind !== 'user') break
        const text = event.data.content
          .flatMap(block => (block.type === 'text' ? [block.text] : []))
          .join('\n')
        const shape = normaliseRequest(text)
        if (shape === undefined) break
        pending.push({ seq: event.seq, time: event.time, turn, shape, id: requestShapeId(shape) })
        break
      }
      case 'tool/call': {
        const normalised = normaliseArguments(event.data.name, event.data.arguments, cwd)
        if (normalised === undefined) break
        calls.push({ seq: event.seq, step: { name: event.data.name, normalised } })
        break
      }
      case 'turn/end': {
        const outcome = event.data.reason.kind === 'completed' ? 'completed' : 'failed'
        for (const request of pending) {
          if (request.seq <= watermarkSeq) continue
          requests += 1
          visit({
            id: request.id,
            shape: request.shape,
            sessionId,
            turn: request.turn,
            seq: request.seq,
            time: request.time,
            steps: calls.filter(call => call.seq > request.seq).map(call => call.step),
            outcome,
          })
        }
        calls = []
        pending = []
        turn = undefined
        break
      }
      default:
        break
    }
  }
  return { requests, maxSeq, scanned }
}

/**
 * Normalise one human prompt to its comparable shape.
 *
 * The rules, in order: lowercase and collapse whitespace; mask absolute paths;
 * mask UUIDs, dates, 8+ hexadecimal tokens, and bare numbers; strip leading
 * fillers and trailing politeness with their surrounding punctuation; collapse
 * whitespace again; cap the length. A prompt with no token left is not a
 * request shape at all.
 *
 * @param text - the prompt text exactly as recorded.
 * @returns the request shape, or undefined when the prompt carries no token.
 */
export function normaliseRequest(text: string): string | undefined {
  const masked = maskAbsolutePaths(text.replace(WHITESPACE, ' ').trim().toLowerCase())
    .replace(UUID_PATTERN, '<id>')
    .replace(DATE_PATTERN, '<date>')
    .replace(HEX_PATTERN, '<id>')
    .replace(NUMBER_PATTERN, '<num>')
  const stripped = stripTrailingPoliteness(stripLeadingFillers(masked)).replace(WHITESPACE, ' ').trim()
  const shape = truncateShape(stripped)
  return requestTokens(shape).size === 0 ? undefined : shape
}

/** Replace every absolute Windows or POSIX path with the `<path>` token. */
function maskAbsolutePaths(value: string): string {
  return value.replace(WINDOWS_PATH_PATTERN, '<path>').replace(POSIX_PATH_PATTERN, '<path>')
}

/** Remove leading fillers and the punctuation between them. */
function stripLeadingFillers(value: string): string {
  let rest = value
  for (;;) {
    const trimmed = rest.replace(LEADING_PUNCTUATION, '')
    const filler = LEADING_FILLER_PATTERN.exec(trimmed)
    const next = filler === null
      ? trimmed
      : trimmed.slice(filler[0].length).replace(LEADING_PUNCTUATION, '')
    if (next === rest) return rest
    rest = next
  }
}

/** Remove trailing politeness and the punctuation between them. */
function stripTrailingPoliteness(value: string): string {
  let rest = value
  for (;;) {
    const trimmed = rest.replace(TRAILING_PUNCTUATION, '')
    let next = trimmed
    for (const phrase of TRAILING_POLITENESS) {
      if (trimmed === phrase) {
        next = ''
        break
      }
      if (trimmed.endsWith(` ${phrase}`)) {
        next = trimmed.slice(0, -(phrase.length + 1))
        break
      }
    }
    if (next === rest) return rest
    rest = next
  }
}

/** Cap one shape so a pasted document cannot grow a record without bound. */
function truncateShape(value: string): string {
  return value.length <= MAX_REQUEST_SHAPE_LENGTH
    ? value
    : `${value.slice(0, MAX_REQUEST_SHAPE_LENGTH - 1)}…`
}

/**
 * Split one shape into its token set.
 * @param shape - a normalised request shape.
 * @returns the distinct tokens, or an empty set for a shape with no token.
 */
export function requestTokens(shape: string): Set<string> {
  return new Set(shape.match(TOKEN_PATTERN) ?? [])
}

/**
 * Similarity of two token sets: the shared tokens over the tokens either has.
 * @param left - one token set.
 * @param right - the other token set.
 * @returns the Jaccard similarity, from 0 to 1.
 */
export function requestSimilarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let shared = 0
  for (const token of left) if (right.has(token)) shared += 1
  return shared / (left.size + right.size - shared)
}

/**
 * Derive a stable id from one request shape.
 * @param shape - the normalised request shape.
 * @returns `request_` plus the digested shape.
 */
export function requestShapeId(shape: string): string {
  return `request_${createHash('sha1').update(shape).digest('hex').slice(0, 16)}`
}

/**
 * Derive the comparable name sequence of one handling.
 * @param steps - the handling's steps in order.
 * @returns the tool names joined with `>`, empty for no steps.
 */
export function solutionNames(steps: readonly PatternStep[]): string {
  return steps.map(step => step.name).join('>')
}

/** One handling while a run accumulates it. */
export interface RequestSolutionAccumulator {
  /** Identity of the step sequence. */
  readonly id: string
  /** Ordered tool names joined with `>`. */
  readonly names: string
  /** Steps in occurrence order. */
  readonly steps: readonly PatternStep[]
  /** Occurrences recorded for this handling. */
  occurrences: number
}

/** One request shape while a run accumulates it. */
export interface RequestShapeAccumulator {
  /** Stable id derived from the shape. */
  readonly id: string
  /** The normalised request shape. */
  readonly shape: string
  /** Occurrences folded in so far. */
  occurrences: number
  /** Distinct Sessions, in first-seen order. */
  readonly sessions: SessionId[]
  /** Earliest occurrence event time. */
  firstSeen: number
  /** Latest occurrence event time. */
  lastSeen: number
  /** Occurrences whose turn did not complete. */
  failedOccurrences: number
  /** Occurrences whose turn outcome was recorded. */
  attributedOccurrences: number
  /** Up to {@link REQUEST_EVIDENCE_LIMIT} references, sorted by Session then sequence. */
  readonly evidence: PatternEvidence[]
  /** The most frequent handling so far. */
  primary: RequestSolutionAccumulator
  /** Every other handling, keyed by id. */
  readonly alternatives: Map<string, RequestSolutionAccumulator>
  /** Every tool-name sequence seen, so the handling state is derivable. */
  readonly names: Set<string>
}

/** One derived cluster: its stored record and the shapes it was built from. */
export interface RequestCluster {
  /** The stored cluster record. */
  readonly record: RequestPatternRecord
  /** Member request-shape ids, in canonical order. */
  readonly memberIds: readonly string[]
}

/**
 * Create the accumulator for a request shape seen for the first time.
 * @param occurrence - the first occurrence.
 * @returns the accumulator holding that occurrence.
 */
export function createRequestAccumulator(occurrence: RequestOccurrence): RequestShapeAccumulator {
  const names = solutionNames(occurrence.steps)
  return {
    id: occurrence.id,
    shape: occurrence.shape,
    occurrences: 0,
    sessions: [],
    firstSeen: occurrence.time,
    lastSeen: occurrence.time,
    failedOccurrences: 0,
    attributedOccurrences: 0,
    evidence: [],
    primary: { id: patternId(occurrence.steps), names, steps: [...occurrence.steps], occurrences: 0 },
    alternatives: new Map(),
    names: new Set([names]),
  }
}

/**
 * Fold one occurrence into its request shape.
 * @param accumulator - the shape the occurrence belongs to.
 * @param occurrence - the occurrence to fold in.
 */
export function applyRequestOccurrence(accumulator: RequestShapeAccumulator, occurrence: RequestOccurrence): void {
  accumulator.occurrences += 1
  if (!accumulator.sessions.includes(occurrence.sessionId)) accumulator.sessions.push(occurrence.sessionId)
  if (occurrence.time < accumulator.firstSeen) accumulator.firstSeen = occurrence.time
  if (occurrence.time > accumulator.lastSeen) accumulator.lastSeen = occurrence.time
  /* v8 ignore next -- a validated stored log closes every turn, so a mined occurrence carries its outcome */
  if (occurrence.outcome !== undefined) {
    accumulator.attributedOccurrences += 1
    if (occurrence.outcome === 'failed') accumulator.failedOccurrences += 1
  }
  insertEvidence(accumulator.evidence, { sessionId: occurrence.sessionId, seq: occurrence.seq, turn: occurrence.turn })
  addSolution(accumulator, patternId(occurrence.steps), solutionNames(occurrence.steps), occurrence.steps, 1)
}

/** Keep the evidence list sorted and bounded, so it does not depend on mining order. */
function insertEvidence(evidence: PatternEvidence[], entry: PatternEvidence): void {
  evidence.push(entry)
  evidence.sort((left, right) => compareText(String(left.sessionId), String(right.sessionId)) || left.seq - right.seq)
  if (evidence.length > REQUEST_EVIDENCE_LIMIT) evidence.length = REQUEST_EVIDENCE_LIMIT
}

/** The handling state of one shape or cluster: the leading handling and every other one. */
interface SolutionState {
  /** The most frequent handling. */
  primary: RequestSolutionAccumulator
  /** Every other handling, keyed by id. */
  readonly alternatives: Map<string, RequestSolutionAccumulator>
  /** Every tool-name sequence seen. */
  readonly names: Set<string>
}

/** Fold one handling into a solution state, promoting it when it outranks the primary. */
function addSolution(state: SolutionState, id: string, names: string, steps: readonly PatternStep[], amount: number): void {
  if (id === state.primary.id) {
    state.primary.occurrences += amount
    return
  }
  state.names.add(names)
  const existing = state.alternatives.get(id)
  if (existing !== undefined) {
    existing.occurrences += amount
    promoteSolution(state, existing)
    return
  }
  const created: RequestSolutionAccumulator = { id, names, steps: [...steps], occurrences: amount }
  state.alternatives.set(id, created)
  promoteSolution(state, created)
}

/** Swap a more frequent (or equally frequent, lower-id) alternative into the primary slot. */
function promoteSolution(state: SolutionState, candidate: RequestSolutionAccumulator): void {
  const primary = state.primary
  if (candidate.occurrences < primary.occurrences) return
  if (candidate.occurrences === primary.occurrences && compareText(candidate.id, primary.id) >= 0) return
  state.alternatives.set(primary.id, primary)
  state.alternatives.delete(candidate.id)
  state.primary = candidate
}

/**
 * Copy one accumulated shape onto its stored record.
 * @param accumulator - the accumulated shape.
 * @returns the record to store.
 */
export function toRequestShapeRecord(accumulator: RequestShapeAccumulator): RequestShapeRecord {
  const alternatives = [...accumulator.alternatives.values()]
    .toSorted(compareSolutions)
    .map(solution => ({ ...solution, steps: [...solution.steps] }))
  return {
    source: 'user-request',
    id: accumulator.id,
    shape: accumulator.shape,
    occurrences: accumulator.occurrences,
    sessions: [...accumulator.sessions].sort(compareText).map(session => session),
    firstSeen: accumulator.firstSeen,
    lastSeen: accumulator.lastSeen,
    failedOccurrences: accumulator.failedOccurrences,
    attributedOccurrences: accumulator.attributedOccurrences,
    evidence: accumulator.evidence.map(entry => ({ ...entry })),
    handling: handlingOf(accumulator),
    primary: { ...accumulator.primary, steps: [...accumulator.primary.steps] },
    alternatives,
  }
}

/**
 * Copy one stored shape into an accumulator for the next run.
 * @param record - the stored shape record.
 * @returns the accumulator holding its counts and handlings.
 */
export function toRequestAccumulator(record: RequestShapeRecord): RequestShapeAccumulator {
  const alternatives = new Map<string, RequestSolutionAccumulator>()
  for (const solution of record.alternatives) {
    alternatives.set(solution.id, { id: solution.id, names: solution.names, steps: [...solution.steps], occurrences: solution.occurrences })
  }
  const names = new Set([record.primary.names, ...record.alternatives.map(solution => solution.names)])
  return {
    id: record.id,
    shape: record.shape,
    occurrences: record.occurrences,
    sessions: [...record.sessions],
    firstSeen: record.firstSeen,
    lastSeen: record.lastSeen,
    failedOccurrences: record.failedOccurrences,
    attributedOccurrences: record.attributedOccurrences,
    evidence: record.evidence.map(entry => ({ ...entry })),
    primary: {
      id: record.primary.id,
      names: record.primary.names,
      steps: [...record.primary.steps],
      occurrences: record.primary.occurrences,
    },
    alternatives,
    names,
  }
}

/** Derive the handling state of one accumulated shape. */
function handlingOf(accumulator: RequestShapeAccumulator): RequestHandling {
  if (accumulator.alternatives.size === 0) return 'single'
  return accumulator.names.size === 1 ? 'names' : 'variable'
}

/**
 * The class a shape alone suggests, for eviction order before any cluster exists.
 * @param accumulator - the accumulated request shape.
 * @returns the class its dominant handling would earn on its own.
 */
export function provisionalClass(accumulator: RequestShapeAccumulator): PatternClass {
  if (handlingOf(accumulator) === 'variable') return 'note'
  const steps = accumulator.primary.steps
  if (steps.length === 0) return 'note'
  if (steps.every(step => isShellTool(step.name))) return 'script'
  return steps.length === 1 ? 'tool' : 'skill'
}

/**
 * Group request shapes into clusters of near-identical shapes.
 *
 * Shapes are ordered by their sorted token set and then by the shape text, so
 * the result depends only on the set of shapes, never on mining order. Each
 * unassigned shape starts a cluster and absorbs every later unassigned shape
 * whose token-set Jaccard similarity reaches
 * {@link REQUEST_SIMILARITY_THRESHOLD}. The representative is the first member
 * in that canonical order, and its shape id is the cluster id.
 *
 * @param shapes - the accumulated request shapes.
 * @returns one cluster per group, in canonical order.
 */
export function clusterRequests(shapes: readonly RequestShapeRecord[]): RequestCluster[] {
  const ordered = shapes
    .map(shape => ({ shape, tokens: requestTokens(shape.shape), assigned: false }))
    .sort((left, right) => compareText(canonicalKey(left.shape.shape), canonicalKey(right.shape.shape))
      || compareText(left.shape.shape, right.shape.shape))
  const clusters: RequestCluster[] = []
  for (const candidate of ordered) {
    if (candidate.assigned) continue
    candidate.assigned = true
    const members = [candidate.shape]
    for (const other of ordered) {
      if (other.assigned) continue
      if (requestSimilarity(candidate.tokens, other.tokens) < REQUEST_SIMILARITY_THRESHOLD) continue
      other.assigned = true
      members.push(other.shape)
    }
    clusters.push(buildCluster(candidate.shape, members))
  }
  return clusters
}

/** The sorted tokens joined into one string, the canonical order key of a shape. */
function canonicalKey(shape: string): string {
  return [...requestTokens(shape)].sort(compareText).join(' ')
}

/** Build one cluster record from its representative and members. */
function buildCluster(representative: RequestShapeRecord, members: readonly RequestShapeRecord[]): RequestCluster {
  const sessions = new Set<string>()
  const evidence: PatternEvidence[] = []
  const handlings: SolutionState = {
    primary: { ...representative.primary, steps: [...representative.primary.steps], occurrences: 0 },
    alternatives: new Map(),
    names: new Set([representative.primary.names]),
  }
  let occurrences = 0
  let failedOccurrences = 0
  let attributedOccurrences = 0
  let firstSeen = representative.firstSeen
  let lastSeen = representative.lastSeen
  let single = true
  let singleId: string | undefined
  let namesAligned = true
  let names: string | undefined
  let allEmpty = true
  for (const member of members) {
    occurrences += member.occurrences
    for (const session of member.sessions) sessions.add(String(session))
    firstSeen = Math.min(firstSeen, member.firstSeen)
    lastSeen = Math.max(lastSeen, member.lastSeen)
    failedOccurrences += member.failedOccurrences
    attributedOccurrences += member.attributedOccurrences
    for (const entry of member.evidence) evidence.push(entry)
    for (const solution of [member.primary, ...member.alternatives]) {
      addSolution(handlings, solution.id, solution.names, solution.steps, solution.occurrences)
    }
    if (member.handling === 'single') {
      if (singleId === undefined) singleId = member.primary.id
      else if (singleId !== member.primary.id) single = false
      if (member.primary.steps.length > 0) allEmpty = false
    } else {
      single = false
    }
    if (member.handling === 'variable') namesAligned = false
    else if (names === undefined) names = member.primary.names
    else if (names !== member.primary.names) namesAligned = false
  }
  const alternatives = [...handlings.alternatives.values()]
    .toSorted(compareSolutions)
    .slice(0, MAX_CLUSTER_SOLUTIONS - 1)
  const failureRate = failureRateOf(failedOccurrences, attributedOccurrences)
  const classified = classifyCluster(single, allEmpty, namesAligned, representative.primary.steps)
  return {
    record: {
      source: 'user-request',
      id: representative.id,
      key: representative.shape,
      class: classified.class,
      rule: classified.rule,
      occurrences,
      score: patternScore({
        class: classified.class,
        steps: [handlings.primary, ...alternatives].reduce((longest, solution) => Math.max(longest, solution.steps.length), 0),
        occurrences,
        sessions: sessions.size,
        failureRate,
      }),
      sessions: [...sessions].sort(compareText).map(session => SessionId(session)),
      shapes: members.length,
      firstSeen,
      lastSeen,
      failedOccurrences,
      attributedOccurrences,
      ...failureRate === undefined ? {} : { failureRate },
      primary: { ...handlings.primary, steps: [...handlings.primary.steps] },
      alternatives: alternatives.map(solution => ({ ...solution, steps: [...solution.steps] })),
      evidence: evidence
        .sort((left, right) => compareText(String(left.sessionId), String(right.sessionId)) || left.seq - right.seq)
        .slice(0, REQUEST_EVIDENCE_LIMIT)
        .map(entry => ({ ...entry })),
    },
    memberIds: members.map(member => member.id),
  }
}

/**
 * Select the artifact a cluster's handling agreement supports.
 * @param single - every occurrence had the same exact handling.
 * @param allEmpty - every occurrence's turn ran no tool call.
 * @param namesAligned - every occurrence shared one tool-name sequence.
 * @param steps - the representative handling's steps.
 * @returns the class and the rule that fired.
 */
export function classifyCluster(
  single: boolean,
  allEmpty: boolean,
  namesAligned: boolean,
  steps: readonly PatternStep[],
): { class: PatternClass; rule: RequestRule } {
  if (single && allEmpty) return { class: 'note', rule: 'no-handling' }
  if (single) {
    if (steps.every(step => isShellTool(step.name))) return { class: 'script', rule: 'fixed-command' }
    return steps.length === 1
      ? { class: 'tool', rule: 'fixed-tool' }
      : { class: 'skill', rule: 'stable-handling' }
  }
  return namesAligned
    ? { class: 'skill', rule: 'stable-handling' }
    : { class: 'note', rule: 'variable-handling' }
}

/**
 * Order two strings by code unit, so ordering never depends on the host locale.
 * @param left - one string.
 * @param right - the other string.
 * @returns negative, zero, or positive as `left` sorts before, with, or after `right`.
 */
function compareText(left: string, right: string): number {
  if (left < right) return -1
  return left > right ? 1 : 0
}

/** Order handlings by frequency, then identity. */
function compareSolutions(left: RequestSolution, right: RequestSolution): number {
  return right.occurrences - left.occurrences || compareText(left.id, right.id)
}

/**
 * Order request shapes for eviction: the least cluster-worthy first.
 * @param left - one accumulated shape.
 * @param right - the other accumulated shape.
 * @returns the comparison the table cap sorts by.
 */
export function compareShapeEviction(left: RequestShapeAccumulator, right: RequestShapeAccumulator): number {
  const leftClass = provisionalClass(left)
  const rightClass = provisionalClass(right)
  return ranking(leftClass) - ranking(rightClass)
    || scoreOf(left, leftClass) - scoreOf(right, rightClass)
    || compareText(left.id, right.id)
}

/**
 * Order request shapes for eviction by recency.
 * @param left - one accumulated shape.
 * @param right - the other accumulated shape.
 * @returns the comparison for `pruneLowestScore: false`.
 */
export function compareShapeRecency(left: RequestShapeAccumulator, right: RequestShapeAccumulator): number {
  return left.lastSeen - right.lastSeen || compareText(left.id, right.id)
}

/** Whether a class is kept longer at the cap. */
function ranking(klass: PatternClass): number {
  return klass === 'note' ? 0 : 1
}

/** The payoff a shape alone would earn, used only to order eviction. */
function scoreOf(accumulator: RequestShapeAccumulator, klass: PatternClass): number {
  return patternScore({
    class: klass,
    steps: accumulator.primary.steps.length,
    occurrences: accumulator.occurrences,
    sessions: accumulator.sessions.length,
    failureRate: failureRateOf(accumulator.failedOccurrences, accumulator.attributedOccurrences),
  })
}

