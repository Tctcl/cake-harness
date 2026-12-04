import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatStopReason } from '../../lib/chat-api.ts'
import { resetThreads } from '../../lib/chat-store.ts'
import { StopBanner } from './stop-banner.tsx'

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'

/** The store opens a stream when an action resumes, and posts the resume; neither needs a working backend here. */
class FakeStream {
  addEventListener(): void {}
  close(): void {}
}

const reply = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) })

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeStream)
})

afterEach(() => {
  resetThreads()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('StopBanner', () => {
  it('says why the run stopped, and offers to resume it', () => {
    render(<StopBanner threadId={THREAD_ID} stop={{ kind: 'stopped' }} />)

    expect(screen.getByRole('region', { name: 'Why did it stop?' })).toBeInTheDocument()
    expect(screen.getByText('You stopped this run.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('names the failure and offers a retry of the turn', async () => {
    const fetchStub = vi.fn((_path: string) => reply({ resumed: true }))
    vi.stubGlobal('fetch', fetchStub)
    render(<StopBanner threadId={THREAD_ID} stop={{ kind: 'failed', detail: '429 too many requests' }} />)

    expect(screen.getByText('The session failed: 429 too many requests')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry the turn' }))
    await waitFor(() => expect(fetchStub).toHaveBeenCalled())
    expect(fetchStub.mock.calls[0]?.[0]).toBe(`/threads/${THREAD_ID}/resume`)
  })

  it('says how long the allowance is out, and offers a retry once it may be back', async () => {
    const fetchStub = vi.fn((_path: string) => reply({ resumed: true }))
    vi.stubGlobal('fetch', fetchStub)
    const detail = 'Claude Fable 5 is out of allowance on 2 accounts — the Work key account resets in 2 h 10 m.'
    render(<StopBanner threadId={THREAD_ID} stop={{ kind: 'exhausted', detail }} />)

    expect(screen.getByText(detail)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(fetchStub).toHaveBeenCalled())
  })

  it('says a restart was resumed, with nothing to click', () => {
    render(<StopBanner threadId={THREAD_ID} stop={{ kind: 'restarted', resumed: true, detail: null }} />)

    expect(screen.getByText('A restart interrupted this run; it was picked up again.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says why a restart could not be resumed, and offers to resume it anyway', () => {
    render(
      <StopBanner
        threadId={THREAD_ID}
        stop={{ kind: 'restarted', resumed: false, detail: 'the thread was archived' }}
      />,
    )

    expect(
      screen.getByText('A restart interrupted this run, and it was not resumed: the thread was archived.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('names the failing check and opens it', () => {
    const onOpenCheck = vi.fn()
    render(
      <StopBanner
        threadId={THREAD_ID}
        stop={{ kind: 'check', itemId: 2, title: 'Build the app', check: 'typecheck' }}
        onOpenCheck={onOpenCheck}
      />,
    )

    expect(screen.getByText('A check is failing: typecheck on “Build the app”.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open the failing check' }))
    expect(onOpenCheck).toHaveBeenCalledTimes(1)
  })

  it('says which wait the run is in, with no action', () => {
    const { rerender } = render(
      <StopBanner threadId={THREAD_ID} stop={{ kind: 'waiting', waiting: 'question' }} />,
    )
    expect(screen.getByText('The agent is waiting for your answer to its question.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()

    rerender(<StopBanner threadId={THREAD_ID} stop={{ kind: 'waiting', waiting: 'approval' }} />)
    expect(screen.getByText('The agent is waiting for your approval of a tool call.')).toBeInTheDocument()
  })

  it('reports a reached budget with its detail', () => {
    render(<StopBanner threadId={THREAD_ID} stop={{ kind: 'budget', detail: '12 turns' }} />)

    expect(screen.getByText('The run reached its turn limit (12 turns).')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('renders nothing for a conversation that answered', () => {
    const stop: ChatStopReason = { kind: 'completed' }
    const { container } = render(<StopBanner threadId={THREAD_ID} stop={stop} />)

    expect(container).toBeEmptyDOMElement()
  })
})
