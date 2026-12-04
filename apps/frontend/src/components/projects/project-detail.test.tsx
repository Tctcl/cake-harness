import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Project, ProjectOverview } from '../../lib/project-api.ts'
import { ProjectDetail } from './project-detail.tsx'

const project: Project = {
  id: 'project-a',
  workspaceId: 'workspace-1',
  environmentId: 'env-1',
  name: 'Chord',
  slug: 'chord',
  folder: 'chord',
  remoteUrl: 'https://github.com/acme/chord',
  defaultBranch: 'main',
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const overview: ProjectOverview = {
  project: {
    id: project.id,
    name: project.name,
    folder: project.folder,
    remoteUrl: project.remoteUrl,
    defaultBranch: project.defaultBranch,
    areaCount: 0,
  },
  conversations: [],
  items: { goals: [], backlog: [], ideas: [], notes: [], releases: [], tests: [] },
  areas: [],
}

const workspace = {
  id: 'workspace-1',
  name: 'General',
  description: '',
  isDefault: true,
  allowAll: true,
  position: 0,
  approvalPolicy: { tools: {}, commands: [] },
}

/** A shared row, one this project hid, one of this project's own, and one from another project. */
const capabilities = {
  agents: [
    { id: 'agent-shared', projectId: null, workspaceId: null, name: 'Build', description: '', allowAll: true, archivedAt: null, excluded: false, owned: false },
    { id: 'agent-own', projectId: 'project-a', workspaceId: 'workspace-1', name: 'Chord review', description: '', allowAll: false, archivedAt: null, excluded: false, owned: true },
  ],
  skills: [
    { id: 'skill-shared', projectId: null, name: 'deploy', description: '', archivedAt: null, excluded: true, owned: false },
  ],
  mcp: [
    {
      id: 'server-shared',
      projectId: null,
      name: 'chord-docs',
      description: '',
      icon: null,
      transport: 'http',
      archivedAt: null,
      excluded: false,
      owned: false,
      auths: [
        { id: 'auth-work', label: 'work' },
        { id: 'auth-home', label: 'home' },
      ],
      authId: 'auth-home',
    },
  ],
}

interface Call {
  readonly url: string
  readonly method: string
  readonly body?: unknown
}

const stub = (calls: Call[]): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown)
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })

      const result: unknown = url === '/projects/project-a/capabilities' ? capabilities : {}
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(result) })
    }),
  )
}

afterEach(() => vi.unstubAllGlobals())

const renderPage = (calls: Call[]) => {
  stub(calls)
  render(
    <ProjectDetail
      project={{ ...overview.project, environmentId: project.environmentId }}
      overview={overview}
      environments={[{ id: 'env-1', name: 'General', folder: 'general' } as never]}
      workspace={workspace}
      onChanged={() => {}}
      onOpenThread={() => {}}
      onOpenProviders={() => {}}
    />,
  )
}

describe('project page tabs', () => {
  it('opens on the overview and switches to the agents the project may pick', async () => {
    const calls: Call[] = []
    renderPage(calls)

    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: 'Agents' }))

    // A shared profile and a project-owned one are both listed, and told apart.
    expect(await screen.findByText('Build')).toBeInTheDocument()
    expect(screen.getByText('Chord review')).toBeInTheDocument()
    expect(screen.getByText('Shared')).toBeInTheDocument()
    expect(screen.getByText('This project')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New agent' })).toBeInTheDocument()
  })

  it('hides a shared profile by exclusion, which the page posts as a toggle and not as an edit', async () => {
    const calls: Call[] = []
    renderPage(calls)
    fireEvent.click(screen.getByRole('tab', { name: 'Agents' }))

    const [toggle] = await screen.findAllByRole('button', { name: 'Offered' }) as [HTMLElement]
    fireEvent.click(toggle)

    await waitFor(() => {
      const written = calls.find((call) => call.method === 'PUT' && call.url.startsWith('/projects/project-a/exclusions/'))
      expect(written?.url).toBe('/projects/project-a/exclusions/agents/agent-shared')
      expect(written?.body).toEqual({ excluded: true })
    })
  })

  it('shows an excluded skill with its toggle off, and brings it back in one click', async () => {
    const calls: Call[] = []
    renderPage(calls)
    fireEvent.click(screen.getByRole('tab', { name: 'Skills' }))

    const toggle = await screen.findByRole('button', { name: 'Hidden — offer again' })
    fireEvent.click(toggle)

    await waitFor(() => {
      const written = calls.find((call) => call.method === 'PUT' && call.url.startsWith('/projects/project-a/exclusions/'))
      expect(written?.url).toBe('/projects/project-a/exclusions/skills/skill-shared')
      expect(written?.body).toEqual({ excluded: false })
    })
  })

  it('picks which auth a shared MCP server uses in this project, and clears it back to the workspace default', async () => {
    const calls: Call[] = []
    renderPage(calls)
    fireEvent.click(screen.getByRole('tab', { name: 'MCP' }))

    const select = await screen.findByLabelText('Auth of chord-docs in this project')
    expect(select).toHaveValue('auth-home')

    fireEvent.change(select, { target: { value: 'auth-work' } })
    await waitFor(() => {
      const written = calls.find((call) => call.method === 'PUT' && call.url === '/projects/project-a/mcp/server-shared/auth')
      expect(written?.body).toEqual({ authId: 'auth-work' })
    })

    fireEvent.change(select, { target: { value: '' } })
    await waitFor(() => {
      const written = calls
        .filter((call) => call.url === '/projects/project-a/mcp/server-shared/auth')
        .at(-1)
      expect(written?.body).toEqual({ authId: null })
    })
  })

  it('shows where the project lives and can archive it from the settings tab', async () => {
    const calls: Call[] = []
    renderPage(calls)
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }))

    expect(await screen.findByText('What this project is, and where its conversations run.')).toBeInTheDocument()
    expect(screen.getByText('https://github.com/acme/chord')).toBeInTheDocument()
    expect(screen.getByLabelText('Environment')).toHaveValue('env-1')

    fireEvent.click(screen.getByRole('button', { name: 'Archive this project' }))
    await waitFor(() => {
      expect(calls.some((call) => call.method === 'POST' && call.url === '/projects/project-a/archive')).toBe(true)
    })
  })
})
