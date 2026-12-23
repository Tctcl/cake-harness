import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App.tsx'

// xterm needs a real canvas and matchMedia, neither of which jsdom provides; the panel tests only the chrome.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    loadAddon() {}
    open() {}
    writeln() {}
    dispose() {}
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))

const GENERAL_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'
const OTHER_ID = '5d4e3f6a-7b8c-4d0e-9f1a-2b3c4d5e6f70'

const project = (id: string, name: string, slug: string, position: number) => ({
  id,
  name,
  slug,
  folder: slug,
  position,
  environmentId: null,
  remoteUrl: null,
  defaultBranch: 'main',
  approvalPolicy: null,
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const projects = [
  project(GENERAL_ID, 'General', 'general', 0),
  project(OTHER_ID, 'Platform', 'platform', 1),
]

const agents = [
  {
    id: 'ag1',
    projectId: null,
    name: 'Generalist',
    description: 'The default profile',
    isDefault: true,
    allowAll: true,
    systemPromptAppend: '',
    instructions: '',
    modelId: null,
    thinkingLevel: 'medium',
  },
]

const threads = [
  {
    id: 'a1',
    title: 'General chat',
    titleSource: 'user',
    agentId: 'ag1',
    projectId: GENERAL_ID,
    areaId: null,
    environmentId: null,
    permissionMode: 'ask',
    overrides: { modelId: null, thinkingLevel: null },
  },
  {
    id: 'b1',
    title: 'Platform chat',
    titleSource: 'user',
    agentId: 'ag2',
    projectId: OTHER_ID,
    areaId: null,
    environmentId: null,
    permissionMode: 'ask',
    overrides: { modelId: null, thinkingLevel: null },
  },
]

const reply = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) })

function stubBackend() {
  return vi.fn((path: string, init?: RequestInit) => {
    // The sidebar's headings: one read of the live projects, and the whole order at once when it is rearranged.
    if (path === '/projects') return reply({ projects })
    if (path === '/projects/order') {
      const body = JSON.parse(String(init?.body)) as { order: string[] }

      return reply({
        projects: body.order.map((id, position) => ({
          ...projects.find((candidate) => candidate.id === id),
          position,
        })),
      })
    }
    if (path.endsWith('/overview')) {
      return reply({
        project: {
          id: GENERAL_ID,
          name: 'General',
          folder: 'general',
          remoteUrl: null,
          defaultBranch: 'main',
          areaCount: 0,
        },
        conversations: [],
        areas: [],
        items: { goals: [], backlog: [], ideas: [], notes: [], releases: [], tests: [] },
      })
    }
    if (path.startsWith('/projects/') && path.endsWith('/agents')) return reply({ agents })
    // A project's own catalog and the shared rows it may hide: one agent, enabled.
    if (path.endsWith('/capabilities')) {
      return reply({
        agents: [
          {
            id: 'ag1',
            projectId: GENERAL_ID,
            name: 'Generalist',
            description: '',
            archivedAt: null,
            excluded: false,
            owned: false,
            allowAll: true,
          },
        ],
        skills: [],
        mcp: [],
      })
    }
    // Account, which the user menu opens, reads the git identity and whether there are other accounts.
    if (path === '/account/git') return reply({ name: 'Cake', email: 'cake@example.com' })
    if (path === '/account/second-factor') return reply({ enabled: false })
    // The MCP section and the panel's MCP count read their own routes; an install with no server is a valid state.
    if (path.startsWith('/mcp/servers')) return reply({ servers: [] })
    if (path.endsWith('/mcp')) return reply({ servers: [] })
    if (path === '/settings/ssh') return reply({ host: 'cake.example.com', portRange: { first: 22000, last: 22999 } })
    // No environment is a valid state: a conversation that runs nowhere shows only its environment-free tools.
    if (path.endsWith('/environments')) return reply({ environments: [] })
    // Grants before the agent list: both live under /agents, and the panel reads them separately.
    if (path.endsWith('/grants')) {
      return reply({ tools: ['t1', 't2'], skills: [], mcpServers: [] })
    }
    if (path.includes('/subagents')) return reply({ subagents: [] })
    if (path.endsWith('/agents')) return reply({ agents })
    if (path.includes('/messages')) return reply({ messages: [], nextCursor: null })
    // The settings window reads the app's own settings and the keys this account may spend; it has neither.
    if (path === '/settings') {
      return reply({
              requireTwoFactor: false,
        systemPrompt: '',
        defaultSystemPrompt: '',
        subagentSystemPrompt: '',
        defaultSubagentSystemPrompt: '',
        backgroundModel: [],
        addCoAuthor: false,
        coAuthorName: '',
        coAuthorEmail: '',
      })
    }
    if (path === '/providers/logins') return reply({ methods: [] })
    // The one merged list: the pickers and the agent editor read it, so a fixture with no model would hide the editor.
    if (path === '/models') {
      return reply({
        models: [
          {
            key: 'deepseek:deepseek-v4.1-flash',
            name: 'DeepSeek Flash',
            vendor: 'deepseek',
            active: true,
            contextWindow: 1000,
            maxOutput: 100,
            costClass: 'exact',
            offerings: [],
            route: { tiers: [], isDefault: true },
          },
        ],
      })
    }
    // The catalogue the Providers tab and the credentials page read; one addable provider is enough to draw both.
    if (path === '/providers') {
      return reply({
        providers: [
          {
            id: 'opencode-go',
            name: 'OpenCode Go',
            login: { kind: 'api-key', keyLabel: 'OpenCode API key' },
            oauth: null,
            billing: 'subscription',
            fields: [],
            modelCount: 1,
          },
        ],
      })
    }
    if (path === '/provider-accounts') return reply({ accounts: [] })
    if (path === '/credentials') return reply({ credentials: [] })
    if (path === '/threads' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as {
        projectId?: string | null
        agentId?: string
        environmentId?: string | null
      }

      return reply({
        id: 'c1',
        title: null,
        titleSource: 'auto',
        agentId: body.agentId ?? 'ag1',
        projectId: body.projectId ?? null,
        areaId: null,
        environmentId: body.environmentId ?? null,
        permissionMode: 'ask',
        overrides: { modelId: null, thinkingLevel: null },
      })
    }
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { title: string | null }

      return reply({
        id: 'a1',
        title: body.title,
        titleSource: 'user',
        agentId: 'ag1',
        projectId: null,
        areaId: null,
      })
    }

    return reply({ threads })
  })
}

beforeEach(() => {
  // Every case starts from the shell a first visit gets: the columns' geometry and the panel tree are stored per browser.
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('App', () => {
  it('puts conversations on the left and keeps the panels behind a corner button', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)

    expect(screen.getByRole('complementary', { name: 'Conversations' })).toBeInTheDocument()
    expect(screen.queryByText('topnav')).not.toBeInTheDocument()
    // There is no bar above the chat, and nothing is shown on the right until the corner button asks for it.
    expect(screen.queryByRole('banner')).not.toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'Panels' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show panels' }))
    expect(screen.getByRole('complementary', { name: 'Panels' })).toBeInTheDocument()
    // The one group opens on the conversation's info.
    expect(screen.getByRole('tab', { name: 'Info' })).toHaveAttribute('aria-selected', 'true')

    expect(await screen.findByText('General chat')).toBeInTheDocument()
    // Every project is a heading over its own conversations, and "No project" closes the list; nothing selects one.
    expect(screen.getByRole('button', { name: 'General' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Platform' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('puts every conversation under its project, and "No project" last', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)

    expect(await screen.findByText('General chat')).toBeInTheDocument()
    expect(screen.getByText('Platform chat')).toBeInTheDocument()

    const headings = Array.from(
      document.querySelectorAll('[aria-controls^="sessions-of-"], [aria-controls="sessions-without-project"]'),
    ).map((heading) => heading.textContent ?? '')
    // "No project" is a group like the others, and always the one at the bottom.
    expect(headings).toEqual(['General', 'Platform', 'No project'])
    expect(screen.getByRole('button', { name: 'No project' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('folds a project shut and leaves the other groups alone', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)
    await screen.findByText('General chat')

    const general = screen.getByRole('button', { name: 'General' })
    fireEvent.click(general)

    expect(general).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('General chat')).not.toBeInTheDocument()
    expect(screen.getByText('Platform chat')).toBeInTheDocument()

    fireEvent.click(general)
    expect(await screen.findByText('General chat')).toBeInTheDocument()
  })

  it('saves the order a dragged project is dropped into', async () => {
    const backend = stubBackend()
    vi.stubGlobal('fetch', backend)

    render(<App />)
    await screen.findByText('General chat')

    const headings = () =>
      Array.from(document.querySelectorAll('[aria-controls^="sessions-of-"]')).map(
        (heading) => heading.textContent ?? '',
      )
    expect(headings()[0]).toMatch(/^General$/)

    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: () => {} }
    // Onto the top half of the first heading: above it, which is where the list opens a gap.
    fireEvent.dragStart(screen.getByRole('button', { name: 'Platform' }).parentElement as Element, {
      dataTransfer,
    })
    fireEvent.dragOver(screen.getByRole('button', { name: 'General' }).parentElement as Element, {
      dataTransfer,
      clientY: 0,
    })
    fireEvent.drop(screen.getByRole('button', { name: 'General' }).parentElement as Element, {
      dataTransfer,
      clientY: 0,
    })

    await waitFor(() => expect(headings()[0]).toMatch(/^Platform$/))

    const put = backend.mock.calls.find((call) => call[1]?.method === 'PUT')
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({ order: [OTHER_ID, GENERAL_ID] })
  })

  it('opens a conversation in the main area', async () => {
    vi.stubGlobal('fetch', stubBackend())
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener() {}
        close() {}
      },
    )

    render(<App />)
    fireEvent.click(await screen.findByText('General chat'))

    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Transcript' })).toBeInTheDocument(),
    )
  })

  it('asks where a conversation with no project runs before it starts one', async () => {
    const backend = stubBackend()
    vi.stubGlobal('fetch', backend)
    const streams: string[] = []
    vi.stubGlobal(
      'EventSource',
      class {
        constructor(url: string) {
          streams.push(url)
        }
        addEventListener() {}
        close() {}
      },
    )

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'New conversation with no project' }))

    const dialog = await screen.findByRole('dialog', { name: 'New conversation' })
    // No project, so the dialog asks where it runs; this install has no environment, which leaves Nowhere.
    expect(within(dialog).getByLabelText('Project')).toHaveValue('')
    expect(within(dialog).getByLabelText('Run in')).toHaveValue('')
    expect(await within(dialog).findByRole('button', { name: /Generalist/ })).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Start' }))

    // The conversation is created with no project and no environment: "Nowhere" is what the select starts on, and an
    // absent field is what the backend reads as null.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New conversation' })).toBeNull())
    const posted = backend.mock.calls.find((call) => call[0] === '/threads' && call[1]?.method === 'POST')
    const created = JSON.parse(String(posted?.[1]?.body)) as Record<string, unknown>
    expect(created['agentId']).toBe('ag1')
    expect(created['projectId']).toBeUndefined()
    expect(created['environmentId']).toBeUndefined()
    // The new conversation opens its stream after the dialog closes; ending before that would run it without the stub.
    await waitFor(() => expect(streams).not.toHaveLength(0))
  })

  it('creates a project from the sidebar and opens its page', async () => {
    const base = stubBackend()
    const environment = {
      id: 'e1',
      name: 'Node',
      kind: 'docker-container',
      folder: '/home/dev/workspace',
      image: 'node:26',
      tooling: [],
      containerId: null,
      sshPort: 2222,
      projects: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const created = project('new-project-id', 'chord-postgres', 'chord-postgres', 2)
    const list: unknown[] = []
    const backend = vi.fn((path: string, init?: RequestInit) => {
      if (path === '/environments') return reply({ environments: [environment] })
      if (path === '/projects' && init?.method === 'POST') {
        list.push(created)

        return reply(created)
      }
      // The sidebar re-reads the live list after the create, so the new heading comes from here.
      if (path === '/projects') return reply({ projects: list })

      return base(path, init)
    })
    vi.stubGlobal('fetch', backend)
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener() {}
        close() {}
      },
    )

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'New project' }))

    const dialog = await screen.findByRole('dialog', { name: 'New project' })
    expect(await within(dialog).findByRole('option', { name: /Node/ })).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'chord-postgres' } })
    fireEvent.change(within(dialog).getByLabelText('Remote URL'), {
      target: { value: 'https://github.com/Tctcl/chord-postgres.git' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull())

    const posted = backend.mock.calls.find((call) => call[0] === '/projects' && call[1]?.method === 'POST')
    expect(JSON.parse(String(posted?.[1]?.body))).toEqual({
      name: 'chord-postgres',
      mode: 'clone',
      environmentId: environment.id,
      remoteUrl: 'https://github.com/Tctcl/chord-postgres.git',
    })

    // The new project is a heading in the sidebar, and its page is open over the chat the way the ⋯ menu opens it.
    expect(await screen.findByRole('button', { name: 'chord-postgres' })).toBeInTheDocument()
    const page = await screen.findByRole('dialog', { name: 'Project' })
    expect(within(page).getAllByRole('heading', { name: 'chord-postgres' }).length).toBeGreaterThan(0)
  })

  it('names the agent of the open conversation in the info panel', async () => {
    vi.stubGlobal('fetch', stubBackend())
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener() {}
        close() {}
      },
    )

    render(<App />)
    fireEvent.click(await screen.findByText('General chat'))
    fireEvent.click(screen.getByRole('button', { name: 'Show panels' }))

    const panel = screen.getByRole('complementary', { name: 'Panels' })
    expect(await within(panel).findByText('Generalist')).toBeInTheDocument()
    expect(await within(panel).findByText('2 tools')).toBeInTheDocument()
  })

  it('renames the open conversation from the info panel and lists the new name', async () => {
    vi.stubGlobal('fetch', stubBackend())
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener() {}
        close() {}
      },
    )

    render(<App />)
    fireEvent.click(await screen.findByText('General chat'))
    fireEvent.click(screen.getByRole('button', { name: 'Show panels' }))

    const panel = screen.getByRole('complementary', { name: 'Panels' })
    fireEvent.click(await within(panel).findByRole('button', { name: 'Rename conversation' }))

    const input = within(panel).getByRole('textbox', { name: 'Conversation title' })
    fireEvent.change(input, { target: { value: 'Renamed' } })
    fireEvent.submit(input)

    const conversations = screen.getByRole('complementary', { name: 'Conversations' })
    await waitFor(() => expect(within(conversations).getByText('Renamed')).toBeInTheDocument())
  })

  it('hides the conversation column to nothing and brings it back from the corner', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)
    await screen.findByText('General chat')

    fireEvent.click(screen.getByRole('button', { name: 'Hide conversations' }))
    // No rail, no strip: the column is gone until the floating button asks for it.
    expect(screen.queryByRole('complementary', { name: 'Conversations' })).not.toBeInTheDocument()
    expect(screen.queryByText('General chat')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show conversations' }))
    expect(screen.getByRole('complementary', { name: 'Conversations' })).toBeInTheDocument()
  })

  it('remembers which columns were shown, and the panel that was open', async () => {
    vi.stubGlobal('fetch', stubBackend())

    const first = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show panels' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide conversations' }))
    first.unmount()

    // A reload comes back to the shell that was left: no conversation column, and the panels still open.
    render(<App />)
    expect(screen.queryByRole('complementary', { name: 'Conversations' })).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Panels' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Info' })).toBeInTheDocument()
  })

  it('hides the panels column from its own top-right button', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show panels' }))

    fireEvent.click(screen.getByRole('button', { name: 'Hide panels' }))
    expect(screen.queryByRole('complementary', { name: 'Panels' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show panels' })).toBeInTheDocument()
  })

  it('adds a tab from the tab bar menu and closes it again', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show panels' }))

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Add a panel' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Provider usage' }))
    expect(await screen.findByRole('tab', { name: 'Usage' })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Close Provider usage' }))
    expect(screen.queryByRole('tab', { name: 'Usage' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Info' })).toBeInTheDocument()
  })

  it('shows the launcher when the last tab closes and opens a panel from it', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show panels' }))

    fireEvent.click(screen.getByRole('button', { name: 'Close Conversation info' }))
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.getByText('Open a panel')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Conversation info' }))
    expect(await screen.findByRole('tab', { name: 'Info' })).toHaveAttribute('aria-selected', 'true')
  })

  it('opens settings as a window over the chat rather than in place of it', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)
    await screen.findByText('General chat')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }))

    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    // The columns are still underneath: the window is over the chat, not instead of it.
    expect(screen.getByRole('complementary', { name: 'Conversations' })).toBeInTheDocument()
    expect(within(settings).getByRole('heading', { name: 'Account' })).toBeInTheDocument()
    // A wide screen keeps the word and the column of sections beside it.
    expect(within(settings).getByRole('heading', { name: 'Settings' })).toBeInTheDocument()
    expect(within(settings).getByRole('navigation', { name: 'Settings sections' })).toBeInTheDocument()

    fireEvent.click(within(settings).getByRole('button', { name: 'Close Settings' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByText('General chat')).toBeInTheDocument()
  })

  it('puts the settings sections in the window title on a narrow screen', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)
    await screen.findByText('General chat')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }))

    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    // No row to switch with, so nothing but the title offers the other sections.
    expect(within(settings).queryByRole('navigation', { name: 'Settings sections' })).toBeNull()

    fireEvent.pointerDown(within(settings).getByRole('button', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'MCP' }))
    expect(within(settings).getByRole('heading', { level: 1, name: 'MCP' })).toBeInTheDocument()
    expect(within(settings).getByRole('button', { name: 'MCP' })).toHaveAttribute('aria-haspopup', 'menu')
  })

  it('opens the settings window on the section another screen sends it to', async () => {
    const backend = stubBackend()
    // No model on offer: the agent editor sends the person to Settings → Providers to connect an account.
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string, init?: RequestInit) =>
        path === '/models' ? reply({ models: [] }) : backend(path, init),
      ),
    )

    render(<App />)
    await screen.findByText('General chat')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'General menu' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }))

    const projectWindow = await screen.findByRole('dialog', { name: 'Project' })
    // The menu lands on the project's settings; its agents are the tab beside it, and their editor is what offers a key.
    fireEvent.click(await within(projectWindow).findByRole('tab', { name: 'Agents' }))
    expect(await within(projectWindow).findByText('Generalist')).toBeInTheDocument()
    // The project's own editor is where a profile is written, and it is what needs a key.
    fireEvent.click(await within(projectWindow).findByRole('button', { name: 'New agent' }))
    const [addAccount] = await within(projectWindow).findAllByRole('button', { name: 'Add a provider account' })
    if (addAccount === undefined) throw new Error('the agent editor offers no way to add an account')
    fireEvent.click(addAccount)

    // The editor asks for the accounts, so the window opens on Providers rather than on its first section.
    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    expect(within(settings).getByRole('heading', { level: 1, name: 'Providers' })).toBeInTheDocument()
    expect(within(settings).getByRole('button', { name: 'Providers' })).toHaveAttribute('aria-current', 'page')
  })

  it('opens a project as a window and re-reads the lists when it closes', async () => {
    const backend = stubBackend()
    vi.stubGlobal('fetch', backend)

    render(<App />)
    await screen.findByText('General chat')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Platform menu' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open project' }))

    const projectWindow = await screen.findByRole('dialog', { name: 'Project' })
    expect(await within(projectWindow).findByText('Platform')).toBeInTheDocument()

    const before = backend.mock.calls.length
    fireEvent.click(within(projectWindow).getByRole('button', { name: 'Close Project' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // A project's page can rename it or change its agents, so closing re-reads both lists.
    await waitFor(() => expect(backend.mock.calls.length).toBeGreaterThan(before))
  })
})
