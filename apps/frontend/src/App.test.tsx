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

const workspace = (id: string, name: string, description: string, isDefault: boolean, position: number) => ({
  id,
  name,
  description,
  isDefault,
  allowAll: true,
  position,
})

const workspaces = [
  workspace(GENERAL_ID, 'General', '', true, 0),
  workspace(OTHER_ID, 'Platform', 'This repository', false, 1),
]

const agents = [
  {
    id: 'ag1',
    workspaceId: GENERAL_ID,
    name: 'Generalist',
    description: 'The default profile',
    isDefault: true,
    allowAll: true,
    systemPromptAppend: '',
    instructions: '',
  },
]

const threads = [
  {
    id: 'a1',
    title: 'General chat',
    workspaceId: GENERAL_ID,
    agentId: 'ag1',
    projectId: null,
    areaId: null,
    environmentId: null,
  },
  {
    id: 'b1',
    title: 'Platform chat',
    workspaceId: OTHER_ID,
    agentId: 'ag2',
    projectId: null,
    areaId: null,
    environmentId: null,
  },
]

const reply = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) })

function stubBackend() {
  return vi.fn((path: string, init?: RequestInit) => {
    if (path === '/workspaces') return reply({ workspaces })
    // The whole order at once, and the answer is the list as the server stored it.
    if (path === '/workspaces/order') {
      const body = JSON.parse(String(init?.body)) as { order: string[] }

      return reply({
        workspaces: body.order.map((id, position) => ({
          ...workspaces.find((candidate) => candidate.id === id),
          position,
        })),
      })
    }
    // The conversation list groups by project, so the shell reads them for every workspace.
    if (path.endsWith('/projects')) return reply({ projects: [] })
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
    if (path.includes('/agents')) return reply({ agents })
    if (path.includes('/messages')) return reply({ messages: [], nextCursor: null })
    // The settings window reads the app's own settings and the keys a workspace may spend; this account has neither.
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
        workspaceId: string
        projectId?: string
        environmentId?: string
      }

      return reply({
        id: 'c1',
        title: null,
        titleSource: 'auto',
        workspaceId: body.workspaceId,
        agentId: 'ag1',
        projectId: body.projectId ?? null,
        areaId: null,
        environmentId: body.environmentId ?? null,
        overrides: { credentialId: null, modelId: null, thinkingLevel: null },
      })
    }
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { title: string | null }

      return reply({
        id: 'a1',
        title: body.title,
        workspaceId: GENERAL_ID,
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
    // Both workspaces are headings over their own conversations; there is no separate workspace selector.
    expect(screen.getByRole('button', { name: 'General' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Platform' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('lists the conversations of every workspace under its own heading', async () => {
    vi.stubGlobal('fetch', stubBackend())

    render(<App />)

    expect(await screen.findByText('General chat')).toBeInTheDocument()
    expect(screen.getByText('Platform chat')).toBeInTheDocument()
  })

  it('folds a workspace shut and leaves the other groups alone', async () => {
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

  it('saves the order a dragged workspace is dropped into', async () => {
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
    vi.stubGlobal('fetch', stubBackend())
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener() {}
        close() {}
      },
    )

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'New conversation in General' }))

    const dialog = await screen.findByRole('dialog', { name: 'Where the conversation runs' })
    // No project, so the chat picks a place: this install has no environment, which leaves Nowhere.
    expect(within(dialog).getByRole('button', { name: /Nowhere/ })).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: /Nowhere/ }))

    // The dialog closes and the conversation is created without an environment.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Where the conversation runs' })).toBeNull())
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

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Workspaces' }))

    const workspacesWindow = await screen.findByRole('dialog', { name: 'Workspaces' })
    fireEvent.click(await within(workspacesWindow).findByRole('button', { name: /platform/i }))
    fireEvent.click(within(workspacesWindow).getByRole('tab', { name: 'Agents' }))
    fireEvent.click(await within(workspacesWindow).findByRole('button', { name: /Generalist/ }))
    const [addAccount] = await within(workspacesWindow).findAllByRole('button', { name: 'Add a provider account' })
    if (addAccount === undefined) throw new Error('the agent editor offers no way to add an account')
    fireEvent.click(addAccount)

    // The editor asks for the accounts, so the window opens on Providers rather than on its first section.
    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    expect(within(settings).getByRole('heading', { level: 1, name: 'Providers' })).toBeInTheDocument()
    expect(within(settings).getByRole('button', { name: 'Providers' })).toHaveAttribute('aria-current', 'page')
  })

  it('opens workspaces as a window and re-reads the lists when it closes', async () => {
    const backend = stubBackend()
    vi.stubGlobal('fetch', backend)

    render(<App />)
    await screen.findByText('General chat')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Workspaces' }))

    const workspacesWindow = await screen.findByRole('dialog', { name: 'Workspaces' })
    await within(workspacesWindow).findByRole('button', { name: /platform/i })

    const before = backend.mock.calls.length
    fireEvent.click(within(workspacesWindow).getByRole('button', { name: 'Close Workspaces' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // Workspaces, agents and keys change there, so closing re-reads both lists.
    await waitFor(() => expect(backend.mock.calls.length).toBeGreaterThan(before))
  })
})
