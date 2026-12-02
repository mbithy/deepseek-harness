/**
 * Environment recording and diffing for a recall: the project root, the command
 * shapes the candidate was derived from, and the tool versions the derivation
 * recorded compared against the current environment.
 * @module @deepseek-ai/dsh-candidate-store/environment
 */

import type { CandidateEnvironment, CurrentEnvironment, EnvironmentAspect, EnvironmentDiff } from './types.ts'

/** Whether two command-shape lists are equal position by position. */
function sameCommandShapes(recorded: readonly string[], current: readonly string[]): boolean {
  return recorded.length === current.length && recorded.every((shape, index) => shape === current[index])
}

/** The union of tool names either side names, sorted, as diff entries. */
function toolVersionDiff(
  recorded: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): EnvironmentDiff['toolVersions'] {
  const names = [...new Set([...Object.keys(recorded), ...Object.keys(current)])].sort()
  return names.map(name => ({
    name,
    recorded: recorded[name] ?? null,
    current: current[name] ?? null,
  }))
}

/**
 * Diff the environment recorded for a candidate against the current one.
 *
 * A tool version the candidate recorded but the current environment no longer
 * carries is a change, because the artifact assumed it. A version the candidate
 * never recorded is not: the current map adds information the recording lacked
 * rather than showing that anything drifted.
 *
 * @param recorded - environment captured when the candidate was proposed.
 * @param current - environment observed for the recall.
 * @returns the diff and the names of the aspects that changed.
 */
export function diffEnvironment(recorded: CandidateEnvironment, current: CurrentEnvironment): EnvironmentDiff {
  const versions = toolVersionDiff(recorded.toolVersions, current.toolVersions)
  const changed: EnvironmentAspect[] = []
  if (recorded.projectRoot !== current.projectRoot) changed.push('projectRoot')
  if (!sameCommandShapes(recorded.commandShapes, current.commandShapes)) changed.push('commandShapes')
  const versionsChanged = versions.some(entry => entry.recorded !== null && entry.recorded !== entry.current)
  if (versionsChanged) changed.push('toolVersions')
  return {
    projectRoot: { recorded: recorded.projectRoot, current: current.projectRoot },
    commandShapes: { recorded: [...recorded.commandShapes], current: [...current.commandShapes] },
    toolVersions: versions,
    changed,
  }
}

/** Describe one project-root aspect for the brief. */
function describeProjectRoot(diff: EnvironmentDiff): string {
  if (diff.projectRoot.current === null) return 'the recorded project root no longer resolves'
  if (diff.projectRoot.current !== diff.projectRoot.recorded) return `the project root moved to ${diff.projectRoot.current}`
  return 'the project root is unchanged'
}

/** Describe the command-shape aspect for the brief. */
function describeCommandShapes(diff: EnvironmentDiff): string {
  const recorded = diff.commandShapes.recorded
  const current = diff.commandShapes.current
  if (sameCommandShapes(recorded, current)) return 'the command shapes are unchanged'
  return `the command shapes changed from ${String(recorded.length)} to ${String(current.length)}`
}

/** Describe the tool-version aspect for the brief. */
function describeToolVersions(diff: EnvironmentDiff): string {
  const drifted = diff.toolVersions.filter(entry => entry.recorded !== null && entry.recorded !== entry.current)
  if (drifted.length === 0) return 'the recorded tool versions are unchanged'
  /* v8 ignore next -- the filter above keeps only entries whose recorded version is non-null, so its fallback never renders */
  return `tool versions changed: ${drifted.map(entry => `${entry.name} ${entry.recorded ?? 'none'} -> ${entry.current ?? 'none'}`).join(', ')}`
}

/**
 * Compose the revalidation brief from an environment diff.
 * @param diff - the diff computed for the recall.
 * @returns one line naming each aspect that changed, and the aspects that did not.
 */
export function describeEnvironmentDiff(diff: EnvironmentDiff): string {
  return `${describeProjectRoot(diff)}; ${describeCommandShapes(diff)}; ${describeToolVersions(diff)}. `
    + 'The candidate re-enters as proposed and needs a new measurement, because a recurrence is not evidence that the artifact still works.'
}
