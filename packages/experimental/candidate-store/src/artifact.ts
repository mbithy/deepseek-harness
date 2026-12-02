/**
 * On-disk artifact forms: the draft body, its evidence file, and the
 * `skill-filesystem` bundle form written on activation. The store never authors
 * content; these helpers only serialize what a caller supplied.
 * @module @deepseek-ai/dsh-candidate-store/artifact
 */

import { stringify } from 'yaml'
import type { CandidateClass, CandidateEnvironment, CandidateEvidence, CandidateRecord } from './types.ts'

/** Draft body file name inside one candidate directory. */
export const BODY_FILE = 'body.md'

/** Evidence file name inside one candidate directory. */
export const EVIDENCE_FILE = 'evidence.json'

/** Skill file name inside one active skills-directory bundle. */
export const SKILL_FILE = 'SKILL.md'

/** One evidence file's content. */
export interface EvidenceFile {
  /** Unix epoch milliseconds the candidate was proposed. */
  readonly proposedAt: number
  /** Pattern id the candidate was induced from, when supplied. */
  readonly patternId?: string | undefined
  /** Artifact-ladder class recorded at proposal. */
  readonly klass: CandidateClass
  /** Skill name. */
  readonly name: string
  /** Absolute project root. */
  readonly projectRoot: string
  /** Environment captured at proposal. */
  readonly environment: CandidateEnvironment
  /** Evidence behind the proposal. */
  readonly evidence: CandidateEvidence
}

/**
 * Append the one trailing newline every stored text file ends with.
 * @param text - the file content, with or without trailing newlines.
 * @returns the content ending in exactly one newline.
 */
export function withTrailingNewline(text: string): string {
  return `${text.replace(/\n+$/u, '')}\n`
}

/**
 * Render the active `SKILL.md` for a candidate: YAML frontmatter with `name`,
 * `description`, and an optional `whenToUse`, then the body.
 * @param record - the candidate being activated.
 * @param body - the draft body to publish.
 * @returns the complete skill file content.
 */
export function skillFileContent(record: CandidateRecord, body: string): string {
  const frontmatter = stringify({
    name: record.name,
    description: record.description,
    ...record.whenToUse === undefined ? {} : { whenToUse: record.whenToUse },
  })
  return `---\n${frontmatter}---\n\n${body.trim()}\n`
}

/**
 * Render one candidate's `evidence.json`.
 * @param file - proposal record, environment, and evidence.
 * @returns the serialized evidence document, ending in one newline.
 */
export function evidenceFileContent(file: EvidenceFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}

/**
 * The root-relative path of one candidate's draft body.
 * @param id - candidate id.
 * @returns `<id>/body.md`, always with forward slashes.
 */
export function bodyPathOf(id: string): string {
  return `${id}/${BODY_FILE}`
}

/**
 * The root-relative directory of one active skill bundle.
 * @param name - skill name.
 * @returns `<name>/SKILL.md`, always with forward slashes.
 */
export function skillPathOf(name: string): string {
  return `${name}/${SKILL_FILE}`
}
