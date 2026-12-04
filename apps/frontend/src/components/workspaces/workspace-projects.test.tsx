import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { WorkspaceProjects } from './workspace-projects.tsx'

const workspace = {
  id: 'workspace-1',
  name: 'Platform',
  description: '',
  isDefault: false,
  allowAll: true,
  position: 0,
  approvalPolicy: { tools: {}, commands: [] },
}

const environment = {
  id: 'environment-1',
  name: 'Node',
  kind: 'docker-container',
  folder: '/home/dev/workspace',
  image: 'cake-harness/dev-env:dev',
  tooling: [],
  containerId: 'container-one',
  sshPort: 22_000,
  status: 'running',
  projects: [],
  createdAt: '2026-02-01T09:00:00.000Z',
  updatedAt: '2026-02-01T09:00:00.000Z',
}

const project = {
  id: 'project-1',
  workspaceId: workspace.id,
  environmentId: environment.id,
  name: 'chord-postgres',
  slug: 'chord-postgres',
  folder: 'chord-postgres',
  remoteUrl: 'https://github.com/Tctcl/chord-postgres.git',
  defaultBranch: 'main',
  archivedAt: null,
  createdAt: '2026-02-01T09:00:00.000Z',
  updatedAt: '2026-02-01T09:00:00.000Z',
}

const overview = (items: { id: string; title: string; kind: string }[] = []) => ({
  project: {
    id: project.id,
    name: project.name,
    folder: project.folder,
    remoteUrl: project.remoteUrl,
    defaultBranch: project.defaultBranch,
    areaCount: 0,
  },
  conversations: [
    {
      threadId: 'thread-1',
      title: 'Fix the KV cache path',
      agentName: 'Build',
      areaName: null,
      status: 'running',
      lastActivityAt: '2026-02-11T12:00:00.000Z',
      todos: { done: 1, total: 2 },
      subagents: { running: 0, total: 0 },
    },
  ],
  items: {
    goals: items.filter((item) => item.kind === 'goal').map((item) => row(item)),
    backlog: items.filter((item) => item.kind === 'backlog').map((item) => row(item)),
    ideas: [],
    notes: [],
    releases: [],
    tests: [],
  },
  areas: [],
})

const row = (item: { id: string; title: string }) => ({
  id: item.id,
  title: item.title,
  body: '',
  status: 'open',
  areaName: null,
  externalUrl: null,
  createdBy: 'Build',
  createdAt: '2026-02-10T09:00:00.000Z',
  metadata: {},
})

const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

afterEach(() => vi.unstubAllGlobals())

describe('WorkspaceProjects', () => {
  it('lists the projects, opens one and adds a backlog item inline', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = []
    let items: { id: string; title: string; kind: string }[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      const method = init?.method ?? 'GET'
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })

      if (url === '/environments') return Promise.resolve({ ok: true, json: () => Promise.resolve({ environments: [environment] }) })
      if (url === `/workspaces/${workspace.id}/projects`) return Promise.resolve({ ok: true, json: () => Promise.resolve({ projects: [project] }) })
      if (url === `/projects/${project.id}/overview`) return Promise.resolve({ ok: true, json: () => Promise.resolve(overview(items)) })
      if (url === `/projects/${project.id}/items` && method === 'POST') {
        const added = body as { kind: string; title: string }
        items = [...items, { id: 'item-1', title: added.title, kind: added.kind }]

        return Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve(row({ id: 'item-1', title: added.title })) })
      }

      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    }))

    render(<WorkspaceProjects workspace={workspace} onOpenThread={() => {}} onOpenProviders={() => {}} />)

    fireEvent.click(await screen.findByRole('button', { name: 'chord-postgres' }))
    expect(await screen.findByText('Fix the KV cache path')).toBeInTheDocument()

    const backlog = screen.getByLabelText('New backlog item')
    fireEvent.change(backlog, { target: { value: 'Fix the KV cache path' } })
    fireEvent.submit(backlog)

    await waitFor(() => {
      expect(calls.find((call) => call.url === `/projects/${project.id}/items` && call.method === 'POST')?.body)
        .toEqual({ kind: 'backlog', title: 'Fix the KV cache path' })
    })
  })

  it('creates a project by cloning a remote, with the mode the form offers', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      const method = init?.method ?? 'GET'
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })

      if (url === '/environments') return Promise.resolve({ ok: true, json: () => Promise.resolve({ environments: [environment] }) })
      if (url === `/workspaces/${workspace.id}/projects` && method === 'POST') {
        return Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve(project) })
      }
      if (url === `/workspaces/${workspace.id}/projects`) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ projects: [] }) })
      }

      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    }))

    render(<WorkspaceProjects workspace={workspace} onOpenThread={() => {}} onOpenProviders={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'New project' }))

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'chord-postgres' } })
    fireEvent.change(screen.getByLabelText('Remote URL'), {
      target: { value: 'https://github.com/Tctcl/chord-postgres.git' },
    })
    fireEvent.change(screen.getByLabelText('First area (optional)'), { target: { value: 'apps/backend' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
        name: 'chord-postgres',
        mode: 'clone',
        environmentId: environment.id,
        remoteUrl: 'https://github.com/Tctcl/chord-postgres.git',
        areaHint: 'apps/backend',
      })
    })
  })

  it('says what a project is when the workspace has none', async () => {
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(urlOf(input) === '/environments' ? { environments: [environment] } : { projects: [] }),
      })))

    render(<WorkspaceProjects workspace={workspace} onOpenThread={() => {}} onOpenProviders={() => {}} />)

    const empty = await screen.findByText('No projects in this workspace.')
    expect(empty).toBeInTheDocument()
    expect(within(document.body).getByText(/A project is one git repository/)).toBeInTheDocument()
  })

  it('points a project at another environment, and at none', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      const method = init?.method ?? 'GET'
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })

      if (url === '/environments') return Promise.resolve({ ok: true, json: () => Promise.resolve({ environments: [environment] }) })
      if (url === `/workspaces/${workspace.id}/projects`) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ projects: [project] }) })
      }
      if (url === `/projects/${project.id}/overview`) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(overview()) })
      }
      if (url === `/projects/${project.id}` && method === 'PATCH') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ...project, environmentId: null }) })
      }

      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    }))

    render(<WorkspaceProjects workspace={workspace} onOpenThread={() => {}} onOpenProviders={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'chord-postgres' }))
    await screen.findByText('Fix the KV cache path')

    // Where a project runs is one of its page's tabs now.
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }))
    const select = await screen.findByLabelText('Environment')
    await waitFor(() => expect(select).toHaveValue(environment.id))
    fireEvent.change(select, { target: { value: '' } })

    await waitFor(() => {
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ environmentId: null })
    })
  })
})
