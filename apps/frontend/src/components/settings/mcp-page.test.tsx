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

const workspace = { id: 'workspace-1', name: 'Platform', description: '', isDefault: false, allowAll: false, position: 0 }

interface Call {
  readonly url: string
  readonly method: string
  readonly body?: unknown
}

/** The routes the page reads and writes, with what the backend answers for each. */
const stubFetch = (calls: Call[]) => {
  const enabled: { serverId: string; defaultAuthId: string | null }[] = []
  let usage = { workspaces: [], agents: [] } as {
    workspaces: { id: string; name: string; defaultAuthId: string | null }[]
    agents: { id: string; name: string; workspaceId: string; authId: string | null }[]
  }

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
      if (url === '/mcp/servers/server-1/usage') return reply(usage)
      if (url === '/workspaces') return reply({ workspaces: [workspace] })
      if (url === '/workspaces/workspace-1/mcp' && method === 'GET') return reply({ servers: enabled })
      if (url === '/workspaces/workspace-1/mcp' && method === 'PUT') {
        enabled.splice(0, enabled.length, ...((body as { servers: typeof enabled }).servers ?? []))
        usage = {
          workspaces: enabled.map((link) => ({ id: workspace.id, name: workspace.name, defaultAuthId: link.defaultAuthId })),
          agents: usage.agents,
        }

        return reply({ servers: enabled })
      }
      if (url === '/agents/agent-1/mcp') return reply({ servers: [] })
      if (url === '/mcp/oauth/finish') return reply({ serverId: 'server-1', authId: 'auth-1' })

      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('Settings → MCP', () => {
  it('describes a server once, shows its auth methods, and enables it per workspace', async () => {
    const calls: Call[] = []
    stubFetch(calls)
    render(<McpPage />)

    // The server's own fields, then the two halves that hang off it.
    expect(await screen.findByDisplayValue('github')).toBeInTheDocument()
    expect(await screen.findByText('personal')).toBeInTheDocument()
    expect(screen.getByText('OAuth 2.1 · repo')).toBeInTheDocument()

    const used = await screen.findByRole('region', { name: 'Used by' })
    const toggle = within(used).getByRole('checkbox', { name: 'Platform' })
    expect(toggle).not.toBeChecked()

    fireEvent.click(toggle)

    await waitFor(() => {
      const saved = calls.find((call) => call.method === 'PUT' && call.url === '/workspaces/workspace-1/mcp')
      expect(saved?.body).toEqual({ servers: [{ serverId: 'server-1', defaultAuthId: null }] })
    })
    await waitFor(() => expect(within(used).getByRole('checkbox', { name: 'Platform' })).toBeChecked())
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
