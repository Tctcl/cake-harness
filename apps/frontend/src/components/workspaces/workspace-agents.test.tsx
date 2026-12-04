import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { WorkspaceAgents } from './workspace-agents.tsx'

const workspace = {
  id: 'workspace-1',
  name: 'General',
  description: '',
  isDefault: true,
  allowAll: true,
  position: 0,
  approvalPolicy: { tools: {}, commands: [] },
}

const agent = {
  id: 'agent-1',
  workspaceId: workspace.id,
  name: 'General',
  description: 'Default profile',
  isDefault: true,
  allowAll: false,
  systemPromptAppend: 'Help.',
  instructions: '',
  credentialId: null,
  modelId: null,
  thinkingLevel: 'low' as const,
}

const subagent = {
  id: 'subagent-1',
  workspaceId: workspace.id,
  name: 'Reviewer',
  description: 'Reviews changes',
  allowAll: true,
  systemPromptAppend: '',
  instructions: '',
  credentialId: null,
  modelId: 'model-1',
  thinkingLevel: 'high' as const,
  allowedModels: ['model-1'],
  callableBy: [agent.id],
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const tools = [
  { id: 'read-id', name: 'read', description: 'Read a file' },
  { id: 'write-id', name: 'write', description: 'Write a file' },
  { id: 'web-id', name: 'web_fetch', description: 'Fetch a page' },
]

afterEach(() => vi.unstubAllGlobals())

/** The one merged list the pickers read; a single model is enough for a grants test. */
const MODELS = [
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

describe('WorkspaceAgents tools', () => {
  it('greys environment tools in General and saves agent grants', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })

      let result: unknown = {}
      if (url === '/workspaces/workspace-1/agents?archived=true') result = { agents: [] }
      else if (url === '/workspaces/workspace-1/subagents?archived=true') result = { subagents: [] }
      else if (url === '/workspaces/workspace-1/subagents') result = { subagents: [subagent] }
      else if (url === '/workspaces/workspace-1/agents') result = method === 'GET' ? { agents: [agent] } : agent
      else if (url === '/workspaces/workspace-1/agents/agent-1') result = agent
      else if (url === '/models') result = { models: MODELS }
      else if (url === '/tools') result = { tools }
      else if (url === '/agents/agent-1/grants') {
        result = method === 'GET'
          ? { tools: ['read-id', 'web-id'], skills: ['skill-1'] }
          : body
      } else if (url === '/agents/agent-1/mcp') {
        result = method === 'GET' ? { servers: [] } : body
      } else if (url === '/workspaces/workspace-1/mcp') {
        result = { servers: [] }
      }

      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(result) })
    }))

    render(<WorkspaceAgents workspace={workspace} onOpenProviders={() => {}} onOpenAgents={() => {}} />)

    const read = await screen.findByRole('checkbox', { name: 'read' })
    const write = screen.getByRole('checkbox', { name: 'write' })
    const web = screen.getByRole('checkbox', { name: 'web_fetch' })
    expect(read).toBeDisabled()
    expect(write).toBeDisabled()
    expect(web).toBeEnabled()
    expect(screen.getByText('Can delegate to: Reviewer')).toBeInTheDocument()
    expect(screen.getAllByText('Unavailable to General’s agent')).toHaveLength(2)

    fireEvent.click(web)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      const saved = calls.find((call) => call.method === 'PUT' && call.url === '/agents/agent-1/grants')
      expect(saved?.body).toEqual({ tools: ['read-id'], skills: ['skill-1'] })
    })
  })

  it('keeps showing the saved values after a save instead of the ones before it', async () => {
    let stored = { ...agent }
    let saved = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'

      let result: unknown = {}
      if (url === '/workspaces/workspace-1/agents?archived=true') result = { agents: [] }
      else if (url === '/workspaces/workspace-1/subagents?archived=true') result = { subagents: [] }
      else if (url === '/workspaces/workspace-1/subagents') result = { subagents: [subagent] }
      else if (url === '/workspaces/workspace-1/agents') {
        // The reload after a save takes a network round trip in the app; without it the stale list never shows.
        if (saved) await new Promise((resolve) => setTimeout(resolve, 100))
        result = { agents: [stored] }
      } else if (url === '/workspaces/workspace-1/agents/agent-1' && method === 'PATCH') {
        stored = { ...stored, ...(JSON.parse(String(init?.body)) as Partial<typeof agent>) }
        saved = true
        result = stored
      } else if (url === '/models') result = { models: MODELS }
      else if (url === '/tools') result = { tools }
      else if (url === '/agents/agent-1/grants') result = { tools: [], skills: [] }
      else if (url === '/agents/agent-1/mcp') result = { servers: [] }
      else if (url === '/workspaces/workspace-1/mcp') result = { servers: [] }

      return { ok: true, status: 200, json: () => Promise.resolve(result) }
    }))

    render(<WorkspaceAgents workspace={workspace} onOpenProviders={() => {}} onOpenAgents={() => {}} />)

    // Save refuses until the agent's tool grants have loaded, so wait for the tool list first.
    await screen.findByRole('checkbox', { name: 'web_fetch' })
    const description = screen.getByLabelText('Description')
    fireEvent.change(description, { target: { value: 'Answers anything' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(stored.description).toBe('Answers anything'))
    // Past the delayed reload: the editor must show what was saved, not what it held before.
    await new Promise((resolve) => setTimeout(resolve, 300))
    await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue('Answers anything'))
  })
})

describe('WorkspaceAgents with a global profile', () => {
  it('lists a global agent read-only, names what this workspace cannot offer, and links to Settings', async () => {
    const opened: number[] = []
    const globalAgent = {
      ...agent,
      id: 'global-1',
      workspaceId: null,
      name: 'Build',
      description: 'Builds and changes things: every tool available.',
      isDefault: true,
    }
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

      let result: unknown = {}
      if (url === '/workspaces/workspace-1/agents') result = { agents: [globalAgent] }
      else if (url.endsWith('?archived=true')) result = { agents: [], subagents: [] }
      else if (url === '/workspaces/workspace-1/subagents') result = { subagents: [] }
      else if (url === '/models') result = { models: MODELS }
      else if (url === '/agents/global-1/grants') result = { tools: [], skills: ['skill-2'] }
      else if (url === '/workspaces/workspace-1/grants') result = { allowAll: false, grants: { skills: [] } }
      else if (url === '/skills') result = { entries: [{ id: 'skill-2', name: 'deploy-notes' }] }

      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(result) })
    }))

    render(
      <WorkspaceAgents workspace={workspace} onOpenProviders={() => {}} onOpenAgents={() => opened.push(1)} />,
    )

    expect(await screen.findByRole('button', { name: /Build/ })).toHaveTextContent('Global')
    // The first item is opened by the list, and a global profile opens read-only.
    expect(await screen.findByText('Unavailable in this workspace')).toBeInTheDocument()
    expect(screen.getByText('deploy-notes')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit in Settings' }))
    expect(opened).toHaveLength(1)
  })
})
