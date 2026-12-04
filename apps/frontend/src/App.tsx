import { useCallback, useEffect, useState } from 'react'

import { AgentPicker } from './components/chat/agent-picker.tsx'
import { RunInPicker } from './components/chat/run-in-picker.tsx'
import { ChatPane } from './components/chat/chat-pane.tsx'
import { RightPanel } from './components/layout/right-panel.tsx'
import { PanelIntentContext } from './components/layout/panel-intent.tsx'
import type { PanelIntent } from './components/layout/panel-intent.tsx'
import type { FileTarget } from './components/layout/files-panel.tsx'
import { OverlayWindow } from './components/layout/overlay-window.tsx'
import { SessionList } from './components/layout/session-list.tsx'
import { ResizeHandle, Sidebar, SidebarToggle, type SidebarWidths } from './components/layout/sidebar.tsx'
import { UpdateNotice } from './components/layout/update-notice.tsx'
import { UserMenu } from './components/layout/user-menu.tsx'
import { SettingsPage } from './components/settings/settings-page.tsx'
import { SettingsSectionMenu } from './components/settings/settings-section-menu.tsx'
import type { SectionId } from './components/settings/sections.ts'
import { TooltipProvider } from './components/ui/tooltip.tsx'
import type { WorkspaceTabId } from './components/workspaces/workspace-detail.tsx'
import { WorkspacesPage } from './components/workspaces/workspaces-page.tsx'
import type { ChatAgent, ChatThread, CurrentUser, WorkspaceSummary } from './lib/chat-api.ts'
import { createThread, getMe, listAgents, listThreads, listWorkspaces, reorderWorkspaces } from './lib/chat-api.ts'
import { KEY_PROBLEMS, subscribeToTitles } from './lib/chat-store.ts'
import type { Project } from './lib/project-api.ts'
import { listProjects } from './lib/project-api.ts'
import type { EnvironmentListing } from './lib/environment-api.ts'
import { listEnvironments } from './lib/environment-api.ts'
import { HttpError } from './lib/http.ts'
import { connectLiveLists } from './lib/live-lists.ts'
import type { PanelChrome, PanelKind, PanelNode } from './lib/panel-layout.ts'
import { sectionOfPath, pathOfSection } from './lib/settings-history.ts'
import {
  PANEL_WIDTH,
  firstGroupId,
  makeTab,
  openAgentShell,
  openTab,
  readChrome,
  readLayout,
  tabsOf,
  writeChrome,
  writeLayout,
} from './lib/panel-layout.ts'
import { useNarrowScreen } from './lib/use-narrow-screen.ts'
import { readCollapsed, writeCollapsed } from './lib/workspace-groups.ts'

/**
 * The conversation list's resize range and the width it opens at: a column of names, so it stays narrow. The right
 * column's range lives with the rest of its layout in `lib/panel-layout.ts`, because it is saved there.
 */
const THREAD_LIST_WIDTHS: SidebarWidths = { min: 200, max: 420, open: 260 }

/** A failure the shell shows above the chat, with the backend's code when there is one so it can offer the fix. */
interface Problem {
  readonly message: string
  readonly code: string | undefined
}

const problemOf = (failure: unknown, fallback: string): Problem => ({
  message: failure instanceof Error ? failure.message : fallback,
  code: failure instanceof HttpError ? failure.code : undefined,
})

/** Where the workspace manager opens: a workspace and one of its tabs, or its own list. */
interface WorkspacesTarget {
  readonly workspaceId: string | null
  readonly tab: WorkspaceTabId
}

/**
 * The shell: every conversation on the left, grouped under its workspace and arranged by dragging; the chat in the
 * middle; and on the right a column of tabbed panels that reorder, split and close. Neither column has a bar of its own
 * above the chat: each carries one button that hides it, and a hidden column leaves a single button floating over the
 * chat, which is also how it comes back. Which columns are shown, how wide the right one is, and the shape of its panels
 * are saved in this browser.
 *
 * Switching conversations or workspaces never closes a run: the stream belongs to the thread store, not to the pane that
 * happens to be mounted.
 *
 * On a narrow screen there is no room for columns: the conversation list is a drawer over the chat, and the panels cover
 * it until they are hidden. The buttons are the same ones.
 *
 * Settings and the workspace manager are windows over the columns, not screens that replace them: the chat stays where it
 * was, dimmed behind them, and closing one comes back to it unchanged. What belongs to a workspace is edited inside the
 * workspace manager, so settings holds only the app and the user.
 */
function App({ onSignOut }: { onSignOut?: (() => void) | undefined } = {}) {
  const narrow = useNarrowScreen()
  // The address bar is the record of which window is open: `/settings/<section>` at start restores it, and a back or
  // forward button moves between sections without a router.
  const [view, setView] = useState<'chat' | 'settings' | 'workspaces'>(() =>
    sectionOfPath(window.location.pathname) === null ? 'chat' : 'settings',
  )
  const [settingsSection, setSettingsSection] = useState<SectionId>(() => sectionOfPath(window.location.pathname) ?? 'account')
  const [workspacesTarget, setWorkspacesTarget] = useState<WorkspacesTarget>({ workspaceId: null, tab: 'overview' })
  const [me, setMe] = useState<CurrentUser | null>(null)
  const [loadingMe, setLoadingMe] = useState(true)
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([])
  const [threads, setThreads] = useState<ChatThread[]>([])
  // The projects of every workspace: the conversation list groups by them, and a group is a folder with a name.
  const [projects, setProjects] = useState<Project[]>([])
  const [threadId, setThreadId] = useState<string | null>(null)
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(true)
  const [loadingThreads, setLoadingThreads] = useState(true)
  const [error, setError] = useState<Problem | null>(null)
  // Folded groups are how the list is read, not what it holds: they stay in this browser while the order is the server's.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => readCollapsed())

  const [leftWidth, setLeftWidth] = useState(THREAD_LIST_WIDTHS.open)
  // The columns' geometry and the panels' tree are per-browser state, so both are read once and written back on change.
  const [chrome, setChrome] = useState<PanelChrome>(() => readChrome())
  const [layout, setLayout] = useState<PanelNode>(() => readLayout())
  // Which of the agent's shell runs the Agent tab shows. It outlives the tab, so closing and reopening it comes back to
  // the same run rather than to whatever started last.
  const [agentRun, setAgentRun] = useState<string | null>(null)
  // A new conversation in a workspace with several agents waits here for the user to pick one, carrying the project and
  // environment it will land in so the pick cannot drop them.
  const [picking, setPicking] = useState<{
    readonly workspace: WorkspaceSummary
    readonly agents: ChatAgent[]
    readonly projectId?: string | undefined
    readonly environmentId: string | null
  } | null>(null)
  // A conversation with no project runs somewhere chosen per chat, so the "+" asks where before it starts one.
  const [runIn, setRunIn] = useState<{
    readonly workspaceId: string
    readonly environments: readonly EnvironmentListing[]
    readonly loading: boolean
  } | null>(null)
  // A link in a reply names a file: the files tab consumes this once, and the nonce makes a second click reveal it again.
  const [fileTarget, setFileTarget] = useState<FileTarget | null>(null)

  const loadWorkspaces = useCallback(() => {
    void listWorkspaces().then(
      (loaded) => {
        setWorkspaces(loaded)
        setLoadingWorkspaces(false)
        // One read per workspace, in parallel: there is no cross-workspace project route, and the list wants them all.
        void Promise.all(loaded.map((workspace) => listProjects(workspace.id).catch(() => []))).then((sets) =>
          setProjects(sets.flat()),
        )
      },
      (failure: unknown) => {
        setError(problemOf(failure, 'workspaces failed to load'))
        setLoadingWorkspaces(false)
      },
    )
  }, [])

  // One request for every conversation of every workspace: the list groups them itself, and the backend answers the
  // whole set when no workspace is named.
  const loadThreads = useCallback(() => {
    void listThreads(null).then(
      (loaded) => {
        setThreads(loaded)
        setLoadingThreads(false)
      },
      (failure: unknown) => {
        setError(problemOf(failure, 'conversations failed to load'))
        setLoadingThreads(false)
      },
    )
  }, [])

  useEffect(() => {
    loadWorkspaces()
    loadThreads()
  }, [loadWorkspaces, loadThreads])

  // Both lists belong to the server, and another client may change them: the stream says which is old, the tab waking up
  // says the socket may have missed it, and either way the shells above do the reading.
  useEffect(
    () => connectLiveLists({ threads: loadThreads, workspaces: loadWorkspaces }),
    [loadThreads, loadWorkspaces],
  )

  useEffect(() => {
    writeCollapsed(
      collapsed,
      workspaces.map((workspace) => workspace.id),
    )
  }, [collapsed, workspaces])

  // The shell's geometry is a per-browser choice, like the folded groups above it: it is not the server's to keep.
  useEffect(() => {
    writeChrome(chrome)
  }, [chrome])

  useEffect(() => {
    writeLayout(layout)
  }, [layout])

  useEffect(() => {
    let cancelled = false

    void getMe().then(
      (loaded) => {
        if (cancelled) return
        setMe(loaded)
        setLoadingMe(false)
      },
      () => {
        if (cancelled) return
        setLoadingMe(false)
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => subscribeToTitles((id, title) => {
    setThreads((current) => current.map((thread) =>
      thread.id === id && thread.title !== title ? { ...thread, title } : thread,
    ))
  }), [])

  const selectedThread = threads.find((thread) => thread.id === threadId) ?? null
  // The conversation names its workspace; there is no separate workspace selection to fall out of step with it.
  const selectedWorkspace =
    workspaces.find((workspace) => workspace.id === selectedThread?.workspaceId) ?? null
  // Where the open conversation runs, read the way the backend reads it: a project decides for its conversations, and a
  // conversation with no project runs in the environment it named for itself (or nowhere).
  const selectedEnvironmentId: string | null =
    selectedThread === null
      ? null
      : selectedThread.projectId === null
        ? (selectedThread.environmentId ?? null)
        : (projects.find((project) => project.id === selectedThread.projectId)?.environmentId ?? null)

  const openWorkspaces = (target: WorkspacesTarget): void => {
    setWorkspacesTarget(target)
    setView('workspaces')
  }

  const openSettings = (section: SectionId): void => {
    setSettingsSection(section)
    setView('settings')
    window.history.pushState(null, '', pathOfSection(section))
  }

  /** Leaving a window puts the address bar back to the chat, whichever window it was. */
  const closeOverlay = (): void => {
    window.history.pushState(null, '', '/')
    setError(null)
    setView('chat')
  }

  // The browser's own back and forward buttons: the path decides the view, so they cannot disagree with it.
  useEffect(() => {
    const onPopState = (): void => {
      const section = sectionOfPath(window.location.pathname)
      if (section === null) {
        setView('chat')
      } else {
        setSettingsSection(section)
        setView('settings')
      }
    }
    window.addEventListener('popstate', onPopState)

    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const showLeft = (open: boolean): void => setChrome((current) => ({ ...current, leftOpen: open }))
  const showRight = (open: boolean): void => setChrome((current) => ({ ...current, rightOpen: open }))

  /** Open a tab in the first group: a tab asked for from outside the panels has no bar of its own to land in. */
  const addTab = (kind: PanelKind, environmentId: string | null = null): void => {
    const tab = makeTab(kind, environmentId)
    setLayout((current) => {
      const groupId = firstGroupId(current)

      return groupId === null ? current : openTab(current, groupId, tab)
    })
    showRight(true)
  }

  /** Open a file in the files tab, or reveal it in the one that is already open. */
  const openFile = (input: { readonly path: string; readonly line?: number | undefined }): void => {
    setFileTarget((current) => ({ path: input.path, line: input.line, nonce: (current?.nonce ?? 0) + 1 }))
    addTab('files')
  }

  // The two verbs a reply's links and the Todos button need, in one place: what opens a panel is the shell's business.
  const intent: PanelIntent = { openPanel: (kind) => addTab(kind), openFile }

  const openTerminal = (environmentId: string): void => {
    // Opened from Settings → Environments, so it pins that environment rather than following the open conversation.
    addTab('terminal', environmentId)
    setView('chat')
    setError(null)
    // Closing the workspace window by this route has the same refresh semantics as its Close button.
    loadWorkspaces()
    loadThreads()
  }

  /**
   * Show one of the agent's runs: the tab is opened where it is not, and the run selected where it is. Both entries — the
   * watch button on a tool call and the tab opening itself — come through here, so they cannot disagree about the tab.
   */
  const watchRun = (runId: string): void => {
    setAgentRun(runId)
    setLayout((current) => openAgentShell(current))
    showRight(true)
  }

  const renameInList = (renamed: ChatThread): void =>
    setThreads((current) => current.map((thread) => (thread.id === renamed.id ? renamed : thread)))

  /** The fix for a missing account or a model nobody offers lives in Settings → Providers, which is install-wide. */
  const setUpKeys = (): void => openSettings('providers')

  /**
   * The "+" of a workspace. A project start goes straight on; one with no project asks where it runs first, because a
   * conversation outside a project has no environment unless it names one.
   */
  async function newConversation(workspaceId: string, projectId?: string) {
    if (projectId === undefined) {
      setRunIn({ workspaceId, environments: [], loading: true })
      void listEnvironments().then(
        (loaded) => setRunIn((current) => (current === null ? null : { ...current, environments: loaded, loading: false })),
        (failure: unknown) => {
          setRunIn(null)
          setError(problemOf(failure, 'the environments failed to load'))
        },
      )

      return
    }
    await continueConversation(workspaceId, projectId, null)
  }

  /** Straight in when the workspace has one agent, otherwise ask which one answers. */
  async function continueConversation(workspaceId: string, projectId: string | undefined, environmentId: string | null) {
    const workspace = workspaces.find((candidate) => candidate.id === workspaceId)
    try {
      const agents = await listAgents(workspaceId)
      if (agents.length > 1 && workspace !== undefined) {
        setPicking({ workspace, agents, projectId, environmentId })

        return
      }
    } catch (failure) {
      setError(problemOf(failure, 'the agents failed to load'))
      return
    }
    await startThread(workspaceId, undefined, projectId, environmentId)
  }

  async function startThread(
    workspaceId: string,
    agentId?: string,
    projectId?: string,
    environmentId: string | null = null,
  ) {
    setPicking(null)
    try {
      const created = await createThread(workspaceId, agentId, projectId, environmentId)
      setThreads((current) => [created, ...current])
      setThreadId(created.id)
      // The + that started it may have been in a folded group; opening it is how the new conversation is reachable.
      setCollapsed((current) => {
        if (!current.has(workspaceId)) return current
        const next = new Set(current)
        next.delete(workspaceId)

        return next
      })
      setError(null)
    } catch (failure) {
      setError(problemOf(failure, 'the conversation failed to start'))
      // Remembered so the banner's fix opens the workspace whose agent could not start.
      setWorkspacesTarget({ workspaceId, tab: 'overview' })
    }
  }

  function toggleWorkspace(workspaceId: string) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(workspaceId)) next.add(workspaceId)

      return next
    })
  }

  /**
   * The new order shows first and is put back if the server refuses it: dragging has to feel immediate, but the stored
   * order is the one that survives a reload, so a failed write cannot be left looking applied.
   */
  async function reorder(ids: string[]) {
    const previous = workspaces
    const byId = new Map(previous.map((workspace) => [workspace.id, workspace]))
    setWorkspaces(
      ids.flatMap((id, position) => {
        const workspace = byId.get(id)

        return workspace === undefined ? [] : [{ ...workspace, position }]
      }),
    )

    try {
      setWorkspaces(await reorderWorkspaces(ids))
      setError(null)
    } catch (failure) {
      setWorkspaces(previous)
      setError(problemOf(failure, 'the new order was not saved'))
    }
  }

  // The window sits over the chat rather than in its place: the columns underneath keep their state while it is open.
  const overlay =
    view === 'chat' ? null : (
      <OverlayWindow
        // Keyed on the view so opening the other window starts it fresh instead of growing out of this one.
        key={view}
        label={view === 'settings' ? 'Settings' : 'Workspaces'}
        title={
          view === 'settings' ? (
            <SettingsSectionMenu section={settingsSection} onSelect={openSettings} />
          ) : (
            'Workspaces'
          )
        }
        onClose={() => {
          if (view === 'workspaces') {
            // Workspaces, agents and keys change there, so the lists are re-read before the chat comes back.
            loadWorkspaces()
            loadThreads()
          }
          closeOverlay()
        }}
      >
        {view === 'settings' ? (
          <SettingsPage
            section={settingsSection}
            onSectionChange={openSettings}
            onOpenSshKeys={() => openSettings('ssh')}
            onOpenTerminal={openTerminal}
          />
        ) : (
          <WorkspacesPage
            initialWorkspaceId={workspacesTarget.workspaceId}
            initialTab={workspacesTarget.tab}
            onOpenCredentials={() => openSettings('providers')}
            onOpenAgents={() => openSettings('agents')}
            onOpenThread={(id) => {
              setThreadId(id)
              setError(null)
              setView('chat')
            }}
          />
        )}
      </OverlayWindow>
    )

  const sidebarFooter = (
    <div className="flex flex-col gap-2">
      <UpdateNotice />
      <UserMenu
        user={me}
        loading={loadingMe}
        onOpenSettings={() => openSettings('account')}
        onOpenWorkspaces={() => openWorkspaces({ workspaceId: null, tab: 'overview' })}
        onSignOut={onSignOut}
      />
    </div>
  )

  const sessionList = (
    <SessionList
      workspaces={workspaces}
      projects={projects}
      threads={threads}
      selectedId={threadId}
      loading={loadingWorkspaces || loadingThreads}
      collapsed={collapsed}
      onToggle={toggleWorkspace}
      onCreate={(workspaceId, projectId) => void newConversation(workspaceId, projectId)}
      onSelect={setThreadId}
      onReorder={(ids) => void reorder(ids)}
    />
  )

  const agentShellOpen = tabsOf(layout).some((tab) => tab.kind === 'agent-shell')

  const panels = (
    <RightPanel
      layout={layout}
      onChange={setLayout}
      thread={selectedThread}
      workspace={selectedWorkspace}
      environmentId={selectedEnvironmentId}
      onRenamed={renameInList}
      fileTarget={fileTarget}
      onHide={() => showRight(false)}
      agentRun={agentRun}
      onSelectAgentRun={setAgentRun}
      onWatchRun={watchRun}
    />
  )

  const banner =
    error === null ? null : (
      <p role="alert" className="px-4 py-2 text-sm text-destructive">
        {error.message}
        {error.code !== undefined && KEY_PROBLEMS.has(error.code) ? (
          <>
            {' '}
            <button
              type="button"
              className="font-medium underline"
              onClick={() => setUpKeys()}
            >
              Set up a key
            </button>
          </>
        ) : null}
      </p>
    )

  const picker =
    picking === null ? null : (
      <AgentPicker
        workspaceName={picking.workspace.name}
        agents={picking.agents}
        onPick={(agentId) =>
          void startThread(picking.workspace.id, agentId, picking.projectId, picking.environmentId)}
        onCancel={() => setPicking(null)}
      />
    )

  const runInPicker = runIn === null ? null : (
    <RunInPicker
      environments={runIn.environments}
      loading={runIn.loading}
      onPick={(environmentId) => {
        setRunIn(null)
        void continueConversation(runIn.workspaceId, undefined, environmentId)
      }}
      onCancel={() => setRunIn(null)}
    />
  )

  const chat = (
    <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {/* A hidden column leaves only this: one button in the corner it came from, over the chat rather than beside it. */}
      {chrome.leftOpen ? null : (
        <SidebarToggle side="left" label="conversations" onExpand={() => showLeft(true)} />
      )}
      {chrome.rightOpen ? null : <SidebarToggle side="right" label="panels" onExpand={() => showRight(true)} />}
      {picker}
      {runInPicker}
      {banner}
      <div className="min-h-0 flex-1">
        <ChatPane
          threadId={threadId}
          onSetUpKeys={() => setUpKeys()}
          onOpenTodos={() => intent.openPanel('todos')}
          onWatchRun={watchRun}
          agentShellOpen={agentShellOpen}
        />
      </div>
    </main>
  )

  if (narrow) {
    return (
      <PanelIntentContext.Provider value={intent}>
      <TooltipProvider>
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          {chat}

          {chrome.leftOpen ? (
            <div className="fixed inset-0 z-40 flex">
              <Sidebar
                side="left"
                label="Conversations"
                width={Math.min(340, window.innerWidth - 56)}
                onCollapse={() => showLeft(false)}
                footer={sidebarFooter}
              >
                {sessionList}
              </Sidebar>
              <button
                type="button"
                aria-label="Close conversations"
                className="min-w-0 flex-1 bg-black/50"
                onClick={() => showLeft(false)}
              />
            </div>
          ) : null}

          {chrome.rightOpen ? <div className="fixed inset-0 z-40 flex flex-col bg-background">{panels}</div> : null}

          {overlay}
        </div>
      </TooltipProvider>
      </PanelIntentContext.Provider>
    )
  }

  const leftSpace = chrome.leftOpen ? leftWidth : 0

  return (
    <PanelIntentContext.Provider value={intent}>
    <TooltipProvider>
      <div className="flex h-full min-h-0 overflow-hidden">
        {chrome.leftOpen ? (
          <>
            <Sidebar
              side="left"
              label="Conversations"
              width={leftWidth}
              onCollapse={() => showLeft(false)}
              footer={sidebarFooter}
            >
              {sessionList}
            </Sidebar>
            <ResizeHandle
              side="left"
              widths={THREAD_LIST_WIDTHS}
              width={leftWidth}
              otherWidth={chrome.rightOpen ? chrome.rightWidth : 0}
              onWidthChange={setLeftWidth}
              onCollapse={() => showLeft(false)}
            />
          </>
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-1">
          {chat}

          {chrome.rightOpen ? (
            <>
              <ResizeHandle
                side="right"
                widths={PANEL_WIDTH}
                width={chrome.rightWidth}
                otherWidth={leftSpace}
                onWidthChange={(width) => setChrome((current) => ({ ...current, rightWidth: width }))}
                onCollapse={() => showRight(false)}
              />
              <div className="flex min-h-0 shrink-0" style={{ width: chrome.rightWidth }}>
                {panels}
              </div>
            </>
          ) : null}
        </div>

        {overlay}
      </div>
    </TooltipProvider>
    </PanelIntentContext.Provider>
  )
}

export default App
