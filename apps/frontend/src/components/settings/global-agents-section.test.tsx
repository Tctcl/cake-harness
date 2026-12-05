import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GlobalAgentsSection } from './global-agents-section.tsx'

const globalAgent = {
  id: 'build',
  projectId: null,
  name: 'Build',
  description: 'Builds and changes things: every tool available.',
  isDefault: true,
  allowAll: true,
  systemPromptAppend: '',
  instructions: '',
  credentialId: null,
  modelId: null,
  thinkingLevel: 'low' as const,
  approvalPolicy: { tools: {}, commands: [] },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const explore = {
  id: 'explore',
  projectId: null,
  name: 'Explore',
  description: 'Reads and reports.',
  allowAll: false,
  callableByAll: true,
  systemPromptAppend: '',
  instructions: '',
  credentialId: null,
  modelId: 'deepseek:model-1',
  thinkingLevel: 'low' as const,
  allowedModels: ['deepseek:model-1'],
  callableBy: [],
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const models = [
  {
    key: 'deepseek:model-1',
    id: 'deepseek:model-1',
    vendor: 'deepseek',
    name: 'Model 1',
    active: true,
    contextWindow: 1000,
    maxOutput: 100,
    costClass: 'exact' as const,
    offerings: [],
    route: { tiers: [], isDefault: true },
  },
]

afterEach(() => vi.unstubAllGlobals())

/** Every call the section makes, so a test can assert where a save went. */
const serve = (calls: { url: string; method: string; body?: unknown }[]): void => {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = init?.method ?? 'GET'
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown
    calls.push({ url, method, ...(body === undefined ? {} : { body }) })

    let result: unknown = {}
    if (url === '/agents' && method === 'GET') result = { agents: [globalAgent] }
    else if (url === '/agents?archived=true') result = { agents: [] }
    else if (url === '/agents' && method === 'POST') result = { ...globalAgent, id: 'new-agent', name: 'Reviewer' }
    else if (url === '/agents/subagents' && method === 'GET') result = { subagents: [explore] }
    else if (url === '/agents/subagents?archived=true') result = { subagents: [] }
    else if (url === '/models') result = { models }
    else if (url === '/tools') result = { tools: [{ id: 'read-id', name: 'read', description: 'Read a file' }] }
    else if (url.startsWith('/agents/') && url.endsWith('/grants')) result = method === 'GET' ? { tools: [], skills: [] } : body
    else if (url.startsWith('/agents/') && url.endsWith('/mcp')) result = method === 'GET' ? { servers: [] } : body
    else if (url === '/mcp/servers' || url === '/mcp/servers?archived=true') result = { servers: [] }

    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(result) })
  }))
}

describe('Global agents section', () => {
  it('lists the seeded global profiles and the global sub agents behind their own tab', async () => {
    serve([])
    render(<GlobalAgentsSection onOpenProviders={() => {}} />)

    expect(await screen.findByRole('button', { name: /Build/ })).toBeInTheDocument()
    expect(screen.getByText('Default')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Global sub agents' }))
    expect(await screen.findByRole('button', { name: /Explore/ })).toBeInTheDocument()
  })

  it('creates a profile the whole install shares, rather than one project’s', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = []
    serve(calls)
    render(<GlobalAgentsSection onOpenProviders={() => {}} />)

    fireEvent.click(await screen.findByRole('button', { name: 'New global agent' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Reviewer' } })
    const submit = screen.getByRole('button', { name: 'Create agent' })
    // The editor enables its save once the tool catalog has loaded.
    await waitFor(() => expect(submit).toBeEnabled())
    fireEvent.click(submit)

    await waitFor(() => {
      expect(calls.map((call) => `${call.method} ${call.url}`)).toContain('POST /agents')
    })
    const created = calls.find((call) => call.url === '/agents' && call.method === 'POST')
    expect(created?.body).toMatchObject({ name: 'Reviewer' })
    // The grants are saved against the profile's id, which is the same route a project-owned agent uses.
    await waitFor(() => {
      expect(calls.some((call) => call.url === '/agents/new-agent/grants' && call.method === 'PUT')).toBe(true)
    })
  })

  it('lets a global profile name the MCP servers it may use', async () => {
    serve([])
    render(<GlobalAgentsSection onOpenProviders={() => {}} />)

    fireEvent.click(await screen.findByRole('button', { name: /Build/ }))

    // A global agent carries its own MCP grants; its runs fall back to the project's auth and then the server's.
    const servers = await screen.findByRole('region', { name: 'MCP servers' })
    expect(within(servers).getByText(/No MCP server is catalogued yet/)).toBeInTheDocument()
  })
})
