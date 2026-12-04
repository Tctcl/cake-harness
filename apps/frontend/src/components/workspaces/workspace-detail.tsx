import { useState } from 'react'

import type { WorkspaceSummary } from '../../lib/chat-api.ts'
import { Badge } from '../ui/badge.tsx'
import { WorkspaceAgents } from './workspace-agents.tsx'
import { WorkspaceCapabilities } from './workspace-capabilities.tsx'
import { WorkspaceEnvironmentPanel } from './workspace-environment.tsx'
import { WorkspaceMcp } from './workspace-mcp.tsx'
import { WorkspaceOverview } from './workspace-overview.tsx'
import { WorkspaceProjects } from './workspace-projects.tsx'
import { WorkspaceProviders } from './workspace-providers.tsx'
import { WorkspaceSubagents } from './workspace-subagents.tsx'
import { WorkspaceUsagePanel } from './workspace-usage.tsx'

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'projects', label: 'Projects' },
  { id: 'agents', label: 'Agents' },
  { id: 'subagents', label: 'Sub agents' },
  { id: 'providers', label: 'Providers' },
  { id: 'usage', label: 'Usage' },
  { id: 'environment', label: 'Environment' },
  { id: 'mcp', label: 'MCP' },
  { id: 'skills', label: 'Skills' },
] as const

/** Tabs whose settings are stored and shown, but which no run reads yet (docs/deferred.md, item 2). */
const NOT_WIRED: ReadonlySet<TabId> = new Set<TabId>(['mcp', 'skills'])

export type WorkspaceTabId = (typeof TABS)[number]['id']
type TabId = WorkspaceTabId

/**
 * One workspace, everything about it: the tabs are the parts of its setup, and each panel loads only its own data. A tab
 * that has nothing to change yet says so instead of drawing controls the container would ignore.
 */
export function WorkspaceDetail({
  workspace,
  onChanged,
  onOpenCredentials,
  onOpenSshKeys,
  onOpenTerminal,
  onOpenThread,
  initialTab = 'overview',
}: {
  workspace: WorkspaceSummary
  /** Ask the shell to read the workspace list again after a rename, an archive or a change of reach. */
  onChanged: () => void
  /** Leave for Settings → Credentials, where keys are added. */
  onOpenCredentials: () => void
  /** Leave for Settings → SSH keys, where SSH access is authorized. */
  onOpenSshKeys: () => void
  /** Close this window and show the selected workspace's terminal in the shell. */
  onOpenTerminal: (workspaceId: string) => void
  /** Close this window and open one conversation in the shell, from a project's page. */
  onOpenThread: (threadId: string) => void
  /** The tab to open on, so a "set up a key" link can land on Providers. */
  initialTab?: TabId
}) {
  const [tab, setTab] = useState<TabId>(initialTab)

  return (
    <div className="flex flex-col">
      <header className="flex flex-col gap-2 px-4 pt-4 sm:px-6 sm:pt-6">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-lg font-semibold">{workspace.name}</h1>
          {workspace.isDefault ? (
            <Badge variant="secondary" className="shrink-0 text-[10px]">
              Default
            </Badge>
          ) : null}
          {workspace.allowAll ? (
            <Badge variant="secondary" className="shrink-0 text-[10px]">
              Reaches everything
            </Badge>
          ) : null}
        </div>
        {workspace.description === '' ? null : (
          <p className="text-sm text-muted-foreground">{workspace.description}</p>
        )}
      </header>

      <div role="tablist" aria-label={`${workspace.name} settings`} className="mt-4 flex gap-1 overflow-x-auto border-b px-4 sm:px-6">
        {TABS.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            role="tab"
            id={`tab-${candidate.id}`}
            aria-selected={candidate.id === tab}
            aria-controls={`panel-${candidate.id}`}
            onClick={() => setTab(candidate.id)}
            className={`-mb-px shrink-0 rounded-t-md border-b-2 px-3 py-2 text-sm hover:text-foreground ${
              candidate.id === tab
                ? 'border-foreground font-medium text-foreground'
                : 'border-transparent text-muted-foreground'
            }`}
          >
            {candidate.label}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`panel-${tab}`}
        aria-labelledby={`tab-${tab}`}
        className="min-w-0 px-4 py-4 sm:px-6 sm:py-6"
      >
        {NOT_WIRED.has(tab) ? (
          <p className="mb-4 max-w-3xl rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
            Stored and editable, but not used by agents yet: MCP servers and skills.
            Tool grants, system prompts and instructions do apply.
          </p>
        ) : null}
        {tab === 'overview' ? <WorkspaceOverview workspace={workspace} onChanged={onChanged} /> : null}
        {tab === 'environment' ? (
          <WorkspaceEnvironmentPanel
            workspaceId={workspace.id}
            workspaceName={workspace.name}
            isDefault={workspace.isDefault}
            onOpenSshKeys={onOpenSshKeys}
            onOpenTerminal={onOpenTerminal}
          />
        ) : null}
        {tab === 'mcp' ? <WorkspaceMcp workspaceId={workspace.id} /> : null}
        {tab === 'skills' ? <WorkspaceCapabilities workspaceId={workspace.id} /> : null}
        {tab === 'projects' ? <WorkspaceProjects workspace={workspace} onOpenThread={onOpenThread} /> : null}
        {tab === 'agents' ? (
          <WorkspaceAgents workspace={workspace} onOpenProviders={() => setTab('providers')} />
        ) : null}
        {tab === 'subagents' ? (
          <WorkspaceSubagents workspace={workspace} onOpenProviders={() => setTab('providers')} />
        ) : null}
        {tab === 'providers' ? (
          <WorkspaceProviders workspace={workspace} onOpenCredentials={onOpenCredentials} />
        ) : null}
        {tab === 'usage' ? <WorkspaceUsagePanel workspaceId={workspace.id} /> : null}
      </div>
    </div>
  )
}
