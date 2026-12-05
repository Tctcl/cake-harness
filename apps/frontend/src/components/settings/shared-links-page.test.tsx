import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ShareLink } from '../../lib/share-api.ts'
import { DEFAULT_SHARE_SCOPE } from '../../lib/share-api.ts'
import { SharedLinksPage } from './shared-links-page.tsx'

const TOKEN = 'A'.repeat(43)

const linkOf = (overrides: Partial<ShareLink> = {}): ShareLink => ({
  id: '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80',
  token: TOKEN,
  kind: 'artifact',
  targetId: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f',
  targetName: 'build.png',
  scope: DEFAULT_SHARE_SCOPE,
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: null,
  revokedAt: null,
  ...overrides,
})

/** The list answers once, then a delete removes the row it was asked about. */
const stubFetch = (links: readonly ShareLink[]) => {
  const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'DELETE') return Promise.resolve({ ok: true, status: 204 })

    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ links }) })
  })
  vi.stubGlobal('fetch', fetch)

  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe('SharedLinksPage', () => {
  it('lists what each link opens, when it expires, and the URL it hands out', async () => {
    stubFetch([
      linkOf(),
      linkOf({
        id: '6e5f4a3b-2c1d-4e5f-8a9b-0c1d2e3f4a5b',
        token: 'B'.repeat(43),
        kind: 'conversation',
        targetName: 'Build the thing',
        scope: { toolCalls: true, subagents: false, artifacts: true, excludedArtifactIds: [] },
        expiresAt: '2026-02-01T00:00:00.000Z',
      }),
    ])

    render(<SharedLinksPage />)

    expect(await screen.findByText('Artifact · build.png')).toBeInTheDocument()
    expect(screen.getByText('Conversation · Build the thing · Messages · tool calls · files')).toBeInTheDocument()
    expect(screen.getByText(/^No expiry/)).toBeInTheDocument()
    expect(screen.getByText(/^Expires /)).toBeInTheDocument()
    expect(screen.getByText(new RegExp(`/s/${TOKEN}$`))).toBeInTheDocument()
  })

  it('revokes one link and takes it out of the list', async () => {
    const fetch = stubFetch([linkOf()])

    render(<SharedLinksPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke the link to build.png' }))

    await waitFor(() => expect(screen.queryByText('Artifact · build.png')).not.toBeInTheDocument())
    expect(fetch).toHaveBeenCalledWith(
      '/shares/5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(screen.getByText(/No links yet/)).toBeInTheDocument()
  })

  it('says so when there is nothing to show', async () => {
    stubFetch([])

    render(<SharedLinksPage />)

    expect(await screen.findByText(/No links yet/)).toBeInTheDocument()
  })
})
