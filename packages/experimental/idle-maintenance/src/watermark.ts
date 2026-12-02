/**
 * The free change check: what the persistence listing reports per Session, and
 * how a pass measures the material a Session gained since the last one.
 * @module @deepseek-ai/dsh-idle-maintenance/watermark
 */

import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import type { WatermarkSession } from './types.ts'

/** Material a pass found past the watermark. */
export interface MeasuredMaterial {
  /** Events the backend could count exactly. */
  readonly events: number
  /** Whether a Session changed while the backend reported no exact event count. */
  readonly unmeasured: boolean
}

/**
 * Read the stored material of every Session the child's default selection
 * covers.
 *
 * Two kinds of entry are excluded. A subagent child Session is excluded because
 * the scan child excludes them, so a child-only append is not material this pass
 * could act on. A Session the backend reports as created but not yet stored —
 * no event count and no location, only its in-process change token — is excluded
 * because the child, a separate process, cannot read it; its events count once
 * the backend stores them. The listing is the whole cost of this check: it
 * carries a change token and, when the backend can supply one cheaply, an exact
 * event count.
 *
 * @param snapshots - the persistence listing.
 * @returns stored material per Session id.
 */
export function materialOf(snapshots: readonly SessionPersistenceSnapshot[]): Map<string, WatermarkSession> {
  const material = new Map<string, WatermarkSession>()
  for (const snapshot of snapshots) {
    if (snapshot.header.origin === 'subagent') continue
    if (snapshot.eventCount === undefined && snapshot.location === undefined) continue
    material.set(String(snapshot.header.id), {
      eventCount: snapshot.eventCount ?? null,
      revision: String(snapshot.revision),
    })
  }
  return material
}

/**
 * Measure the material a Session gained since the watermark.
 *
 * A Session absent from the watermark is new, so all of its counted events are
 * material. An existing Session contributes only when its change token moved;
 * its exact delta needs an event count on both sides. When either side has no
 * count the change is real but unmeasurable, and the result reports
 * {@link MeasuredMaterial.unmeasured} instead of a number, so the pass can
 * decide the floor from what it actually knows.
 *
 * @param previous - stored material from the last successful pass.
 * @param current - stored material now.
 * @returns counted events plus whether any change stayed uncounted.
 */
export function measureNewMaterial(
  previous: Readonly<Record<string, WatermarkSession>>,
  current: ReadonlyMap<string, WatermarkSession>,
): MeasuredMaterial {
  let events = 0
  let unmeasured = false
  for (const [id, entry] of current) {
    const before = previous[id]
    if (before === undefined) {
      if (entry.eventCount === null) unmeasured = true
      else events += entry.eventCount
      continue
    }
    if (before.revision === entry.revision) continue
    if (entry.eventCount === null || before.eventCount === null) unmeasured = true
    else events += Math.max(entry.eventCount - before.eventCount, 0)
  }
  return { events, unmeasured }
}
