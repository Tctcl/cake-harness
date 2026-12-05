import { useState } from 'react'

import type { EnvironmentListing } from '../../lib/environment-api.ts'
import type { ProjectOverview } from '../../lib/project-api.ts'
import { createProjectArea } from '../../lib/project-api.ts'
import { useNarrowScreen } from '../../lib/use-narrow-screen.ts'
import { ProjectAgentsPane, ProjectMcpPane, ProjectSkillsPane } from './project-capabilities.tsx'
import { ProjectOverviewPane } from './project-overview.tsx'
import { ProjectSettingsPane } from './project-settings-pane.tsx'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
  { id: 'mcp', label: 'MCP' },
  { id: 'settings', label: 'Settings' },
] as const

export type ProjectTabId = (typeof TABS)[number]['id']
type TabId = ProjectTabId

/**
 * Which part of a project the page shows. On a phone the row of buttons has no room, so the way to switch becomes a
 * menu — the same pattern the settings window uses for its own sections.
 */
function ProjectTabMenu({ tab, onSelect }: { readonly tab: TabId; readonly onSelect: (tab: TabId) => void }) {
  const narrow = useNarrowScreen()
  const current = TABS.find((candidate) => candidate.id === tab) ?? TABS[0]

  if (!narrow) {
    return (
      <div role="tablist" aria-label="Project sections" className="flex flex-wrap items-center gap-1">
        {TABS.map((candidate) => (
          <Button
            key={candidate.id}
            role="tab"
            aria-selected={candidate.id === tab}
            variant={candidate.id === tab ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => onSelect(candidate.id)}
          >
            {candidate.label}
          </Button>
        ))}
      </div>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          {current.label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuRadioGroup
          value={tab}
          onValueChange={(value) => {
            const chosen = TABS.find((candidate) => candidate.id === value)
            if (chosen !== undefined) onSelect(chosen.id)
          }}
        >
          {TABS.map((candidate) => (
            <DropdownMenuRadioItem key={candidate.id} value={candidate.id}>
              {candidate.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The page of one project: what it tracks, what it offers to the threads filed under it, and how it is configured.
 *
 * A project's own catalog is exclusion-only (K-design §2): the shared rows are offered here until this page hides one,
 * and nothing here narrows a tool grant an agent already carries.
 */
export function ProjectDetail({
  project,
  overview,
  environments,
  initialTab = 'overview',
  onChanged,
  onOpenThread,
  onOpenProviders,
}: {
  /** The overview's own row plus the environment it runs in, which only the project listing carries. */
  readonly project: ProjectOverview['project'] & { readonly environmentId: string | null }
  readonly overview: ProjectOverview
  readonly environments: readonly EnvironmentListing[]
  /** Which tab the page opens on: the sidebar's menu lands on the one it names. */
  readonly initialTab?: TabId
  readonly onChanged: () => void
  readonly onOpenThread: (threadId: string) => void
  readonly onOpenProviders: () => void
}) {
  const [tab, setTab] = useState<TabId>(initialTab)
  const [areaName, setAreaName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await work()
      setError(null)
      onChanged()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'that change did not save')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <h2 className="truncate text-sm font-medium">{project.name}</h2>
          <span className="truncate font-mono text-xs text-muted-foreground">{project.folder}</span>
        </div>
        <ProjectTabMenu tab={tab} onSelect={setTab} />
      </div>

      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {tab === 'overview' ? (
        <div className="flex flex-col gap-3">
          <ProjectOverviewPane overview={overview} onOpenThread={onOpenThread} onChanged={onChanged} />

          <div className="flex flex-col gap-2 border-t pt-3">
            <h3 className="text-sm font-medium">Areas</h3>
            <ul className="flex flex-wrap gap-1">
              {overview.areas.map((area) => (
                <li key={area.id}>
                  <Badge variant="outline" className="text-[10px]">
                    {area.slug}
                    {area.path === '' ? '' : ` → ${area.path}`}
                  </Badge>
                </li>
              ))}
              {overview.areas.length === 0 ? (
                <li className="text-xs text-muted-foreground">No areas yet: the whole repository is the project.</li>
              ) : null}
            </ul>
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                void run(async () => {
                  await createProjectArea(project.id, { name: areaName, path: areaName })
                  setAreaName('')
                })
              }}
            >
              <div className="flex flex-1 flex-col gap-1">
                <Label htmlFor="project-area-name">Path inside the repository</Label>
                <Input
                  id="project-area-name"
                  value={areaName}
                  required
                  placeholder="apps/backend"
                  onChange={(event) => setAreaName(event.target.value)}
                />
              </div>
              <Button type="submit" variant="outline" size="sm" disabled={busy}>
                Add area
              </Button>
            </form>
          </div>
        </div>
      ) : null}

      {tab === 'agents' ? (
        <ProjectAgentsPane projectId={project.id} onOpenProviders={onOpenProviders} />
      ) : null}

      {tab === 'skills' ? <ProjectSkillsPane projectId={project.id} /> : null}

      {tab === 'mcp' ? <ProjectMcpPane projectId={project.id} /> : null}

      {tab === 'settings' ? (
        <ProjectSettingsPane
          project={project}
          environments={environments}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  )
}
