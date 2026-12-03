import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SnapshotDiffView, ThreadSnapshot } from '../../lib/snapshots-api.ts'
import { TurnChanges } from './turn-changes.tsx'

const snapshot = (counts: ThreadSnapshot['diff']): ThreadSnapshot => ({
  sha: 'abc123',
  turn: 2,
  at: '2026-12-02T10:21:00+00:00',
  answer: 45,
  diff: counts,
})

const diff: SnapshotDiffView = {
  turn: 2,
  sha: 'abc123',
  base: 'def456',
  truncated: false,
  files: [
    {
      path: 'board/placement.kicad_pcb',
      status: 'modified',
      added: 1,
      deleted: 1,
      binary: false,
      hunks: [{ header: '@@ -1,2 +1,2 @@', lines: [' kept', '-old', '+new'] }],
    },
    {
      path: 'gerbers.zip',
      status: 'added',
      added: 0,
      deleted: 0,
      binary: true,
      hunks: [],
    },
  ],
}

/** The diff and the revert answer different shapes on nearby paths, so the stub branches on the method and the path. */
const stubFetch = (view: SnapshotDiffView = diff) => {
  const fetches = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.method === 'POST'
      ? JSON.parse(String(init.body)) as { path: string; hunk?: number }
      : null

    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body === null
        ? view
        : { path: body.path, hunk: body.hunk ?? null, undo: 5 }),
    })
  })
  vi.stubGlobal('fetch', fetches)

  return { fetches, url: (call: number): string => String(fetches.mock.calls[call]?.[0]) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TurnChanges', () => {
  it('says how many files the turn changed, and opens nothing until it is asked', () => {
    stubFetch()

    render(<TurnChanges threadId="thread-1" snapshot={snapshot({ changed: 2, added: 1, deleted: 0 })} />)

    expect(screen.getByRole('button', { name: /Review the 3 files turn 2 changed/ })).toHaveTextContent(
      '3 files changed',
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('draws nothing at all for a turn that changed nothing', () => {
    stubFetch()

    const { container } = render(
      <TurnChanges threadId="thread-1" snapshot={snapshot({ changed: 0, added: 0, deleted: 0 })} />,
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('opens the diff of the turn, file by file, with the added and removed lines', async () => {
    const { url } = stubFetch()

    render(<TurnChanges threadId="thread-1" snapshot={snapshot({ changed: 1, added: 1, deleted: 0 })} />)
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))

    const window = await screen.findByRole('dialog', { name: 'Changes in turn 2' })
    expect(window).toBeInTheDocument()
    expect(url(0)).toBe('/threads/thread-1/snapshots/2/diff')

    expect(await screen.findByText('board/placement.kicad_pcb')).toBeInTheDocument()
    expect(screen.getByText('+new')).toBeInTheDocument()
    expect(screen.getByText('-old')).toBeInTheDocument()
    // A binary file is named and counted, never diffed.
    expect(screen.getByText('gerbers.zip')).toBeInTheDocument()
    expect(screen.getByText(/A binary file/)).toBeInTheDocument()
  })

  it('asks before reverting a hunk, then reverts exactly that hunk', async () => {
    const { fetches } = stubFetch()

    render(<TurnChanges threadId="thread-1" snapshot={snapshot({ changed: 1, added: 0, deleted: 0 })} />)
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))

    fireEvent.click(await screen.findByRole('button', { name: 'Revert hunk 1 of board/placement.kicad_pcb' }))
    // The first click is a question, not the revert.
    expect(fetches.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Revert hunk 1' }))

    await waitFor(() => expect(screen.getByText(/Put hunk 1 of board\/placement.kicad_pcb back/)).toBeInTheDocument())
    expect(screen.getByText(/Turn 5 holds the state that replaced it/)).toBeInTheDocument()

    const posted = fetches.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(String(posted?.[0])).toBe('/threads/thread-1/snapshots/2/revert')
    expect(posted?.[1]?.body).toBe('{"path":"board/placement.kicad_pcb","hunk":0}')
  })

  it('reverts a whole file without naming a hunk', async () => {
    const { fetches } = stubFetch()

    render(<TurnChanges threadId="thread-1" snapshot={snapshot({ changed: 1, added: 0, deleted: 0 })} />)
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))

    fireEvent.click(await screen.findByRole('button', { name: 'Revert board/placement.kicad_pcb to the state before turn 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revert file' }))

    await waitFor(() => expect(screen.getByText(/Put board\/placement.kicad_pcb back/)).toBeInTheDocument())
    const posted = fetches.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(posted?.[1]?.body).toBe('{"path":"board/placement.kicad_pcb"}')
  })

  it('shows what the backend refused, rather than reporting a revert that did not happen', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: false,
      status: 409,
      json: () => Promise.resolve({ error: { code: 'SNAPSHOT_REVERT_FAILED', message: 'error: patch does not apply' } }),
    })))

    render(<TurnChanges threadId="thread-1" snapshot={snapshot({ changed: 1, added: 0, deleted: 0 })} />)
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('error: patch does not apply')
  })

  it('says a file was listed without a diff when the store clipped it', async () => {
    stubFetch({
      ...diff,
      truncated: true,
      files: [{ path: 'fabrication/out.gbr', status: 'modified', added: 0, deleted: 0, binary: false, hunks: [] }],
    })

    render(<TurnChanges threadId="thread-1" snapshot={snapshot({ changed: 1, added: 0, deleted: 0 })} />)
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))

    expect(await screen.findByText(/this file is listed without it/)).toBeInTheDocument()
  })
})
