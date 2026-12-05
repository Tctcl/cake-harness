import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatThread } from '../../lib/chat-api.ts'
import { ConversationRow } from './conversation-row.tsx'

const threadOf = (overrides: Partial<ChatThread> = {}): ChatThread => ({
  id: '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
  title: 'Build the thing',
  titleSource: 'user',
  agentId: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f',
  projectId: null,
  areaId: null,
  environmentId: null,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
  ...overrides,
})

/** The routes one row can reach: the rename and archive writes, the share list and a create. */
const stubFetch = (options: { readonly shares?: readonly unknown[] } = {}) => {
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (method === 'PATCH' && url.startsWith('/threads/')) {
      const body = JSON.parse(String(init?.body)) as { title: string | null }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ...threadOf(), title: body.title }),
      })
    }
    if (method === 'POST' && url.endsWith('/archive')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(threadOf()) })
    }
    if (url === '/shares' && method === 'GET') {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ links: options.shares ?? [] }) })
    }
    if (url === '/shares' && method === 'POST') {
      return Promise.resolve({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ id: 'link-1', token: 'A'.repeat(43), kind: 'conversation' }),
      })
    }
    // A conversation with one artifact, so the share dialog has something to leave out.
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

const rowOf = (onRenamed = vi.fn(), onArchived = vi.fn(), onSelect = vi.fn()) => {
  render(
    <ul>
      <ConversationRow
        thread={threadOf()}
        selected={false}
        onSelect={onSelect}
        onRenamed={onRenamed}
        onArchived={onArchived}
      />
    </ul>,
  )

  return { onRenamed, onArchived, onSelect }
}

/** Right-click, and answer the menu's items: what a person sees when they ask the row what it can do. */
const openContextMenu = async () => {
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Build the thing' }))

  return await screen.findAllByRole('menuitem')
}

const openButtonMenu = async () => {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Build the thing menu' }))

  return await screen.findAllByRole('menuitem')
}

afterEach(() => vi.unstubAllGlobals())

describe('a conversation row', () => {
  it('offers the same menu on a right click and from its ⋯ button', async () => {
    stubFetch()
    rowOf()

    const byRightClick = (await openContextMenu()).map((item) => item.textContent)
    expect(byRightClick).toEqual(['Rename', 'Share…', 'Manage sharing…', 'Archive'])

    // Nothing that does not work: every item above maps to a route the backend serves.
    for (const item of await screen.findAllByRole('menuitem')) expect(item).toBeEnabled()
  })

  it('offers the same items from the button that appears on hover', async () => {
    stubFetch()
    rowOf()

    const byButton = (await openButtonMenu()).map((item) => item.textContent)

    expect(byButton).toEqual(['Rename', 'Share…', 'Manage sharing…', 'Archive'])
  })

  it('opens the conversation when its title is clicked', () => {
    stubFetch()
    const { onSelect } = rowOf()

    fireEvent.click(screen.getByRole('button', { name: 'Build the thing' }))

    expect(onSelect).toHaveBeenCalledWith('2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f')
  })

  it('renames in the row, through the rename route, and reports the new name', async () => {
    const fetch = stubFetch()
    const { onRenamed } = rowOf()

    fireEvent.click((await openContextMenu()).find((item) => item.textContent === 'Rename') as HTMLElement)
    const input = await screen.findByRole('textbox', { name: 'Conversation title' })
    expect(input).toHaveValue('Build the thing')

    fireEvent.change(input, { target: { value: 'Rename me' } })
    fireEvent.submit(input)

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/threads/2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ title: 'Rename me' }) }),
      ),
    )
    await waitFor(() => expect(onRenamed).toHaveBeenCalledWith(expect.objectContaining({ title: 'Rename me' })))
    expect(screen.getByRole('button', { name: 'Build the thing' })).toBeInTheDocument()
  })

  it('archives through its own route and tells the list the row is gone', async () => {
    const fetch = stubFetch()
    const { onArchived } = rowOf()

    fireEvent.click((await openButtonMenu()).find((item) => item.textContent === 'Archive') as HTMLElement)

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/threads/2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f/archive',
        expect.objectContaining({ method: 'POST' }),
      ),
    )
    await waitFor(() => expect(onArchived).toHaveBeenCalledWith('2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'))
  })

  it('opens the share dialog with the scope choices on Share…', async () => {
    stubFetch()
    rowOf()

    fireEvent.click((await openButtonMenu()).find((item) => item.textContent === 'Share…') as HTMLElement)

    expect(await screen.findByRole('dialog', { name: 'Share this conversation' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'What the link shows' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /^Tool calls/ })).not.toBeChecked()

    // The files are listed once the link is allowed to carry any, so a single one can be left out.
    fireEvent.click(screen.getByRole('checkbox', { name: /^Artifacts and files/ }))
    expect(await screen.findByRole('checkbox', { name: /build\.png/ })).toBeChecked()
  })

  it('lists the conversation’s own links on Manage sharing…', async () => {
    stubFetch({
      shares: [
        {
          id: '6e5f4a3b-2c1d-4e5f-8a9b-0c1d2e3f4a5b',
          token: 'B'.repeat(43),
          kind: 'conversation',
          targetId: '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
          targetName: 'Build the thing',
          scope: { toolCalls: false, subagents: false, artifacts: false, excludedArtifactIds: [] },
          createdAt: '2026-01-01T00:00:00.000Z',
          expiresAt: null,
          revokedAt: null,
        },
        {
          id: '7f6a5b4c-3d2e-4f60-9b1c-2d3e4f5a6b7c',
          token: 'C'.repeat(43),
          kind: 'conversation',
          targetId: '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e',
          targetName: 'Another conversation',
          scope: { toolCalls: true, subagents: false, artifacts: false, excludedArtifactIds: [] },
          createdAt: '2026-01-01T00:00:00.000Z',
          expiresAt: null,
          revokedAt: null,
        },
      ],
    })
    rowOf()

    fireEvent.click((await openButtonMenu()).find((item) => item.textContent === 'Manage sharing…') as HTMLElement)

    expect(await screen.findByRole('dialog', { name: 'Manage sharing' })).toBeInTheDocument()
    expect(await screen.findByText('Messages')).toBeInTheDocument()
    // The other conversation's link is not this row's to show.
    expect(screen.queryByText(/tool calls/)).not.toBeInTheDocument()
  })

  it('says so when a rename is refused, and keeps the old name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: { code: 'THREAD_FAILED', message: 'the title was not saved' } }),
        }),
      ),
    )
    const onRenamed = vi.fn()
    rowOf(onRenamed)

    fireEvent.click((await openContextMenu()).find((item) => item.textContent === 'Rename') as HTMLElement)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Conversation title' }), {
      target: { value: 'Nope' },
    })
    fireEvent.submit(screen.getByRole('textbox', { name: 'Conversation title' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('the title was not saved')
    expect(onRenamed).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Build the thing' })).toBeInTheDocument()
  })
})
