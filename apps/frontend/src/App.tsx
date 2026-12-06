import { useCallback, useEffect, useState } from 'react'

import { ChatPane } from './components/chat/chat-pane.tsx'
import type { NewConversation } from './components/chat/new-conversation-dialog.tsx'
import { NewConversationDialog } from './components/chat/new-conversation-dialog.tsx'
import { RightPanel } from './components/layout/right-panel.tsx'
import { PanelIntentContext } from './components/layout/panel-intent.tsx'
import type { PanelIntent } from './components/layout/panel-intent.tsx'
import type { FileTarget } from './components/layout/files-panel.tsx'
import { OverlayWindow } from './components/layout/overlay-window.tsx'
import { ResizeHandle, Sidebar, SidebarToggle, type SidebarWidths } from './components/layout/sidebar.tsx'
import { UpdateNotice } from './components/layout/update-notice.tsx'
import { UserMenu } from './components/layout/user-menu.tsx'
import { SettingsPage } from './components/settings/settings-page.tsx'
import { SettingsSectionMenu } from './components/settings/settings-section-menu.tsx'
import type { SectionId } from './components/settings/sections.ts'
import { TooltipProvider } from './components/ui/tooltip.tsx'
import type { ProjectTabId } from './components/projects/project-detail.tsx'
import { NewProjectDialog } from './components/projects/new-project-dialog.tsx'
import { ProjectWindow } from './components/projects/project-window.tsx'
import type { ChatThread, CurrentUser } from './lib/chat-api.ts'
import { createThread, getMe, listThreads } from './lib/chat-api.ts'
import { KEY_PROBLEMS, subscribeToTitles } from './lib/chat-store.ts'
import type { Project } from './lib/project-api.ts'
import { archiveProject, listProjects, reorderProjects } from './lib/project-api.ts'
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
import { NO_PROJECT, SessionList } from './components/layout/session-list.tsx'
import { readCollapsed, writeCollapsed } from './lib/project-groups.ts'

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

/** Where a project's page opens: which project, and which of its tabs. */
interface ProjectTarget {
  /** The row the sidebar drew: its page is opened from it, so a stale list cannot leave the window without one. */
  readonly project: Project
  readonly tab: ProjectTabId
}

/**
 * The shell: every conversation on the left, grouped under its project and arranged by dragging; the chat in the
 * middle; and on the right a column of tabbed panels that reorder, split and close. Neither column has a bar of its own
 * above the chat: each carries one button that hides it, and a hidden column leaves a single button floating over the
 * chat, which is also how it comes back. Which columns are shown, how wide the right one is, and the shape of its panels
 * are saved in this browser.
 *
 * Switching conversations or projects never closes a run: the stream belongs to the thread store, not to the pane that
 * happens to be mounted.
 *
 * On a narrow screen there is no room for columns: the conversation list is a drawer over the chat, and the panels cover
 * it until they are hidden. The buttons are the same ones.
 *
 * Settings and a project's page are windows over the columns, not screens that replace them: the chat stays where it was,
 * dimmed behind them, and closing one comes back to it unchanged. What belongs to a project is edited on its own page,
 * so settings holds only the app and the user.
 */
function App({ onSignOut }: { onSignOut?: (() => void) | undefined } = {}) {
  const narrow = useNarrowScreen()
  // The address bar is the record of which window is open: `/settings/<section>` at start restores it, and a back or
  // forward button moves between sections without a router.
  const [view, setView] = useState<'chat' | 'settings' | 'project'>(() =>
    sectionOfPath(window.location.pathname) === null ? 'chat' : 'settings',
  )
  const [settingsSection, setSettingsSection] = useState<SectionId>(() => sectionOfPath(window.location.pathname) ?? 'account')
  const [projectTarget, setProjectTarget] = useState<ProjectTarget | null>(null)
  const [me, setMe] = useState<CurrentUser | null>(null)
  const [loadingMe, setLoadingMe] = useState(true)
  const [threads, setThreads] = useState<ChatThread[]>([])
  // The conversations are grouped by project, so the two lists always travel together: a heading without its row would
  // put a group's conversations under the wrong name.
  const [projects, setProjects] = useState<Project[]>([])
  const [threadId, setThreadId] = useState<string | null>(null)
  const [loadingProjects, setLoadingProjects] = useState(true)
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
  // The "+" of a group opens this: the dialog asks the project, the agent and — without a project — where it runs. The
  // project of the group that was clicked arrives preselected.
  const [composing, setComposing] = useState<{ readonly projectId: string | null } | null>(null)
  // The sidebar's "New project" opens this: a name, where it runs, and how its folder comes to exist.
  const [creatingProject, setCreatingProject] = useState(false)
  // A link in a reply names a file: the files tab consumes this once, and the nonce makes a second click reveal it again.
  const [fileTarget, setFileTarget] = useState<FileTarget | null>(null)

  // The sidebar's headings: one read of the live projects, in the order the owner arranged them.
  const loadProjects = useCallback(() => {
    void listProjects().then(
      (loaded) => {
        setProjects(loaded)
        setLoadingProjects(false)
      },
      (failure: unknown) => {
        setError(problemOf(failure, 'projects failed to load'))
        setLoadingProjects(false)
      },
    )
  }, [])

  // One request for every conversation of the owner: the list groups them itself, and the backend answers the whole set
  // when no project is named.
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
    loadProjects()
    loadThreads()
  }, [loadProjects, loadThreads])

  // Both lists belong to the server, and another client may change them: the stream says which is old, the tab waking up
  // says the socket may have missed it, and either way the shells above do the reading.
  useEffect(
    () => connectLiveLists({ threads: loadThreads, projects: loadProjects }),
    [loadThreads, loadProjects],
  )

  // "No project" is a group like every other one, so its fold is kept beside theirs; an id the list no longer shows is
  // dropped from the set on the next write.
  useEffect(() => {
    writeCollapsed(collapsed, [...projects.map((project) => project.id), NO_PROJECT])
  }, [collapsed, projects])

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
  // Where the open conversation runs, read the way the backend reads it: a project decides for its conversations, and a
  // conversation with no project runs in the environment it named for itself (or nowhere).
  const selectedEnvironmentId: string | null =
    selectedThread === null
      ? null
      : selectedThread.projectId === null
        ? (selectedThread.environmentId ?? null)
        : (projects.find((project) => project.id === selectedThread.projectId)?.environmentId ?? null)

  /** Open a project's page over the chat, on the tab that was asked for. */
  const openProject = (project: Project, tab: ProjectTabId = 'overview'): void => {
    setProjectTarget({ project, tab })
    setView('project')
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
    // Closing a project's page by this route has the same refresh semantics as its Close button.
    loadProjects()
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

  /** The "+" of a group opens the dialog on that group's project; "No project" opens it on none. */
  const compose = (projectId: string | null): void => setComposing({ projectId })

  /** The dialog answered: start the conversation it described and select it. */
  async function startConversation(choice: NewConversation) {
    setComposing(null)
    try {
      const created = await createThread(choice.agentId, choice.projectId, choice.environmentId)
      setThreads((current) => [created, ...current])
      setThreadId(created.id)
      // The + that started it may have been in a folded group; opening it is how the new conversation is reachable.
      const key = choice.projectId ?? NO_PROJECT
      setCollapsed((current) => {
        if (!current.has(key)) return current
        const next = new Set(current)
        next.delete(key)

        return next
      })
      setError(null)
    } catch (failure) {
      setError(problemOf(failure, 'the conversation failed to start'))
    }
  }

  function toggleGroup(key: string) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)

      return next
    })
  }

  /** Archiving is not deleting: the project and its conversations stay readable until it is restored. */
  async function archive(projectId: string) {
    try {
      await archiveProject(projectId)
      setError(null)
      // The sidebar only lists live projects, so the heading goes away with the archive.
      loadProjects()
      loadThreads()
    } catch (failure) {
      setError(problemOf(failure, 'the project was not archived'))
    }
  }

  /**
   * The new order shows first and is put back if the server refuses it: dragging has to feel immediate, but the stored
   * order is the one that survives a reload, so a failed write cannot be left looking applied.
   */
  async function reorder(ids: string[]) {
    const previous = projects
    const byId = new Map(previous.map((project) => [project.id, project]))
    setProjects(
      ids.flatMap((id, position) => {
        const project = byId.get(id)

        return project === undefined ? [] : [{ ...project, position }]
      }),
    )

    try {
      setProjects(await reorderProjects(ids))
      setError(null)
    } catch (failure) {
      setProjects(previous)
      setError(problemOf(failure, 'the new order was not saved'))
    }
  }

  // The window sits over the chat rather than in its place: the columns underneath keep their state while it is open.
  const overlay =
    view === 'chat' ? null : (
      <OverlayWindow
        // Keyed on the view so opening the other window starts it fresh instead of growing out of this one.
        key={view}
        label={view === 'settings' ? 'Settings' : 'Project'}
        title={
          view === 'settings' ? (
            <SettingsSectionMenu section={settingsSection} onSelect={openSettings} />
          ) : (
            (projectTarget?.project.name ?? 'Project')
          )
        }
        onClose={() => {
          if (view === 'project') {
            // A project's page can rename it or change its agents, so the lists are re-read before the chat comes back.
            loadProjects()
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
            onOpenThread={(id) => {
              setThreadId(id)
              setError(null)
              closeOverlay()
            }}
          />
        ) : projectTarget === null ? null : (
          <ProjectWindow
            key={projectTarget.project.id}
            project={projectTarget.project}
            initialTab={projectTarget.tab}
            onChanged={() => {
              loadProjects()
              loadThreads()
            }}
            onOpenThread={(id) => {
              setThreadId(id)
              setError(null)
              setView('chat')
            }}
            onOpenProviders={() => openSettings('providers')}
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
        onSignOut={onSignOut}
      />
    </div>
  )

  const sessionList = (
    <SessionList
      projects={projects}
      threads={threads}
      selectedId={threadId}
      loading={loadingProjects || loadingThreads}
      collapsed={collapsed}
      onToggle={toggleGroup}
      onNewProject={() => setCreatingProject(true)}
      onCreate={compose}
      onOpenProject={(project) => openProject(project)}
      onProjectSettings={(project) => openProject(project, 'settings')}
      onArchiveProject={(project) => void archive(project.id)}
      onSelect={setThreadId}
      onReorder={(ids) => void reorder(ids)}
      onRenamed={renameInList}
      // The sidebar lists live conversations only, so an archived one leaves it rather than staying as a dead row.
      onArchived={(id) => setThreads((current) => current.filter((thread) => thread.id !== id))}
    />
  )

  const agentShellOpen = tabsOf(layout).some((tab) => tab.kind === 'agent-shell')

  const panels = (
    <RightPanel
      layout={layout}
      onChange={setLayout}
      thread={selectedThread}
      project={projects.find((project) => project.id === selectedThread?.projectId) ?? null}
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

  const composer =
    composing === null ? null : (
      <NewConversationDialog
        projects={projects}
        initialProjectId={composing.projectId}
        onStart={(choice) => void startConversation(choice)}
        onOpenProjectSettings={(id) => {
          const project = projects.find((candidate) => candidate.id === id)
          if (project === undefined) return
          // The dialog asked where the conversation runs; its answer is on the project's own Settings tab.
          setComposing(null)
          openProject(project, 'settings')
        }}
        onCancel={() => setComposing(null)}
      />
    )

  // Creating a project is a sidebar action, so its success shows the new heading and opens the page it now has.
  const creating =
    creatingProject ? (
      <NewProjectDialog
        onCreated={(project) => {
          setCreatingProject(false)
          loadProjects()
          loadThreads()
          openProject(project)
        }}
        onOpenEnvironments={() => {
          setCreatingProject(false)
          openSettings('environments')
        }}
        onCancel={() => setCreatingProject(false)}
      />
    ) : null

  const chat = (
    <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {/* A hidden column leaves only this: one button in the corner it came from, over the chat rather than beside it. */}
      {chrome.leftOpen ? null : (
        <SidebarToggle side="left" label="conversations" onExpand={() => showLeft(true)} />
      )}
      {chrome.rightOpen ? null : <SidebarToggle side="right" label="panels" onExpand={() => showRight(true)} />}
      {composer}
      {creating}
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
