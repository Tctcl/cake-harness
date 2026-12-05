import type { ChatThread } from '../../lib/chat-api.ts'
import {
  PANEL_KINDS,
  PANEL_KIND_LABEL,
  type PanelKind,
  type PanelTab,
} from '../../lib/panel-layout.ts'
import { DelegationsPanel } from '../chat/delegations-panel.tsx'
import { AgentShellPanel } from './agent-shell-panel.tsx'
import { FilesPanel } from './files-panel.tsx'
import type { FileTarget } from './files-panel.tsx'
import { InsightsPanel } from './insights-panel.tsx'
import { ScrollArea } from '../ui/scroll-area.tsx'
import { PANEL_KIND_ICON } from './panel-kinds.tsx'
import type { Project } from '../../lib/project-api.ts'
import { ProjectUsagePanel } from '../usage/project-usage.tsx'
import { TerminalPanel } from './terminal-panel.tsx'
import { TodosPanel } from './todos-panel.tsx'
import { TriggersPanel } from '../triggers/triggers-panel.tsx'
import { ThreadInfoSidebar } from './thread-info.tsx'

type PanelBodyProps = {
  tab: PanelTab
  thread: ChatThread | null
  /** The open conversation's project, which is what the usage tab and the info tab read. */
  project: Project | null
  /**
   * Where the open conversation runs, resolved by the shell from its project or from its own environment. A tab may
   * pin one; the others follow the chat, and a conversation that runs nowhere says so.
   */
  environmentId: string | null
  /** Reported by the info tab's rename, so the conversation list keeps the new title without a reload. */
  onRenamed: (thread: ChatThread) => void
  /** The run the agent shell tab shows, and the way to change it from anywhere in the column. */
  agentRun: string | null
  onSelectAgentRun: (runId: string) => void
  /** Opening the agent's shell from a tool call row: the tab is opened and the run selected together. */
  onWatchRun: ((runId: string) => void) | undefined
  /** A path a link asked the files tab to reveal; the nonce makes the same path open twice. */
  fileTarget?: FileTarget | null | undefined
}

/**
 * What one tab holds. The tab's own kind decides, and a terminal may pin the environment it was opened for; the others
 * follow the open conversation, which is why they are singletons and a terminal is not.
 */
export function PanelBody({
  tab,
  thread,
  project,
  environmentId,
  onRenamed,
  agentRun,
  onSelectAgentRun,
  onWatchRun,
  fileTarget,
}: PanelBodyProps) {
  switch (tab.kind) {
    case 'agent-shell':
      return <AgentShellPanel thread={thread} runId={agentRun} onSelectRun={onSelectAgentRun} />
    case 'files': {
      // Files belong to an environment: a tab that pinned one keeps it, the others follow the chat.
      const filesOf = tab.environmentId ?? environmentId

      return filesOf === null ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          This conversation runs in no environment, so there are no files to browse.
        </p>
      ) : (
        <FilesPanel environmentId={filesOf} target={fileTarget ?? null} />
      )
    }
    case 'info':
      return (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col p-3">
            <ThreadInfoSidebar
              thread={thread}
              project={project}
              environmentId={environmentId}
              onRenamed={onRenamed}
            />
          </div>
        </ScrollArea>
      )
    case 'insights':
      return (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col p-3">
            <InsightsPanel thread={thread} />
          </div>
        </ScrollArea>
      )
    case 'subagents':
      return <DelegationsPanel thread={thread} onWatchRun={onWatchRun} />
    case 'todos':
      return (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col p-3">
            <TodosPanel thread={thread} />
          </div>
        </ScrollArea>
      )
    case 'usage':
      return (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col p-3">
            {project === null ? (
              <p className="text-xs text-muted-foreground">Open a conversation in a project to see what it spends.</p>
            ) : (
              <ProjectUsagePanel projectId={project.id} />
            )}
          </div>
        </ScrollArea>
      )
    case 'triggers':
      // Triggers are owner-level, not conversation-level: the tab lists every one of them, not this thread's.
      return <TriggersPanel />
    case 'terminal': {
      // A tab that pinned an environment keeps it; one opened from the launcher follows the conversation, and a
      // conversation that runs nowhere has no container to attach to.
      const terminalOf = tab.environmentId ?? environmentId

      return terminalOf === null ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          This conversation runs in no environment, so there is no shell to open.
        </p>
      ) : (
        <TerminalPanel environmentId={terminalOf} />
      )
    }
    default:
      return null
  }
}

/**
 * What a group with no tabs shows: every kind it can hold, in one list. A group is never removed for being empty when it
 * is the last one, so this list is also how the sidebar comes back after its last tab is closed.
 */
export function PanelLauncher({ onOpen }: { onOpen: (kind: PanelKind) => void }) {
  return (
    <div className="flex flex-col gap-1 p-2">
      <p className="px-2 pb-1 text-xs text-muted-foreground">Open a panel</p>
      {PANEL_KINDS.map((kind) => {
        const Icon = PANEL_KIND_ICON[kind]

        return (
          <button
            key={kind}
            type="button"
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
            onClick={() => onOpen(kind)}
          >
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            {PANEL_KIND_LABEL[kind]}
          </button>
        )
      })}
    </div>
  )
}
