/** The scratch-root transport overlay and the child argument vector. */

import { describe, expect, it } from 'vitest'
import { emitTransportYaml, trialArgv } from '../src/transport.ts'
import type { ResolvedEntry } from '../src/types.ts'

describe('emitTransportYaml', () => {
  it('redirects both scratch roots under the trial directory', () => {
    const yaml = emitTransportYaml('C:/trials/t1')
    expect(yaml).toContain('id: session-persistence-jsonl')
    expect(yaml).toContain('id: storage-json')
    expect(yaml).toContain('root: C:/trials/t1/sessions')
    expect(yaml).toContain('root: C:/trials/t1/storages')
  })

  it('keeps the resolved config fields of both rows', () => {
    const base: readonly ResolvedEntry[] = [
      {
        id: 'session-persistence-jsonl',
        name: '@deepseek-ai/dsh-session-persistence-jsonl',
        disabled: false,
        config: { compression: 'none', root: '/home/sessions' },
      },
    ]
    const yaml = emitTransportYaml('/trials/t2', base)
    expect(yaml).toContain('compression: none')
    expect(yaml).toContain('root: /trials/t2/sessions')
    expect(yaml).not.toContain('/home/sessions')
  })

  it('normalises a Windows trial directory to forward slashes', () => {
    expect(emitTransportYaml('C:\\trials\\t3')).toContain('root: C:/trials/t3/sessions')
  })
})

describe('trialArgv', () => {
  it('places the transport overlay after the revision overlay', () => {
    // The later --patch wins, which is what stops a candidate from redirecting
    // the child's roots.
    const argv = trialArgv({
      dshBin: '/bin/dsh',
      profile: 'headless',
      revisionPath: '/r/revision.yml',
      transportPath: '/r/transport.yml',
      instruction: 'do it',
    })
    const revisionAt = argv.indexOf('/r/revision.yml')
    const transportAt = argv.indexOf('/r/transport.yml')
    expect(revisionAt).toBeGreaterThan(-1)
    expect(transportAt).toBeGreaterThan(revisionAt)
    expect(argv.slice(0, 5)).toEqual(['/bin/dsh', '--profile', 'headless', '--patch', '/r/revision.yml'])
    // The launcher stops parsing at the first token it does not own, so the app
    // flag must come after both overlays or the overlays reach the app.
    expect(argv.indexOf('--json')).toBeGreaterThan(transportAt)
    expect(argv.at(-1)).toBe('do it')
  })

  it('accepts a launcher argument prefix', () => {
    const argv = trialArgv({
      dshBin: [process.execPath, '--import', 'tsx/esm', '/repo/apps/cli/src/bin.ts'],
      profile: 'headless',
      revisionPath: '/r/revision.yml',
      transportPath: '/r/transport.yml',
      instruction: 'do it',
    })
    expect(argv.slice(0, 4)).toEqual([process.execPath, '--import', 'tsx/esm', '/repo/apps/cli/src/bin.ts'])
    expect(argv.slice(4, 8)).toEqual(['--profile', 'headless', '--patch', '/r/revision.yml'])
  })
})
