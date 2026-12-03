import { describe, expect, it } from 'vitest'

import { ShellRuns, runLabel } from './runs.js'
import type { ShellRunSink } from './runs.js'

const startInput = (overrides: { readonly id?: string; readonly conversationId?: number } = {}) => ({
  id: overrides.id ?? 'call-1',
  conversationId: overrides.conversationId ?? 7,
  kind: 'foreground' as const,
  command: 'make build',
  cols: 120,
  rows: 32,
})

interface Recorded extends ShellRunSink {
  readonly chunks: string[]
  readonly ends: { readonly id: string; readonly exitCode: number | null }[]
}

const recorder = (): Recorded => {
  const chunks: string[] = []
  const ends: { id: string; exitCode: number | null }[] = []

  return {
    chunks,
    ends,
    emit: (chunk) => chunks.push(chunk.toString('utf8')),
    ended: (view) => ends.push({ id: view.id, exitCode: view.exitCode }),
  }
}

describe('ShellRuns', () => {
  it('starts a run as running, with the command it will show', () => {
    const runs = new ShellRuns()
    runs.start(startInput())

    expect(runs.view('call-1')).toMatchObject({
      id: 'call-1',
      conversationId: 7,
      kind: 'foreground',
      status: 'running',
      label: 'bash: make build',
      exitCode: null,
      endedAt: null,
      durationMs: null,
      bytes: 0,
      cols: 120,
      rows: 32,
    })
  })

  it('replays what was written before a viewer attached, and then live bytes', () => {
    const runs = new ShellRuns()
    const handle = runs.start(startInput())
    handle.output(new TextEncoder().encode('early '))

    const sink = recorder()
    const attachment = runs.attach('call-1', sink)
    expect(attachment?.replay.toString('utf8')).toBe('early ')
    expect(attachment?.done).toBe(false)

    handle.output(new TextEncoder().encode('late'))
    expect(sink.chunks).toEqual(['late'])
    expect(runs.view('call-1')?.bytes).toBe(10)
  })

  it('fans out to two viewers, and one that throws does not stop the other', () => {
    const runs = new ShellRuns()
    const handle = runs.start(startInput())
    const first = recorder()
    const second = recorder()
    const broken: ShellRunSink = {
      emit: () => {
        throw new Error('the socket is gone')
      },
      ended: () => {},
    }
    runs.attach('call-1', broken)
    runs.attach('call-1', first)
    runs.attach('call-1', second)

    handle.output(new TextEncoder().encode('x'))
    handle.output(new TextEncoder().encode('y'))

    expect(first.chunks).toEqual(['x', 'y'])
    expect(second.chunks).toEqual(['x', 'y'])
  })

  it('keeps the last bytes of a run that writes more than the ring holds', () => {
    const runs = new ShellRuns({ ringBytes: 4 })
    const handle = runs.start(startInput())
    handle.output(new TextEncoder().encode('abcdefgh'))

    expect(runs.attach('call-1', recorder())?.replay.toString('utf8')).toBe('efgh')
  })

  it('ends every viewer with the exit code, and stays attachable afterwards', () => {
    const runs = new ShellRuns()
    const handle = runs.start(startInput())
    const sink = recorder()
    runs.attach('call-1', sink)

    handle.output(new TextEncoder().encode('done'))
    handle.finish({ exitCode: 0 })

    expect(sink.ends).toEqual([{ id: 'call-1', exitCode: 0 }])
    const late = runs.attach('call-1', recorder())
    expect(late?.done).toBe(true)
    expect(late?.run).toMatchObject({ status: 'done', exitCode: 0 })
    expect(late?.run.durationMs).not.toBeNull()
    expect(late?.replay.toString('utf8')).toBe('done')
  })

  it('marks a nonzero exit and a start failure as failed, and keeps the reason', () => {
    const runs = new ShellRuns()
    runs.start(startInput({ id: 'call-1' })).finish({ exitCode: 2 })
    runs.start(startInput({ id: 'call-2' })).finish({ error: 'the daemon refused the pty' })

    expect(runs.view('call-1')).toMatchObject({ status: 'failed', exitCode: 2, error: null })
    expect(runs.view('call-2')).toMatchObject({ status: 'failed', exitCode: null, error: 'the daemon refused the pty' })
  })

  it('ignores output after the run ended, and finishes only once', () => {
    const runs = new ShellRuns()
    const handle = runs.start(startInput())
    const sink = recorder()
    runs.attach('call-1', sink)

    handle.finish({ exitCode: 0 })
    handle.output(new TextEncoder().encode('late'))
    handle.finish({ exitCode: 1 })

    expect(sink.chunks).toEqual([])
    expect(sink.ends).toHaveLength(1)
    expect(runs.view('call-1')?.bytes).toBe(0)
  })

  it('answers undefined for a run this process never saw', () => {
    const runs = new ShellRuns()

    expect(runs.view('call-9')).toBeUndefined()
    expect(runs.attach('call-9', recorder())).toBeUndefined()
    expect(runs.list([7])).toEqual([])
  })

  it('lists one conversation newest first, and never another conversation’s runs', () => {
    let now = 1000
    const runs = new ShellRuns({ now: () => now })
    runs.start(startInput({ id: 'call-1' }))
    now += 10
    runs.start(startInput({ id: 'call-2' }))
    now += 10
    runs.start(startInput({ id: 'call-3', conversationId: 8 }))

    expect(runs.list([7]).map((run) => run.id)).toEqual(['call-2', 'call-1'])
    expect(runs.list([7, 8]).map((run) => run.id)).toEqual(['call-3', 'call-2', 'call-1'])
  })

  it('keeps the newest finished runs of a conversation and drops the rest', () => {
    let now = 1000
    const runs = new ShellRuns({ now: () => now, keepPerConversation: 2 })
    for (const id of ['call-1', 'call-2', 'call-3']) {
      runs.start(startInput({ id })).finish({ exitCode: 0 })
      now += 10
    }

    expect(runs.list([7]).map((run) => run.id)).toEqual(['call-3', 'call-2'])
  })

  it('forgets a finished run after the retention window, and never a running one', () => {
    let now = 1000
    const runs = new ShellRuns({ now: () => now, retentionMs: 100 })
    runs.start(startInput({ id: 'call-done' })).finish({ exitCode: 0 })
    runs.start(startInput({ id: 'call-running' }))

    now += 101
    runs.start(startInput({ id: 'call-new' }))

    expect(runs.view('call-done')).toBeUndefined()
    expect(runs.view('call-running')).not.toBeUndefined()
  })

  it('replaces a run that starts again with the same id, so a rerun does not leave two', () => {
    const runs = new ShellRuns()
    runs.start(startInput()).finish({ exitCode: 1 })
    runs.start(startInput())

    expect(runs.list([7])).toHaveLength(1)
    expect(runs.view('call-1')?.status).toBe('running')
  })

  it('labels a command on one line, clipped', () => {
    expect(runLabel('make\n  build\n')).toBe('bash: make build')
    expect(runLabel('x'.repeat(400))).toHaveLength(120)
    expect(runLabel('x'.repeat(400)).endsWith('…')).toBe(true)
  })
})
