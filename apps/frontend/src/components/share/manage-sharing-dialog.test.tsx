import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ShareLink } from '../../lib/share-api.ts'
import { ManageSharingDialog } from './manage-sharing-dialog.tsx'

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
const LINK_ID = '6e5f4a3b-2c1d-4e5f-8a9b-0c1d2e3f4a5b'
const TOKEN = 'B'.repeat(43)

const linkOf = (overrides: Partial<ShareLink> = {}): ShareLink => ({
  id: LINK_ID,
  token: TOKEN,
  kind: 'conversation',
  targetId: THREAD_ID,
  targetName: 'Build the thing',
  scope: { toolCalls: true, subagents: false, artifacts: false, excludedArtifactIds: [] },
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2026-02-01T00:00:00.000Z',
  revokedAt: null,
  ...overrides,
})

/** The list, the conversation's files, and the two writes this dialog can make. */
const stubFetch = (links: readonly ShareLink[]) => {
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { scope: ShareLink['scope'] }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ...linkOf(), scope: body.scope }),
      })
    }
    if (init?.method === 'DELETE') return Promise.resolve({ ok: true, status: 204 })
    if (url === '/shares') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ links }) })

    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          artifacts: [
            {
              id: '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80',
              name: 'build.png',
              mimeType: 'image/png',
              kind: 'image',
              size: 1024,
              callId: 'call-1',
              createdBy: 'agent',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        }),
    })
  })
  vi.stubGlobal('fetch', fetch)

  return fetch
}

/** The JSON one stubbed call sent: the body is the part of a request a test can read back. */
const bodyOf = (call: readonly unknown[] | undefined): unknown => {
  const init = call?.[1] as RequestInit | undefined

  return JSON.parse(String(init?.body))
}

const dialogOf = () => render(<ManageSharingDialog threadId={THREAD_ID} title="Build the thing" onClose={vi.fn()} />)

afterEach(() => vi.unstubAllGlobals())

describe('ManageSharingDialog', () => {
  it('lists this conversation’s links with what each shows, when it expires and its URL', async () => {
    stubFetch([
      linkOf(),
      linkOf({
        id: '7f6a5b4c-3d2e-4f60-9b1c-2d3e4f5a6b7c',
        token: 'C'.repeat(43),
        targetId: '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e',
        scope: { toolCalls: false, subagents: true, artifacts: false, excludedArtifactIds: [] },
      }),
    ])
    dialogOf()

    expect(await screen.findByText('Messages · tool calls')).toBeInTheDocument()
    expect(screen.getByText(new RegExp(`/s/${TOKEN}$`))).toBeInTheDocument()
    expect(screen.getByText(/^Created /)).toHaveTextContent('expires')
    // Another conversation's link is not this conversation's to manage.
    expect(screen.queryByText(/sub agents/)).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Revoke/ })).toHaveLength(1)
  })

  it('says so when the conversation has no links yet', async () => {
    stubFetch([])
    dialogOf()

    expect(await screen.findByText(/No links yet/)).toBeInTheDocument()
  })

  it('edits a link’s scope through the route, and shows the narrower scope afterwards', async () => {
    const fetch = stubFetch([linkOf()])
    dialogOf()

    fireEvent.click(await screen.findByRole('button', { name: 'Edit scope' }))
    expect(screen.getByRole('checkbox', { name: /^Tool calls/ })).toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Tool calls/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /^Sub agents and their transcripts/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save scope' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        `/shares/${LINK_ID}`,
        expect.objectContaining({ method: 'PATCH' }),
      ),
    )
    const patch = fetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
    expect(bodyOf(patch)).toEqual({
      scope: { toolCalls: false, subagents: true, artifacts: false, excludedArtifactIds: [] },
    })
    expect(await screen.findByText('Messages · sub agents')).toBeInTheDocument()
    // The token is not touched: the link somebody already has keeps working with the new scope.
    expect(screen.getByText(new RegExp(`/s/${TOKEN}$`))).toBeInTheDocument()
  })

  it('leaves a single file out of a link that carries files', async () => {
    const fetch = stubFetch([
      linkOf({ scope: { toolCalls: false, subagents: false, artifacts: true, excludedArtifactIds: [] } }),
    ])
    dialogOf()

    fireEvent.click(await screen.findByRole('button', { name: 'Edit scope' }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /build\.png/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save scope' }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(`/shares/${LINK_ID}`, expect.objectContaining({ method: 'PATCH' })),
    )
    const patch = fetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
    expect(bodyOf(patch)).toEqual({
      scope: {
        toolCalls: false,
        subagents: false,
        artifacts: true,
        excludedArtifactIds: ['5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80'],
      },
    })
    expect(await screen.findByText('Messages · 0 of 1 files')).toBeInTheDocument()
  })

  it('revokes a link and takes it out of the list', async () => {
    const fetch = stubFetch([linkOf()])
    dialogOf()

    fireEvent.click(await screen.findByRole('button', { name: /Revoke the link/ }))

    await waitFor(() => expect(screen.queryByText('Messages · tool calls')).not.toBeInTheDocument())
    expect(fetch).toHaveBeenCalledWith(`/shares/${LINK_ID}`, expect.objectContaining({ method: 'DELETE' }))
    expect(screen.getByText(/No links yet/)).toBeInTheDocument()
  })

  it('says so when the list could not be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: { code: 'SHARE_FAILED', message: 'the links failed to load' } }),
        }),
      ),
    )
    dialogOf()

    expect(await screen.findByRole('alert')).toHaveTextContent('the links failed to load')
  })
})
