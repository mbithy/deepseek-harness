/**
 * Pure extraction of repeated tool-call sequences from one Session's durable
 * events: per-turn n-gram windows, each with its normalised step identity and
 * the artifact class its step composition selects.
 * @module @deepseek-ai/dsh-repetition-miner/mine
 */

import { createHash } from 'node:crypto'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { isShellTool, normaliseArguments } from './normalise.ts'
import type { PatternClass, PatternStep, ToolSequenceRule } from './types.ts'

/** Shortest window mined; a one-step window is a repeated single call, not a sequence. */
export const MIN_GRAM = 1

/** Longest window mined from one turn. */
export const MAX_GRAM = 5

/** One `tool/call` reduced to the step it contributes to a pattern. */
export interface MinedCall {
  /** Event sequence of the call. */
  readonly seq: number
  /** Turn holding the call. */
  readonly turn: number
  /** Event time in Unix epoch milliseconds. */
  readonly time: number
  /** Normalised step identity. */
  readonly step: PatternStep
}

/** One occurrence of a repeated sequence whose last call the caller has not mined yet. */
export interface MinedWindow {
  /** Stable id derived from the step sequence. */
  readonly id: string
  /** Steps in occurrence order. */
  readonly steps: readonly PatternStep[]
  /** Artifact class selected by the step composition. */
  readonly class: PatternClass
  /** The rule that selected the class. */
  readonly rule: ToolSequenceRule
  /** `rules` when shell and non-shell steps mix. */
  readonly ambiguity?: 'rules'
  /** Session holding the occurrence. */
  readonly sessionId: SessionId
  /** Turn holding the occurrence. */
  readonly turn: number
  /** Sequence of the occurrence's last call. */
  readonly seq: number
  /** Event time of the occurrence's first call. */
  readonly firstTime: number
  /** Event time of the occurrence's last call. */
  readonly lastTime: number
  /** How the occurrence's turn ended, or undefined when the log records no closer for it. */
  readonly outcome: 'completed' | 'failed' | undefined
}

/** What one Session contributes to a mining run. */
export interface ObservedSession {
  /** Windows handed to the visitor, in turn then start-offset then length order. */
  readonly windows: number
  /** Highest event sequence in the observed events, or -1 for an empty log. */
  readonly maxSeq: number
  /** Events whose sequence exceeds the watermark the Session was mined from. */
  readonly scanned: number
}

/**
 * Reduce one Session's events to the windows the caller has not mined yet.
 *
 * Windows are contiguous runs of `tool/call` events inside one turn, for every
 * length from {@link MIN_GRAM} to {@link MAX_GRAM}. A window counts as mined
 * exactly when its last call's sequence is at or below the watermark, so mining
 * a Session in pieces neither loses a window that spans the cut nor counts one
 * twice.
 *
 * Each window is handed to `visit` as soon as it is derived and is not retained,
 * so a Session that produces tens of thousands of windows costs the caller one
 * occurrence at a time rather than one array of every occurrence.
 *
 * @param sessionId - the Session the events belong to.
 * @param events - the events to observe, in seq order.
 * @param cwd - the Session's effective working directory, if it has one.
 * @param watermarkSeq - highest sequence already mined, or -1 for none.
 * @param visit - receives each new window, in visit order; its return value is ignored.
 * @returns how many windows were visited, the highest sequence, and how many events were new.
 */
export function observeSession(
  sessionId: SessionId,
  events: readonly SessionEvent[],
  cwd: string | undefined,
  watermarkSeq: number,
  visit: (window: MinedWindow) => void,
): ObservedSession {
  const outcomes = new Map<number, 'completed' | 'failed'>()
  const calls: MinedCall[] = []
  let maxSeq = -1
  let scanned = 0
  for (const event of events) {
    /* v8 ignore next -- the reader returns events in sequence order, so each one exceeds the previous maximum */
    if (event.seq > maxSeq) maxSeq = event.seq
    if (event.seq > watermarkSeq) scanned += 1
    if (event.type === 'turn/end') {
      outcomes.set(event.data.turn, event.data.reason.kind === 'completed' ? 'completed' : 'failed')
    } else if (event.type === 'tool/call') {
      const normalised = normaliseArguments(event.data.name, event.data.arguments, cwd)
      // A shell command that is only setup names no program, so it contributes no step and no window.
      if (normalised === undefined) continue
      calls.push({
        seq: event.seq,
        turn: event.data.turn,
        time: event.time,
        step: { name: event.data.name, normalised },
      })
    }
  }

  let windows = 0
  for (const group of groupByTurn(calls)) {
    for (let size = MIN_GRAM; size <= MAX_GRAM; size += 1) {
      for (let start = 0; start + size <= group.length; start += 1) {
        const stepCalls = group.slice(start, start + size)
        const first = stepCalls[0]
        const last = stepCalls.at(-1)
        if (first === undefined || last === undefined || last.seq <= watermarkSeq) continue
        const steps = stepCalls.map(call => call.step)
        windows += 1
        visit({
          id: patternId(steps),
          steps,
          ...classification(steps),
          sessionId,
          turn: last.turn,
          seq: last.seq,
          firstTime: first.time,
          lastTime: last.time,
          outcome: outcomes.get(last.turn),
        })
      }
    }
  }
  return { windows, maxSeq, scanned }
}

/** Group calls by turn, keeping call order and first-seen turn order. */
function groupByTurn(calls: readonly MinedCall[]): MinedCall[][] {
  const groups = new Map<number, MinedCall[]>()
  for (const call of calls) {
    const group = groups.get(call.turn)
    if (group === undefined) {
      groups.set(call.turn, [call])
    } else {
      group.push(call)
    }
  }
  return [...groups.values()]
}

/**
 * Classify one step sequence by its composition.
 *
 * A one-step window is a `note`: there is no sequence to capture. A window
 * whose every step is a shell call is a `script`, because a command sequence is
 * deterministic. A window with any non-shell step is a `skill`, because the
 * ordering is stable while the content varies; a mix of shell and non-shell
 * steps is exactly the ambiguous case, so it is classified by that documented
 * tie-break and marked `rules`.
 *
 * @param steps - the window's steps in order.
 * @returns the class, the firing rule, and the ambiguity marker when the tie-break decided.
 */
export function classification(
  steps: readonly PatternStep[],
): { class: PatternClass; rule: ToolSequenceRule; ambiguity?: 'rules' } {
  if (steps.length < 2) return { class: 'note', rule: 'single-step' }
  const shellSteps = steps.filter(step => isShellTool(step.name)).length
  if (shellSteps === steps.length) return { class: 'script', rule: 'all-shell' }
  return shellSteps === 0
    ? { class: 'skill', rule: 'judgement-step' }
    : { class: 'skill', rule: 'judgement-step', ambiguity: 'rules' }
}

/** Separates the tool name from its normalised arguments inside one step. */
const STEP_SEPARATOR = '\u0000'

/** Separates one step from the next inside a step sequence. */
const SEQUENCE_SEPARATOR = '\u0001'

/**
 * Derive the ids of every strict prefix of one step sequence.
 *
 * A window that is a prefix of a longer recorded window carries no information
 * the longer one lacks, so the longer window is the only one worth storing.
 *
 * @param steps - the window's steps in order.
 * @returns the id of each shorter prefix, shortest first.
 */
export function prefixPatternIds(steps: readonly PatternStep[]): string[] {
  const ids: string[] = []
  for (let length = 1; length < steps.length; length += 1) ids.push(patternId(steps.slice(0, length)))
  return ids
}

/**
 * Derive a pattern's failure fraction.
 *
 * Only an occurrence whose turn outcome was recorded can be attributed, so a
 * pattern with no attributed occurrence has no fraction at all rather than a
 * zero that would claim it never failed.
 *
 * @param failedOccurrences - occurrences whose turn ended with a reason other than `completed`.
 * @param attributedOccurrences - occurrences whose turn outcome was recorded.
 * @returns the fraction, or undefined when nothing was attributable.
 */
export function failureRateOf(failedOccurrences: number, attributedOccurrences: number): number | undefined {
  return attributedOccurrences === 0 ? undefined : failedOccurrences / attributedOccurrences
}

/**
 * Render one step sequence for humans.
 * @param steps - the window's steps in order.
 * @returns `name(normalised)` per step, joined by ` > `.
 */
export function readableKey(steps: readonly PatternStep[]): string {
  return steps.map(step => `${step.name}(${step.normalised})`).join(' > ')
}

/**
 * Derive a stable pattern id from one step sequence.
 *
 * The id covers the exact identity of the sequence — every tool name and
 * normalised argument string, in position — so the same sequence always lands on
 * the same record. It is hashed step by step rather than over a joined identity
 * string, because a window is derived for every occurrence and the joined form
 * would be built and discarded once per occurrence.
 *
 * @param steps - the window's steps in order.
 * @returns the id stored beside the pattern.
 */
export function patternId(steps: readonly PatternStep[]): string {
  const hash = createHash('sha1')
  steps.forEach((step, index) => {
    if (index > 0) hash.update(SEQUENCE_SEPARATOR)
    hash.update(step.name).update(STEP_SEPARATOR).update(step.normalised)
  })
  return `pattern_${hash.digest('hex').slice(0, 16)}`
}
