import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SnapshotList } from './snapshot-list.tsx'

const entry = (turn: number, changed = 1) => ({
  sha: `sha${String(turn)}`,
  turn,
  at: '2026-12-02T10:20:00+00:00',
  diff: { changed, added: 0, deleted: 0 },
})

/** The list and the restore answer different shapes on the same path, so the stub branches on the method. */
const stubFetch = (snapshots: readonly unknown[], restored: unknown = { files: 2, sha: 'sha2', undo: 3 }) => {
  const fetches = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(init?.method === 'POST' ? restored : { snapshots }),
    }),
  )
  vi.stubGlobal('fetch', fetches)

  return fetches
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SnapshotList', () => {
  it('names the turns the store holds with what each one changed', async () => {
    stubFetch([entry(2, 12), entry(1, 1)])

    render(<SnapshotList threadId="thread-1" />)

    expect(await screen.findByText(/turn 2 · /)).toBeInTheDocument()
    expect(screen.getByText('12 changed')).toBeInTheDocument()
    expect(screen.getByText('1 changed')).toBeInTheDocument()
  })

  it('asks before restoring, because a restore overwrites the work tree', async () => {
    const fetches = stubFetch([entry(2)])

    render(<SnapshotList threadId="thread-1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Restore turn 2' }))

    // The first click is a question, not the restore.
    expect(screen.queryByText(/Restored/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    // The second click is the confirmation.
    fireEvent.click(screen.getByRole('button', { name: 'Restore turn 2' }))

    await waitFor(() => expect(screen.getByText(/Restored 2 paths from turn 2/)).toBeInTheDocument())
    expect(screen.getByText(/Turn 3 holds the state before it/)).toBeInTheDocument()
    // The route validates a body, so the restore sends an empty one instead of no body at all.
    const posted = fetches.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(posted?.[1]?.body).toBe('{}')
  })

  it('says there is nothing stored yet rather than showing an empty list', async () => {
    stubFetch([])

    render(<SnapshotList threadId="thread-1" />)

    expect(await screen.findByText(/No snapshots yet/)).toBeInTheDocument()
  })
})
