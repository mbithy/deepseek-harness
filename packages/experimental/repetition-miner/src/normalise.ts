/**
 * Argument normalisation for the repetition miner. Normalisation is
 * deliberately conservative: it replaces only values that cannot distinguish
 * one procedure from another — the Session's own workspace path, timestamps,
 * and generated ids — and reduces a shell command to its command shape.
 * Argument positions are preserved, never sorted, because order is part of a
 * sequence.
 * @module @deepseek-ai/dsh-repetition-miner/normalise
 */

/** Longest normalised value retained; a longer value keeps only its distinguishing prefix. */
export const MAX_NORMALISED_LENGTH = 200

/** Tool names whose arguments carry one shell command; a persisted variant shares its family. */
const SHELL_TOOL = /^(?:bash|pwsh)(?:_|$)/

/** Marker wrapping a masked workspace path so later replacements cannot touch it. */
const MASK_PREFIX = '\u0001'

/** Restores one masked workspace path; the number indexes the path replacements of one string. */
const MASK_PATTERN = /\u0001(\d+)\u0001/g

/** Canonical UUID. */
const UUID_PATTERN = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g

/** ISO-8601 date or date-time. */
const ISO_PATTERN = /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g

/** A hexadecimal token long enough to be a generated id. */
const HEX_PATTERN = /\b[0-9a-fA-F]{8,}\b/g

/** Shell tokens that carry command structure rather than an argument value. */
const SHELL_OPERATORS = new Set(['|', '||', '&&', ';', '>', '>>', '<'])

/** A leading preference assignment: it prepares the shell, it is not the work a pattern should remember. */
const SETUP_PREFERENCE = /^\s*\$(?:ErrorActionPreference|ProgressPreference)\s*=\s*(?:'[^']*'|"[^"]*"|[^\s;]+)\s*(?:;|&&|\r?\n|$)/i

/** A leading directory change, with an optional switch and an optional operand. */
const SETUP_LOCATION = /^\s*(?:Set-Location|Push-Location|cd)\b(?:\s+-[A-Z]+)?\s*(?:'[^']*'|"[^"]*"|[^\s;&]+)?\s*(?:;|&&|\r?\n|$)/i

/** A leading `cmd` wrapper; only the command it runs is part of the shape. */
const SETUP_CMD = /^\s*cmd(?:\.exe)?\s+(?:\/[ds]\s+)*\/c\b\s*/i

/** A shell flag with no inline value. */
const SHELL_FLAG = /^-{1,2}[A-Za-z][\w-]*$/

/** A shell flag with an inline value; only the flag name is part of the shape. */
const SHELL_FLAG_WITH_VALUE = /^(-{1,2}[A-Za-z][\w-]*)=/

/** A bare word that can be a subcommand rather than an argument value. */
const BARE_WORD = /^[A-Za-z][A-Za-z0-9_.:@+-]*$/

/** How many leading bare words after a command count as its subcommands. */
const MAX_SUBCOMMANDS = 2

/** One whitespace-separated shell token. */
interface ShellToken {
  /** Token text with quotes removed. */
  readonly text: string
  /** Whether any part of the token was quoted, which makes it an argument value. */
  readonly quoted: boolean
}

/**
 * Whether a tool name belongs to the shell family whose arguments are commands.
 * @param name - recorded tool name.
 * @returns true for `bash`, `pwsh`, and their persisted variants.
 */
export function isShellTool(name: string): boolean {
  return SHELL_TOOL.test(name)
}

/**
 * Normalise one argument string to its pattern identity.
 *
 * Valid JSON keeps object key order and every argument position; each string
 * value is normalised on its own. A shell tool's command becomes its command
 * shape, after recognised shell setup is stripped. Text that is not JSON cannot
 * be reduced, so its raw form (capped) is the identity.
 *
 * @param name - recorded tool name.
 * @param argumentsText - raw `arguments` string exactly as recorded.
 * @param cwd - the Session's effective working directory, if it has one.
 * @returns the normalised identity used in pattern steps, or undefined when a shell command carries no program.
 */
export function normaliseArguments(name: string, argumentsText: string, cwd: string | undefined): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsText)
  } catch {
    // Not JSON: the recorded text is the only identity it has, and the cap keeps one pattern bounded.
    return truncate(argumentsText)
  }
  if (isShellTool(name)) {
    const command = commandOf(parsed)
    if (command !== undefined) {
      const shape = commandShape(command, cwd)
      return shape.length === 0 ? undefined : truncate(shape)
    }
  }
  return truncate(JSON.stringify(parsed, (_key, value: unknown) => (
    typeof value === 'string' ? normaliseString(value, cwd) : value
  )))
}

/**
 * Read the shell command out of parsed arguments.
 * @param parsed - parsed `arguments` value.
 * @returns the command string, or undefined when the call carries none.
 */
function commandOf(parsed: unknown): string | undefined {
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const command: unknown = (parsed as { command?: unknown }).command
  return typeof command === 'string' ? command : undefined
}

/**
 * Strip recognised shell setup from the front of a command: preference
 * assignments, directory changes, and a leading `cmd /c` wrapper. Setup
 * prepares the shell; recording it as the program would say nothing about what
 * ran.
 *
 * @param command - the recorded command text.
 * @returns the command with every leading setup segment removed.
 */
export function stripSetupSegments(command: string): string {
  let rest = command
  for (;;) {
    const before = rest
    rest = rest
      .replace(SETUP_CMD, '')
      .replace(SETUP_PREFERENCE, '')
      .replace(SETUP_LOCATION, '')
    if (rest === before) return rest
  }
}

/**
 * Reduce one shell command to its command shape: the program, up to two leading
 * subcommands per command, and every flag. Argument values, quoted text, and
 * paths are dropped; pipe and redirect operators are kept because they carry
 * structure. Recognised setup is stripped first, and a command whose first
 * token is a variable reference records no program at all.
 * @param command - the recorded command text.
 * @param cwd - the Session's effective working directory, if it has one.
 * @returns the command shape as space-separated tokens, or the empty string when no program remains.
 */
export function commandShape(command: string, cwd: string | undefined): string {
  const tokens = tokenizeCommand(normaliseString(stripSetupSegments(command), cwd))
  const [program, ...rest] = tokens
  if (program === undefined || program.text.startsWith('$')) return ''
  const shape: string[] = [program.text]
  let subcommands = 0
  for (const token of rest) {
    if (SHELL_OPERATORS.has(token.text)) {
      shape.push(token.text)
      subcommands = 0
      continue
    }
    if (SHELL_FLAG.test(token.text)) {
      shape.push(token.text)
      continue
    }
    const inlineFlag = SHELL_FLAG_WITH_VALUE.exec(token.text)?.[1]
    if (inlineFlag !== undefined) {
      shape.push(inlineFlag)
      continue
    }
    if (token.quoted || isPathLike(token.text)) continue
    if (subcommands < MAX_SUBCOMMANDS && BARE_WORD.test(token.text)) {
      shape.push(token.text)
      subcommands += 1
    }
  }
  return shape.join(' ')
}

/** Split a command into tokens, keeping quote context so quoted values can be dropped. */
function tokenizeCommand(command: string): ShellToken[] {
  const tokens: ShellToken[] = []
  let text = ''
  let quoted = false
  let started = false
  for (let index = 0; index < command.length; index += 1) {
    /* v8 ignore next -- the loop index stays below the command length, so the character is always present */
    const char = command[index] ?? ''
    if (char === '"' || char === "'") {
      quoted = true
      started = true
      const close = command.indexOf(char, index + 1)
      if (close === -1) {
        text += command.slice(index + 1)
        break
      }
      text += command.slice(index + 1, close)
      index = close
      continue
    }
    if (/\s/u.test(char)) {
      if (started) {
        tokens.push({ text, quoted })
        text = ''
        quoted = false
        started = false
      }
      continue
    }
    started = true
    text += char
  }
  if (started) tokens.push({ text, quoted })
  return tokens
}

/** Whether one token is a path rather than a subcommand. */
function isPathLike(token: string): boolean {
  return token.includes('/') || token.includes('\\')
}

/**
 * Normalise one string value: ids and timestamps become `<id>`, and an absolute
 * path under the Session workspace becomes `<workspace>/<basename>`.
 * @param value - the raw string.
 * @param cwd - the Session's effective working directory, if it has one.
 * @returns the normalised string, capped at {@link MAX_NORMALISED_LENGTH}.
 */
export function normaliseString(value: string, cwd: string | undefined): string {
  const guarded = cwd === undefined ? { masked: value, replacements: [] } : maskWorkspacePaths(value, cwd)
  const identified = guarded.masked
    .replace(UUID_PATTERN, '<id>')
    .replace(ISO_PATTERN, '<id>')
    .replace(HEX_PATTERN, '<id>')
  return truncate(restoreWorkspacePaths(identified, guarded.replacements))
}

/** Replace workspace paths with placeholders, collecting what each placeholder stands for. */
function maskWorkspacePaths(value: string, cwd: string): { masked: string; replacements: string[] } {
  const root = cwd.replace(/[\\/]+$/u, '')
  if (root.length === 0) return { masked: value, replacements: [] }
  // A Windows workspace is compared without case because the filesystem is; a POSIX one is compared exactly.
  const flags = root.includes('\\') || /^[A-Za-z]:/u.test(root) ? 'gi' : 'g'
  const pattern = new RegExp(`${escapeRegExp(root)}(?:[\\\\/][^\\s"',;<>|]*)?`, flags)
  const replacements: string[] = []
  const masked = value.replace(pattern, (match) => {
    const name = basenameOf(match.slice(root.length))
    replacements.push(name.length === 0 ? '<workspace>' : `<workspace>/${name}`)
    return `${MASK_PREFIX}${String(replacements.length - 1)}${MASK_PREFIX}`
  })
  return { masked, replacements }
}

/** Put the `<workspace>/…` form back after id replacement. */
function restoreWorkspacePaths(value: string, replacements: readonly string[]): string {
  return value.replace(MASK_PATTERN, (match, index: string) => replacements[Number(index)] ?? match)
}

/** Last segment of a path, for the `<workspace>/<basename>` form. */
function basenameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/u, '')
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return index === -1 ? trimmed : trimmed.slice(index + 1)
}

/** Escape one literal string for a regular expression. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/** Cap one normalised value so a single recorded argument cannot grow a pattern without bound. */
function truncate(value: string): string {
  return value.length <= MAX_NORMALISED_LENGTH
    ? value
    : `${value.slice(0, MAX_NORMALISED_LENGTH - 1)}…`
}
