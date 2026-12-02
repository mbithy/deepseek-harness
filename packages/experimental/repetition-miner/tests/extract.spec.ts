/**
 * Pure extraction rules: conservative argument normalisation, the command
 * shape, classification by step composition, the failure-fraction rule, and
 * the watermark cut that makes incremental mining exact.
 */

import { describe, expect, it } from 'vitest'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import {
  classification,
  failureRateOf,
  MIN_GRAM,
  observeSession,
} from '../src/mine.ts'
import type { MinedWindow } from '../src/mine.ts'
import { MAX_NORMALISED_LENGTH, commandShape, normaliseArguments, normaliseString } from '../src/normalise.ts'
import type { PatternStep } from '../src/types.ts'
import { readCall, sessionEvents, shellCall, SHELL_SEQUENCE } from './support.ts'

/** The workspace every normalisation case runs in. */
const WORKSPACE = 'C:\\work\\app'

/** Build one step from a tool name and one argument string. */
function step(name: string, normalised: string): PatternStep {
  return { name, normalised }
}

describe('normaliseArguments', () => {
  it('replaces a workspace absolute path with <workspace>/<basename> and keeps argument positions', () => {
    const normalised = normaliseArguments('read', JSON.stringify({ file_path: `${WORKSPACE}\\src\\app.ts` }), WORKSPACE)
    expect(normalised).toBe('{"file_path":"<workspace>/app.ts"}')
  })

  it('replaces a path equal to the workspace itself', () => {
    expect(normaliseArguments('read', JSON.stringify({ file_path: WORKSPACE }), WORKSPACE))
      .toBe('{"file_path":"<workspace>"}')
  })

  it('needs the Session workspace to replace a path', () => {
    const text = JSON.stringify({ file_path: `${WORKSPACE}\\src\\app.ts` })
    expect(normaliseArguments('read', text, undefined)).toBe(text)
  })

  it('replaces UUIDs, ISO-8601 instants, and long hexadecimal ids with <id>', () => {
    const argumentsText = JSON.stringify({
      uuid: '123e4567-e89b-12d3-a456-426614174000',
      at: '2026-11-27T10:00:00.000Z',
      date: '2026-11-27',
      digest: 'deadbeefdeadbeef',
    })
    expect(normaliseArguments('read', argumentsText, WORKSPACE))
      .toBe('{"uuid":"<id>","at":"<id>","date":"<id>","digest":"<id>"}')
  })

  it('preserves object key order instead of sorting it', () => {
    expect(normaliseArguments('read', '{"b":"1","a":"2"}', WORKSPACE)).toBe('{"b":"1","a":"2"}')
  })

  it('reduces a shell command to its program, subcommands, and flags without argument values', () => {
    const command = (text: string): string | undefined => normaliseArguments('pwsh', JSON.stringify({ command: text, description: 'x' }), WORKSPACE)
    expect(command('git commit -m "fix the thing"')).toBe('git commit -m')
    expect(command('git add .')).toBe('git add')
    expect(command('node scripts/build.js --watch')).toBe('node --watch')
    expect(command('git status')).toBe('git status')
  })

  it('keeps flags so two commands differing only by a flag are different patterns', () => {
    const command = (text: string): string | undefined => normaliseArguments('bash', JSON.stringify({ command: text }), WORKSPACE)
    expect(command('npm test')).toBe('npm test')
    expect(command('npm test -- --watch')).toBe('npm test --watch')
    expect(command('npm run build')).not.toBe(command('npm run lint'))
  })

  it('uses the raw text, capped, when the arguments are not JSON', () => {
    expect(normaliseArguments('read', '{"file_path": "alpha.txt"', WORKSPACE)).toBe('{"file_path": "alpha.txt"')
    const long = 'x'.repeat(MAX_NORMALISED_LENGTH + 50)
    expect(normaliseArguments('read', long, WORKSPACE)).toHaveLength(MAX_NORMALISED_LENGTH)
  })

  it('caps one normalised string value so a single argument cannot grow a pattern without bound', () => {
    const capped = normaliseString('y'.repeat(MAX_NORMALISED_LENGTH + 5), WORKSPACE)
    expect(capped).toHaveLength(MAX_NORMALISED_LENGTH)
    expect(capped.endsWith('…')).toBe(true)
  })
})

describe('a shell call whose arguments carry no command', () => {
  it('keeps the argument text when the call has no command field', () => {
    expect(normaliseArguments('pwsh', JSON.stringify({ description: 'deploy' }), WORKSPACE))
      .toBe('{"description":"deploy"}')
  })

  it('keeps the argument text when the parsed value is not an object', () => {
    expect(normaliseArguments('pwsh', '"just text"', WORKSPACE)).toBe('"just text"')
  })

  it('reads no command from a command field that is not a string', () => {
    expect(normaliseArguments('pwsh', JSON.stringify({ command: 42 }), WORKSPACE)).toBe('{"command":42}')
  })
})

describe('command-shape edges', () => {
  it('keeps an inline flag name and drops the value it carries', () => {
    expect(commandShape('node --max-old-space-size=4096 app.js', WORKSPACE))
      .toBe('node --max-old-space-size app.js')
  })

  it('keeps the rest of an unterminated quote as a quoted value', () => {
    expect(commandShape('pwsh -NoProfile "unterminated', WORKSPACE)).toBe('pwsh -NoProfile')
  })
})

describe('workspace masking edges', () => {
  it('normalises without masking when the workspace root is only separators', () => {
    expect(normaliseString('/var/log/agent.txt', '/')).toBe('/var/log/agent.txt')
  })

  it('compares a POSIX workspace root case-sensitively', () => {
    expect(normaliseString('/home/user/project/src/app.ts', '/home/user/project')).toBe('<workspace>/app.ts')
    expect(normaliseString('/HOME/user/project/src/app.ts', '/home/user/project'))
      .toBe('/HOME/user/project/src/app.ts')
  })

  it('leaves a placeholder that names no masked path in place', () => {
    expect(normaliseString('\u00017\u0001', WORKSPACE)).toBe('\u00017\u0001')
  })
})

describe('shell setup', () => {
  /** Normalise one recorded PowerShell command in a given working directory. */
  function command(text: string, cwd = WORKSPACE): string | undefined {
    return normaliseArguments('pwsh', JSON.stringify({ command: text }), cwd)
  }

  it("strips a preference assignment instead of recording it as the program, using the first run's 51-occurrence command", () => {
    expect(command(
      "$ErrorActionPreference='Continue'\nGet-Content E:\\Projects\\afa-supplier-portal\\src\\lib\\ifs\\config.ts -Raw",
      'E:\\Projects\\afa-supplier-portal',
    )).toBe('Get-Content -Raw')
  })

  it("strips a leading directory change, using the first run's 50-occurrence command", () => {
    expect(command(
      'cd E:\\Projects\\afa-supplier-portal; python -c @"\npath = r\'E:\\Projects\\afa-supplier-portal\\src\\app.ts\'\n"@',
      'E:\\Projects\\afa-supplier-portal',
    )).toBe('python -c')
  })

  it('strips Set-Location and Push-Location at the front of a script', () => {
    expect(command(
      'Set-Location E:\\Projects\\NTMDWARE\nWrite-Host "---- log-ish files ----"\nGet-ChildItem -Recurse -File',
      'E:\\Projects\\NTMDWARE',
    )).toBe('Write-Host Get-ChildItem -Recurse -File')
    expect(command('Push-Location .\\myhesabu-website\nnode scripts/generate-feature-graphic.mjs')).toBe('node')
  })

  it("strips a leading cmd /c, using the first run's 17-occurrence command", () => {
    expect(command('cmd /c "npm run build" 2>&1 | Select-Object -Last 15'))
      .toBe('npm run build | Select-Object -Last')
  })

  it('records nothing for a command that is only setup', () => {
    expect(command("$ErrorActionPreference='Continue'")).toBeUndefined()
    expect(command("$ProgressPreference = 'SilentlyContinue';")).toBeUndefined()
    expect(command("cd 'E:\\Projects\\ifs'")).toBeUndefined()
    expect(command('Set-Location')).toBeUndefined()
    expect(command('cmd /c')).toBeUndefined()
  })

  it("records nothing when the first remaining token only references a variable, using the first run's 158-occurrence command", () => {
    // The preference assignment is gone; what follows is a here-string assigned to $cmd, which names no program.
    expect(command(
      "$ErrorActionPreference='Continue'\n$cmd = @'\ngrep -nE 'TCP|Stream' /etc/clamav/clamd.conf | head -20\n'@\n$cmd | & 'C:\\Program Files\\PuTTY\\plink.exe' -ssh -batch",
    )).toBeUndefined()
  })
})

describe('classification', () => {
  it('classifies one step as a note', () => {
    expect(classification([step('read', '{}')])).toEqual({ class: 'note', rule: 'single-step' })
  })

  it('classifies an all-shell sequence as a script', () => {
    expect(classification([step('pwsh', 'git status'), step('pwsh', 'git add')]))
      .toEqual({ class: 'script', rule: 'all-shell' })
  })

  it('classifies a non-shell judgement sequence as a skill without an ambiguity', () => {
    expect(classification([step('read', 'a'), step('edit', 'b')]))
      .toEqual({ class: 'skill', rule: 'judgement-step' })
  })

  it('classifies a mixed sequence as a skill and records that the rule decided it', () => {
    expect(classification([step('read', 'a'), step('pwsh', 'npm test')]))
      .toEqual({ class: 'skill', rule: 'judgement-step', ambiguity: 'rules' })
  })
})

describe('failureRateOf', () => {
  it('divides failures by the occurrences that had an outcome', () => {
    expect(failureRateOf(1, 2)).toBe(0.5)
    expect(failureRateOf(0, 3)).toBe(0)
  })

  it('reports nothing when no occurrence had an outcome', () => {
    expect(failureRateOf(0, 0)).toBeUndefined()
  })
})

describe('observeSession', () => {
  /** Visit one Session's windows, collecting them in visit order. */
  function collect(
    events: readonly SessionEvent[],
    cwd: string | undefined,
    watermarkSeq: number,
  ): { windows: MinedWindow[]; observed: ReturnType<typeof observeSession> } {
    const windows: MinedWindow[] = []
    const observed = observeSession(SessionId('session-a'), events, cwd, watermarkSeq, window => windows.push(window))
    return { windows, observed }
  }

  it('counts only windows whose last call is past the watermark, including one that spans it', () => {
    const events = sessionEvents([{ calls: [...SHELL_SEQUENCE] }], { startTime: 1_000 })
    const calls = events.filter(event => event.type === 'tool/call')
    const secondCall = calls[1]
    if (secondCall === undefined) throw new Error('fixture has no second tool call')

    const { windows, observed } = collect(events, WORKSPACE, secondCall.seq)
    expect(observed.maxSeq).toBe(events[events.length - 1]?.seq)
    expect(observed.scanned).toBe(events.filter(event => event.seq > secondCall.seq).length)
    expect(observed.windows).toBe(windows.length)
    expect(windows.every(window => window.seq > secondCall.seq)).toBe(true)
    // The three-call window ends past the cut, so it is mined even though it starts before the cut.
    expect(windows.filter(window => window.steps.length === SHELL_SEQUENCE.length)).toHaveLength(1)
    // Of the two 2-call windows, only the one that ends past the cut is new.
    expect(windows.filter(window => window.steps.length === MIN_GRAM + 1)).toHaveLength(1)
  })

  it('reads the turn outcome beside each occurrence and leaves it undefined without a closer', () => {
    const events = sessionEvents([{ calls: [readCall(WORKSPACE, 'src/app.ts')] }], { startTime: 1_000 })
    expect(collect(events, WORKSPACE, -1).windows[0]?.outcome).toBe('completed')

    // A slice cut before turn/end holds the call but no recorded outcome.
    const truncated = events.filter(event => event.type !== 'turn/end')
    expect(collect(truncated, WORKSPACE, -1).windows[0]?.outcome).toBeUndefined()
  })

  it('keeps a non-shell argument value verbatim instead of reading it as a shell command', () => {
    const events = sessionEvents([{ calls: [{ name: 'read', arguments: '{"file_path":"a b c"}' }] }], { startTime: 1_000 })
    const { windows } = collect(events, undefined, -1)
    expect(windows[0]?.steps[0]?.normalised).toBe('{"file_path":"a b c"}')
    expect(windows[0]?.steps[0]?.name).toBe('read')
  })

  it('keeps a one-step window for a shell call as a note rather than a script', () => {
    const events = sessionEvents([{ calls: [shellCall('git status')] }], { startTime: 1_000 })
    const { windows } = collect(events, WORKSPACE, -1)
    expect(windows).toHaveLength(1)
    expect(windows[0]?.class).toBe('note')
    expect(windows[0]?.steps[0]?.normalised).toBe('git status')
  })

  it('does not turn a setup-only shell call into a step, so it neither forms nor splits a window', () => {
    const setupOnly = shellCall("$ErrorActionPreference='Continue'")
    const events = sessionEvents([{ calls: [setupOnly, shellCall('git status'), setupOnly, shellCall('git add .'), setupOnly] }], { startTime: 1_000 })
    const { windows } = collect(events, WORKSPACE, -1)
    expect(windows).toHaveLength(3)
    expect(windows[0]?.steps.map(step => step.normalised)).toEqual(['git status'])
    expect(windows[1]?.steps.map(step => step.normalised)).toEqual(['git add'])
    expect(windows[2]?.steps.map(step => step.normalised)).toEqual(['git status', 'git add'])
  })

  it('hands every window to the visitor without keeping the window array', () => {
    // Two turns of three calls: three one-call, two two-call, and one three-call window per turn.
    const events = sessionEvents([{ calls: [...SHELL_SEQUENCE] }, { calls: [...SHELL_SEQUENCE] }], { startTime: 1_000 })
    const { windows, observed } = collect(events, WORKSPACE, -1)
    expect(observed.windows).toBe(12)
    expect(windows.map(window => window.turn)).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2])
    expect(windows.map(window => window.steps.length)).toEqual([1, 1, 1, 2, 2, 3, 1, 1, 1, 2, 2, 3])
    expect(Object.values(observed).every(value => typeof value === 'number')).toBe(true)
  })

  it('treats an empty log as nothing to scan', () => {
    expect(collect([], WORKSPACE, SessionSeq(0)).observed).toEqual({ windows: 0, maxSeq: -1, scanned: 0 })
  })
})
