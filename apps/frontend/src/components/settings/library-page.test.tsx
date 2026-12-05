import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LibraryPage } from './library-page.tsx'

/**
 * The Library page over the routes the backend serves. The fetch stub is the network boundary, not the code under test:
 * `src/library/library.test.ts` proves each of these routes exists and answers, so what is checked here is that the page
 * asks the right one and renders what comes back.
 */
interface Call {
  readonly url: string
  readonly method: string
  readonly body?: unknown
}

const card = (overrides: Record<string, unknown>) => ({
  kind: 'agent',
  name: 'build',
  title: 'Build',
  description: 'Builds things',
  tags: ['dev'],
  author: { name: 'Cake' },
  license: 'MIT',
  runsCode: false,
  trust: 'first-party',
  latest: '1.0.0',
  versions: [{ version: '1.0.0', verified: false }],
  source: 'https://pantry.example/index.json',
  sourceUrl: 'https://github.com/Tctcl/cake-pantry/tree/main/agents/build',
  installedVersion: null,
  ...overrides,
})

const installed = {
  install: {
    id: 'install-1',
    kind: 'agent',
    localId: 'agent-1',
    name: 'build',
    source: 'https://pantry.example/index.json',
    sourceUrl: 'https://github.com/Tctcl/cake-pantry/tree/main/agents/build',
    version: '1.0.0',
    commit: 'a'.repeat(40),
    trust: 'first-party',
    installedAt: '2026-01-01T00:00:00Z',
  },
  update: {
    install: { name: 'build', version: '1.0.0' },
    latestVersion: '1.1.0',
    trust: 'first-party',
    changelog: [{ version: '1.1.0', section: '## 1.1.0\n\n- builds more things' }],
    changes: ['tools: added grep'],
  },
}

const stubFetch = (calls: Call[], overrides: { readonly installs?: unknown } = {}) => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body))
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })
      const reply = (payload: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) })

      if (url.startsWith('/library?') || url === '/library') {
        return reply({
          items: [
            card({}),
            card({
              kind: 'skill',
              name: 'pdf',
              title: 'PDF',
              description: 'Reads PDFs',
              runsCode: true,
              trust: 'verified',
              latest: '2.0.0',
              versions: [{ version: '2.0.0', verified: true }],
            }),
            card({
              kind: 'recipe',
              name: 'ship-it',
              title: 'Ship it',
              description: 'Installs a shipping stack',
              latest: '1.0.0',
            }),
          ],
          sources: [{ url: 'https://pantry.example/index.json', ok: true, items: 2, error: null }],
          settings: { indexPath: 'https://pantry.example/index.json', sources: [], firstPartyOnly: false },
        })
      }
      if (url === '/library/items/agent/build') {
        return reply(card({ readme: '# Build\n\nIt builds the thing you asked for.', files: ['AGENT.md'] }))
      }
      if (url === '/library/installed') return reply({ items: [installed] })
      if (url === '/library/settings') {
        return reply({ indexPath: 'https://pantry.example/index.json', sources: [], firstPartyOnly: false })
      }
      if (url === '/library/installs') {
        return reply({
          install: installed.install,
          created: { kind: 'agent', id: 'agent-1' },
          trust: 'first-party',
          warnings: [],
          ...(overrides.installs === undefined ? {} : { warnings: overrides.installs as string[] }),
        })
      }
      if (url === '/library/updates') {
        return reply({ install: { ...installed.install, version: '1.1.0' }, created: { kind: 'agent', id: 'agent-1' }, trust: 'first-party', warnings: [] })
      }
      if (url === '/library/settings' && method === 'PUT') return reply({ indexPath: '', sources: [], firstPartyOnly: true })

      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: { code: 'not_found' } }) })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Settings → Library', () => {
  it('lists what the pantry publishes with its trust badge and its code warning', async () => {
    stubFetch([])
    render(<LibraryPage />)

    expect(await screen.findByText('Build')).toBeInTheDocument()
    expect(screen.getByText('PDF')).toBeInTheDocument()
    // The badge word the card carries, and the warning next to the item that runs code.
    expect(screen.getAllByText('First-party').length).toBeGreaterThan(0)
    expect(screen.getByText('Verified')).toBeInTheDocument()
    expect(screen.getByText('Runs code in the environment it is used from.')).toBeInTheDocument()
    expect(screen.getByText('Recipes are coming soon.')).toBeInTheDocument()
  })

  it('installs a first-party item straight away and asks first for one that runs code', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    render(<LibraryPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Install Build' }))
    await waitFor(() => {
      expect(calls.some((call) => call.url === '/library/installs' && call.method === 'POST')).toBe(true)
    })
    expect(calls.find((call) => call.url === '/library/installs')?.body).toEqual({ kind: 'agent', name: 'build', confirm: false })

    // The verified skill runs code, so its Install opens the confirmation before anything is written.
    fireEvent.click(screen.getByRole('button', { name: 'Install PDF' }))
    const dialog = await screen.findByRole('dialog', { name: 'Install PDF?' })
    expect(within(dialog).getByText(/it runs code/)).toBeInTheDocument()
    expect(within(dialog).getByText(/verified/)).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm installing PDF' }))
    await waitFor(() => {
      expect(calls.filter((call) => call.url === '/library/installs')).toHaveLength(2)
    })
    expect(calls.filter((call) => call.url === '/library/installs')[1]?.body).toEqual({
      kind: 'skill',
      name: 'pdf',
      confirm: true,
    })
  })

  it('opens an item with its README, its requirements and a link to where it is published', async () => {
    stubFetch([])
    render(<LibraryPage />)

    fireEvent.click((await screen.findAllByRole('button', { name: 'Details' }))[0] as HTMLElement)
    const detail = await screen.findByRole('region', { name: 'Build details' })

    expect(within(detail).getByText('It builds the thing you asked for.')).toBeInTheDocument()
    expect(within(detail).getByRole('link', { name: /cake-pantry/ })).toHaveAttribute(
      'href',
      'https://github.com/Tctcl/cake-pantry/tree/main/agents/build',
    )
    expect(within(detail).getByText('Cake')).toBeInTheDocument()
    expect(within(detail).getByText('1.0.0')).toBeInTheDocument()
  })

  it('reports an update with what changed and takes it, or stays on the installed version', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    render(<LibraryPage />)

    fireEvent.click(await screen.findByRole('tab', { name: 'Installed' }))
    expect(await screen.findByText('Update available: 1.1.0 (installed 1.0.0).')).toBeInTheDocument()
    expect(screen.getByText('tools: added grep')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    await waitFor(() => {
      expect(calls.find((call) => call.url === '/library/updates')?.body).toEqual({
        kind: 'agent',
        name: 'build',
        confirm: true,
      })
    })

    // Staying is the other answer: no request, and the notice replaces the buttons.
    fireEvent.click(await screen.findByRole('button', { name: 'Stay on 1.0.0' }))
    expect(await screen.findByText('Staying on 1.0.0.')).toBeInTheDocument()
    expect(calls.filter((call) => call.url === '/library/updates')).toHaveLength(1)
  })

  it('stores the first-party-only setting and offers a custom source', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    render(<LibraryPage />)

    fireEvent.click(await screen.findByRole('tab', { name: 'Sources' }))
    const toggle = await screen.findByRole('checkbox', { name: /Only show items the pantry itself publishes/ })
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PUT' && call.url === '/library/settings')?.body).toEqual({
        firstPartyOnly: true,
      })
    })

    fireEvent.change(screen.getByLabelText('Add an index URL'), { target: { value: 'https://example.com/index.json' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }))
    await waitFor(() => {
      const puts = calls.filter((call) => call.method === 'PUT' && call.url === '/library/settings')
      expect(puts.at(-1)?.body).toEqual({ sources: ['https://example.com/index.json'] })
    })
  })
})
