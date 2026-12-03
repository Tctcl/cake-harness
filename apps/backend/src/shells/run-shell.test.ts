import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ShellRuns } from './runs.js'
import { Spill, runShell, spillNotes, spillPathOf } from './run-shell.js'

const CONTEXT = BACKGROUND_CONTEXT

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'cake-shell-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

const env = (): NodeExecutionEnv => new NodeExecutionEnv({ cwd: workspace })

describe('runShell through a pipe', () => {
  it('answers the command’s output and exit code as it always did', async () => {
    const result = await runShell({ command: 'printf hi' }, env(), CONTEXT)

    expect(result).toEqual({ output: 'hi', exitCode: 0 })
  })

  it('collapses a progress bar to its last frame, and is never larger than the raw output was', async () => {
    // The same bytes a bar writes: one carriage return per frame, each frame as wide as the one before it.
    const command = 'printf "  0%% [          ]\\r 50%% [#####     ]\\r100%% [##########]\\nDone\\n"'

    let raw = ''
    const direct = await env().exec(command, {
      cwd: workspace,
      onOutput(text) {
        raw += text
      },
    }, CONTEXT)
    const shell = await runShell({ command }, env(), CONTEXT)

    expect(direct.ok).toBe(true)
    expect(raw).toContain('\r')
    expect(shell.output).toBe('100% [##########]\nDone')
    expect(Buffer.byteLength(shell.output)).toBeLessThan(Buffer.byteLength(raw))
  })

  it('keeps the end of a long run and says how much it dropped', async () => {
    const result = await runShell({ command: 'seq 1 5000' }, env(), CONTEXT)

    expect(result.output).toContain('[output truncated: showing the last 400 lines')
    // Its own lines, then the notes the bound and the environment's spill add.
    expect(result.output.split('\n').filter((line) => !line.startsWith('['))).toHaveLength(400)
    expect(result.output).toContain('\n5000\n')
  })

  it('keeps the timeout message the tool already had', async () => {
    await expect(runShell({ command: 'sleep 5', timeout: 0.05 }, env(), CONTEXT)).rejects.toThrow(
      'the command timed out after 0.05s',
    )
  })
})

describe('the run a shell publishes', () => {
  it('starts a run for the call, writes what the command printed, and ends it with the exit code', async () => {
    const runs = new ShellRuns()
    const result = await runShell({ command: 'printf watched' }, env(), CONTEXT, {
      channel: { runs, conversationId: 7, runId: 'call-1', kind: 'foreground' },
    })

    expect(result.output).toBe('watched')
    expect(runs.view('call-1')).toMatchObject({
      conversationId: 7,
      label: 'bash: printf watched',
      status: 'done',
      exitCode: 0,
      bytes: 7,
    })
    expect(runs.attach('call-1', { emit: () => {}, ended: () => {} })?.replay.toString('utf8')).toBe('watched')
  })

  it('publishes a nonzero exit as a failed run that still carries its code', async () => {
    const runs = new ShellRuns()
    await runShell({ command: 'printf trouble >&2; exit 3' }, env(), CONTEXT, {
      channel: { runs, conversationId: 7, runId: 'call-2', kind: 'foreground' },
    })

    expect(runs.view('call-2')).toMatchObject({ status: 'failed', exitCode: 3 })
  })

  it('ends a run that never produced an exit code with the reason instead', async () => {
    const runs = new ShellRuns()
    await expect(
      runShell({ command: 'sleep 5', timeout: 0.05 }, env(), CONTEXT, {
        channel: { runs, conversationId: 7, runId: 'call-3', kind: 'foreground' },
      }),
    ).rejects.toThrow('timed out')

    expect(runs.view('call-3')).toMatchObject({
      status: 'failed',
      exitCode: null,
      error: 'the command timed out after 0.05s',
    })
  })
})

describe('a run’s spill file', () => {
  it('keeps the first megabyte and the last of it, and counts what went', () => {
    const spill = new Spill()
    spill.write(Buffer.from('start'))
    spill.write(Buffer.alloc(9 * 1024 * 1024, 'x'))
    spill.write(Buffer.from('end'))

    expect(spill.sparse).toBe(true)
    const lines = spill.contents().split('\n')
    expect(lines[0]?.startsWith('start')).toBe(true)
    expect(lines[0]).toHaveLength(1024 * 1024)
    expect(lines[1]).toMatch(/^\[\.\.\. \d+ bytes of output dropped \.\.\.\]$/)
    expect(lines.at(-1)?.endsWith('end')).toBe(true)
  })

  it('writes nothing for a run that fits, and names the file for one that does not', async () => {
    const written = new Map<string, string>()
    const target = {
      writeFile: async (path: string, content: string | Uint8Array) => {
        written.set(path, typeof content === 'string' ? content : Buffer.from(content).toString('utf8'))

        return { ok: true as const, value: undefined }
      },
    } as unknown as Pick<ExecutionEnv, 'writeFile'>

    const small = new Spill()
    small.write(Buffer.from('nothing dropped'))
    expect(await spillNotes(small, target, CONTEXT, 'call-1')).toEqual([])
    expect(written.size).toBe(0)

    const big = new Spill()
    big.write(Buffer.concat([Buffer.from('head'), Buffer.alloc(9 * 1024 * 1024, 'x'), Buffer.from('tail')]))
    expect(await spillNotes(big, target, CONTEXT, 'call-2')).toEqual([
      `[full output: ${spillPathOf('call-2')}]`,
    ])
    expect(written.get(spillPathOf('call-2'))).toContain('bytes of output dropped')
  })

  it('names a file per run, with an id that cannot leave the directory', () => {
    expect(spillPathOf('call-tool:1:abc')).toBe('/tmp/cake-shell-call-tool-1-abc.log')
  })

  it('loses the note rather than the result when the file cannot be written', async () => {
    const target = {
      writeFile: async () => ({ ok: false as const, error: new Error('read-only file system') }),
    } as unknown as Pick<ExecutionEnv, 'writeFile'>
    const spill = new Spill()
    spill.write(Buffer.concat([Buffer.from('head'), Buffer.alloc(9 * 1024 * 1024, 'x')]))

    expect(await spillNotes(spill, target, CONTEXT, 'call-4')).toEqual([])
  })
})

describe('a container whose daemon cannot open a pty', () => {
  it('falls back to the pipe instead of failing the call', async () => {
    const { RemoteExecutionEnv } = await import('@earendil-works/pi-env')
    // The daemon an older release installed: `pty` is an op it does not know, and `exec` is all it answers.
    const connection = {
      info: async () => ({ os: 'linux', arch: 'x64', home: '/root', tmpdir: '/tmp', cwd: '/workspace' }),
      request: async (op: string, _json: unknown, options?: {
        readonly onStart?: (id: number, session: number) => void
        readonly onEvent?: (event: { readonly kind: string }, payload: Uint8Array) => void
      }) => {
        if (op === 'pty') throw new Error('unknown op: pty')
        options?.onStart?.(1, 1)
        options?.onEvent?.({ kind: 'output' }, new TextEncoder().encode('through the pipe'))
        if (op === 'exec') return { json: { exitCode: 0 } }
        throw new Error(`unexpected op: ${op}`)
      },
      close: () => {},
    }
    const remote = new RemoteExecutionEnv({
      connection,
      id: 'pi-env:test',
      cwd: '/workspace',
    } as unknown as ConstructorParameters<typeof RemoteExecutionEnv>[0])

    expect(await runShell({ command: 'printf hi' }, remote, CONTEXT)).toEqual({
      output: 'through the pipe',
      exitCode: 0,
    })
  })
})
