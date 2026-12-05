import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { McpPage } from './mcp-page.tsx'

const server = {
  id: 'server-1',
  name: 'github',
  description: 'Issues and pull requests',
  icon: '🐙',
  transport: 'http',
  command: null,
  args: [],
  cwd: null,
  url: 'https://api.githubcopilot.com/mcp',
  env: {},
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const auths = [
  {
    id: 'auth-1',
    serverId: 'server-1',
    label: 'personal',
    kind: 'oauth',
    headerName: null,
    envName: null,
    hasSecret: true,
    oauth: {
      authorizationEndpoint: 'https://auth.example.com/authorize',
      tokenEndpoint: 'https://auth.example.com/token',
      registrationEndpoint: 'https://auth.example.com/register',
      clientId: 'client-1',
      resource: 'https://api.githubcopilot.com/mcp',
      scopes: ['repo'],
      expiresAt: null,
    },
    status: 'ok',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
]

interface Call {
  readonly url: string
  readonly method: string
  readonly body?: unknown
}

/** The routes the page reads and writes, with what the backend answers for each. */
const stubFetch = (calls: Call[]) => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body))
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })

      const reply = (payload: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) })

      if (url === '/mcp/servers') return reply({ servers: [server] })
      if (url === '/mcp/servers?archived=true') return reply({ servers: [] })
      if (url === '/mcp/servers/server-1/auths') return reply({ auths })
      if (url === '/mcp/servers/server-1/usage') {
        // A project enables a server on its own page; this line only reports what is already enabled.
        return reply({ projects: [{ id: 'project-1', name: 'Platform', authId: null }], agents: [] })
      }
      if (url === '/agents/agent-1/mcp') return reply({ servers: [] })
      if (url === '/mcp/oauth/finish') return reply({ serverId: 'server-1', authId: 'auth-1' })
      if (url === '/mcp/servers/server-1/auths' && method === 'POST') return reply(auths[0])
      if (url === '/mcp/servers/server-1/auths/auth-1' && method === 'PATCH') return reply(auths[0])

      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('Settings → MCP', () => {
  it('describes a server once, shows its auth methods, and reports the projects that enable it', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    render(<McpPage />)

    // The server's own fields, then the two halves that hang off it.
    expect(await screen.findByDisplayValue('github')).toBeInTheDocument()
    expect(await screen.findByText('personal')).toBeInTheDocument()
    expect(screen.getByText('OAuth 2.1 · repo')).toBeInTheDocument()

    const used = await screen.findByRole('region', { name: 'Used by' })
    // No enable switch here: the project's own page is where a server is enabled for its agents.
    expect(within(used).getByText('Platform')).toBeInTheDocument()
    expect(within(used).getByText('the server’s only auth, if it has one')).toBeInTheDocument()
    expect(within(used).queryByRole('checkbox')).toBeNull()
  })

  it('stores a client ID and secret for a server that does not register clients', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    render(<McpPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Add auth method' }))
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'sso' } })
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'oauth' } })
    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'cake-client' } })
    fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'client_s3cret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add auth method' }))

    const created = calls.find((call) => call.method === 'POST' && call.url === '/mcp/servers/server-1/auths')
    expect(created?.body).toMatchObject({ label: 'sso', kind: 'oauth', clientId: 'cake-client' })
    // Sent once, write-only: the field is cleared once the row exists, so nothing can read it back.
    expect(created?.body).toMatchObject({ clientSecret: 'client_s3cret' })
    await waitFor(() => expect(screen.queryByDisplayValue('client_s3cret')).toBeNull())
  })

  it('changes the stored client without resending a secret it cannot read back', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    render(<McpPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Client credentials' }))
    const panel = screen.getByText(/The client this sign-in uses/).parentElement as HTMLElement
    fireEvent.change(within(panel).getByLabelText('Client ID'), { target: { value: 'replacement-client' } })
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))

    const patched = calls.find((call) => call.method === 'PATCH' && call.url === '/mcp/servers/server-1/auths/auth-1')
    // No secret was typed, so none is sent: the stored one stays.
    expect(patched?.body).toEqual({ clientId: 'replacement-client' })
  })

  it('finishes a sign-in the server redirected back with, then clears the query', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    window.history.replaceState(null, '', '/settings/mcp?code=code-1&state=state-1')

    render(<McpPage />)

    await screen.findByText('The MCP sign-in is complete.')
    const finished = calls.find((call) => call.url === '/mcp/oauth/finish')
    expect(finished?.body).toEqual({ code: 'code-1', state: 'state-1' })
    // One use: the code is out of the address bar before anything reloads.
    expect(window.location.pathname).toBe('/settings/mcp')
    expect(window.location.search).toBe('')
  })
})
