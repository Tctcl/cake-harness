import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BackgroundJobsSection } from './background-jobs-section.tsx'

afterEach(() => vi.unstubAllGlobals())

const answering = (runs: unknown): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ runs }) }),
    ),
  )
}

describe('BackgroundJobsSection', () => {
  it('lists a succeeded and a failed run, and opens the conversation a run names', async () => {
    answering([
      {
        id: 2,
        kind: 'title',
        threadId: 'thread-2',
        threadTitle: 'Night train to Berlin',
        modelId: null,
        startedAt: '2026-05-02T10:00:00.500Z',
        finishedAt: '2026-05-02T10:00:01.700Z',
        outcome: 'failed',
        detail: '502 the provider refused the request',
      },
      {
        id: 1,
        kind: 'title',
        threadId: 'thread-1',
        threadTitle: 'Reading the run end',
        modelId: 'deepseek:model-one',
        startedAt: '2026-05-01T09:00:00.000Z',
        finishedAt: '2026-05-01T09:00:00.420Z',
        outcome: 'succeeded',
        detail: '',
      },
    ])
    const onOpenThread = vi.fn()

    render(<BackgroundJobsSection onOpenThread={onOpenThread} />)

    const rows = await screen.findAllByRole('row')
    // The header and the two runs, in the order the backend sends them.
    expect(rows).toHaveLength(3)
    const [, failed, succeeded] = rows
    expect(failed).not.toBeUndefined()
    expect(succeeded).not.toBeUndefined()
    // A failed run names the model it did not reach as a dash, and keeps the redacted sentence.
    expect(within(failed as HTMLElement).getByText('Failed')).toBeInTheDocument()
    expect(within(failed as HTMLElement).getByText('—')).toBeInTheDocument()
    expect(within(failed as HTMLElement).getByText('502 the provider refused the request')).toBeInTheDocument()
    expect(within(failed as HTMLElement).getByText('1.2s')).toBeInTheDocument()

    expect(within(succeeded as HTMLElement).getByText('Succeeded')).toBeInTheDocument()
    expect(within(succeeded as HTMLElement).getByText('deepseek:model-one')).toBeInTheDocument()
    expect(within(succeeded as HTMLElement).getByText('420ms')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reading the run end' }))
    expect(onOpenThread).toHaveBeenCalledWith('thread-1')
  })

  it('says what runs there when no job has run yet', async () => {
    answering([])

    render(<BackgroundJobsSection />)

    expect(await screen.findByText('No background job has run yet.')).toBeInTheDocument()
    expect(screen.getByText(/an automatic conversation title/i)).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('reports a failure to read the list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: { code: 'INTERNAL_ERROR', message: 'background jobs are unavailable' } }),
        }),
      ),
    )

    render(<BackgroundJobsSection />)

    expect(await screen.findByRole('alert')).toHaveTextContent('background jobs are unavailable')
  })
})
