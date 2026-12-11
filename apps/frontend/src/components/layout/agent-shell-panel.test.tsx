import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentRun } from '../../lib/agent-runs-api.ts'
import type { ChatThread } from '../../lib/chat-api.ts'
import { AgentShellPanel } from './agent-shell-panel.tsx'

const THREAD_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'

const threadOf = (): ChatThread => ({
  id: THREAD_ID,
  title: 'Build the thing',
  titleSource: 'user',
  projectId: '7d3a2b44-8c1e-4f60-9a05-3b2c1d4e5f60',
  agentId: '9e4b3c22-1d0f-4a66-8b77-2c3d4e5f6a70',
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
  areaId: null,
  environmentId: null,
})

const runOf = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: 'call-1',
  conversationId: 41,
  kind: 'foreground',
  label: 'bash: make build',
  command: 'make build',
  status: 'running',
  scope: 'main',
  subagentName: null,
  delegationId: null,
  startedAt: '2026-03-01T10:00:00.000Z',
  endedAt: null,
  exitCode: null,
  error: null,
  durationMs: null,
  cols: 120,
  rows: 32,
  bytes: 0,
  ...overrides,
})

/** xterm draws on a canvas, so the emulator is stubbed and the writes are what a test can see. */
const writes: string[] = []

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 120
    rows = 32

    open(): void {}
    write(bytes: Uint8Array): void {
      writes.push(new TextDecoder().decode(bytes))
    }
    writeln(text: string): void {
      writes.push(text)
    }
    reset(): void {
      writes.push('[reset]')
    }
    resize(cols: number, rows: number): void {
      this.cols = cols
      this.rows = rows
    }
    dispose(): void {}
  },
}))

/** Every socket the panel opened, newest last: a reattach is a second entry. */
const sockets: FakeSocket[] = []

class FakeSocket {
  static readonly OPEN = 1
  readyState = FakeSocket.OPEN
  binaryType = 'blob'
  closed = false
  onmessage: ((event: unknown) => void) | undefined
  onclose: ((event: unknown) => void) | undefined

  readonly url: string

  constructor(url: string) {
    this.url = url
    sockets.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    if (type === 'message') this.onmessage = listener
    if (type === 'close') this.onclose = listener
  }

  send(): void {}

  close(): void {
    this.closed = true
  }

  /** A control frame, delivered the way the browser delivers one. */
  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }

  /** Output bytes, which arrive as binary frames. A fresh buffer, because `TextEncoder` allocates one outside this realm. */
  emitBytes(bytes: string): void {
    const encoded = new TextEncoder().encode(bytes)
    const frame = new Uint8Array(encoded.length)
    frame.set(encoded)
    this.onmessage?.({ data: frame.buffer })
  }
}

const json = (body: unknown, status = 200) =>
  Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(body) } as Response)

const backend = (runs: readonly AgentRun[]) =>
  vi.fn((path: string) => (path === `/threads/${THREAD_ID}/agent-runs` ? json({ runs }) : json({}, 404)))

const renderPanel = (runs: readonly AgentRun[], onSelectRun = () => {}) => {
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', backend(runs))

  return render(<AgentShellPanel thread={threadOf()} runId={runs[0]?.id ?? null} onSelectRun={onSelectRun} />)
}

afterEach(() => {
  vi.unstubAllGlobals()
  sockets.length = 0
  writes.length = 0
})

describe('AgentShellPanel', () => {
  it('says it is read-only and which run it shows', async () => {
    renderPanel([runOf()])

    expect(await screen.findByText('Agent shell')).toBeTruthy()
    expect(screen.getByText('read-only')).toBeTruthy()
    // The size comes from the run list, which loads after the panel's title renders.
    expect(await screen.findByText('120×32')).toBeTruthy()
    expect(screen.getByText('make build')).toBeTruthy()
    expect(screen.getByText(/running/)).toBeTruthy()
  })

  it('writes the run’s bytes into the emulator', async () => {
    renderPanel([runOf()])
    await waitFor(() => expect(sockets).toHaveLength(1))

    sockets[0]?.emitBytes('compiling\n')
    expect(writes).toContain('compiling\n')
  })

  it('shows how a finished run ended, and what it printed', async () => {
    renderPanel([runOf()])
    await waitFor(() => expect(sockets).toHaveLength(1))

    sockets[0]?.emit({ type: 'exit', code: 0, durationMs: 42_000, bytes: 1231, error: null })

    expect(await screen.findByText(/exit 0 · 42\.0 s · 1 kB/)).toBeTruthy()
  })

  it('shows a failure reason instead of an exit code', async () => {
    renderPanel([runOf({ status: 'failed', exitCode: null })])
    await waitFor(() => expect(sockets).toHaveLength(1))

    sockets[0]?.emit({
      type: 'exit',
      code: null,
      durationMs: 900,
      bytes: 12,
      error: 'the command timed out after 30s',
    })

    expect(await screen.findByText(/failed: the command timed out after 30s/)).toBeTruthy()
  })

  it('groups a sub agent’s runs under its name in the picker', async () => {
    const onSelectRun = vi.fn()
    renderPanel(
      [
        runOf({ id: 'call-main', label: 'bash: make build' }),
        runOf({ id: 'call-child', label: 'bash: pnpm test', scope: 'subagent', subagentName: 'Reviewer', delegationId: 'delegation-1' }),
      ],
      onSelectRun,
    )

    expect(await screen.findByText('This conversation')).toBeTruthy()
    expect(screen.getByText('Reviewer')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /pnpm test/ }))
    expect(onSelectRun).toHaveBeenCalledWith('call-child')
  })

  it('reattaches after the server says the viewer fell behind', async () => {
    renderPanel([runOf()])
    await waitFor(() => expect(sockets).toHaveLength(1))

    sockets[0]?.emit({ type: 'lagged' })

    await waitFor(() => expect(sockets).toHaveLength(2))
    expect(writes).toContain('[reset]')
    expect(sockets[0]?.closed).toBe(true)
  })

  it('says what to do when there is nothing to watch', async () => {
    renderPanel([])

    expect(await screen.findByText(/Nothing has run yet/)).toBeTruthy()
    // A header with a size would be a run's, and there is none.
    expect(screen.queryByText(/\d+×\d+/)).toBeNull()
  })
})
