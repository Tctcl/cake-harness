import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CreateShareDialog } from './create-share-dialog.tsx'

const TOKEN = 'A'.repeat(43)
const ARTIFACT_ID = '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80'

const artifact = {
  id: ARTIFACT_ID,
  name: 'build.png',
  mimeType: 'image/png',
  kind: 'image',
  size: 1024,
  callId: 'call-1',
  createdBy: 'agent',
  createdAt: '2026-01-01T00:00:00.000Z',
}

/** The two reads this dialog makes: the conversation's files, and the create it sends. */
const stubFetch = (artifacts: readonly unknown[] = [artifact]) => {
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' && url === '/shares') {
      return Promise.resolve({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({
            id: 'link-1',
            token: TOKEN,
            kind: 'conversation',
            targetId: '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
            targetName: 'Build the thing',
            scope: JSON.parse(String(init.body)).scope,
            createdAt: '2026-01-01T00:00:00.000Z',
            expiresAt: null,
            revokedAt: null,
          }),
      })
    }

    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ artifacts }) })
  })
  vi.stubGlobal('fetch', fetch)

  return fetch
}

/** The JSON one stubbed call sent: the body is the part of a request a test can read back. */
const bodyOf = (call: readonly unknown[] | undefined): unknown => {
  const init = call?.[1] as RequestInit | undefined

  return JSON.parse(String(init?.body))
}

const dialogOf = (onClose = vi.fn()) =>
  render(<CreateShareDialog threadId="2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f" title="Build the thing" onClose={onClose} />)

afterEach(() => vi.unstubAllGlobals())

describe('CreateShareDialog', () => {
  it('starts from the messages alone, and creates exactly the scope that was ticked', async () => {
    const fetch = stubFetch()
    dialogOf()

    // Nothing but the words is sent unless the person asks for more.
    fireEvent.click(screen.getByRole('checkbox', { name: /^Tool calls/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /^Sub agents and their transcripts/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /^Artifacts and files/ }))
    // The conversation's files arrive from their own route; unticking one leaves just that one out.
    fireEvent.click(await screen.findByRole('checkbox', { name: /build\.png/ }))

    fireEvent.click(screen.getByRole('button', { name: 'Create link' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/shares', expect.objectContaining({ method: 'POST' })))
    const post = fetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    const sent = bodyOf(post) as Record<string, unknown>
    expect(sent).toEqual({
      kind: 'conversation',
      targetId: '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
      scope: {
        toolCalls: true,
        subagents: true,
        artifacts: true,
        // Unticked, so left out of the link by id rather than hidden on the page.
        excludedArtifactIds: [ARTIFACT_ID],
      },
      expiresInHours: 24 * 7,
    })
  })

  it('shows the URL it created, with the token the backend answered', async () => {
    stubFetch()
    dialogOf()

    fireEvent.click(await screen.findByRole('button', { name: 'Create link' }))

    const link = await screen.findByRole('textbox', { name: 'Share link' })
    expect(link).toHaveValue(`${globalThis.location.origin}/s/${TOKEN}`)
    expect(screen.getByRole('button', { name: /Copy/ })).toBeInTheDocument()
    expect(screen.getByText(/until you revoke it|until \d/)).toBeInTheDocument()
  })

  it('offers no file list when the conversation sent none', async () => {
    stubFetch([])
    dialogOf()

    expect(await screen.findByRole('dialog', { name: 'Share this conversation' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Artifacts and files/ }))

    expect(screen.getByText('This conversation has sent no files.')).toBeInTheDocument()
  })

  it('says so when the link could not be created', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'POST' && String(input) === '/shares'
          ? Promise.resolve({
              ok: false,
              status: 400,
              json: () => Promise.resolve({ error: { code: 'SHARE_SELECTION_INVALID', message: 'not that' } }),
            })
          : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ artifacts: [] }) }),
      ),
    )
    dialogOf()

    fireEvent.click(await screen.findByRole('button', { name: 'Create link' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('not that')
    expect(screen.queryByRole('textbox', { name: 'Share link' })).not.toBeInTheDocument()
  })
})
