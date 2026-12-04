import { useEffect, useState } from 'react'

import type { WorkspaceSummary } from '../../lib/chat-api.ts'
import type { EnvironmentListing } from '../../lib/environment-api.ts'
import { listEnvironments } from '../../lib/environment-api.ts'
import type { Project, ProjectMode, ProjectOverview } from '../../lib/project-api.ts'
import {
  PROJECT_MODES,
  archiveProject,
  createProject,
  createProjectArea,
  listProjects,
  readProjectOverview,
  updateProject,
} from '../../lib/project-api.ts'
import { ProjectOverviewPane } from '../projects/project-overview.tsx'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../ui/empty.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'
import { Spinner } from '../ui/spinner.tsx'

const MODE_LABELS: Readonly<Record<ProjectMode, string>> = {
  clone: 'Clone a repository',
  init: 'Start an empty repository',
  empty: 'Adopt a folder that is already there',
}

/**
 * The projects of one workspace: one row per repository, the form that adds another, and the selected project's page.
 *
 * A project is one git repository, cloned into an environment's folder: this tab is the only place a folder is created,
 * so it is also where the project names the environment it runs in. A project with none is readable and runs nowhere.
 */
export function WorkspaceProjects({
  workspace,
  onOpenThread,
}: {
  workspace: WorkspaceSummary
  onOpenThread: (threadId: string) => void
}) {
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<ProjectOverview | null>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  const [environments, setEnvironments] = useState<EnvironmentListing[]>([])
  const [environmentId, setEnvironmentId] = useState('')

  const [name, setName] = useState('')
  const [mode, setMode] = useState<ProjectMode>('clone')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [areaHint, setAreaHint] = useState('')
  const [areaName, setAreaName] = useState('')

  useEffect(() => {
    let cancelled = false
    void listProjects(workspace.id).then(
      (loaded) => {
        if (cancelled) return
        setProjects(loaded)
        setLoading(false)
      },
      (failure: unknown) => {
        if (cancelled) return
        setError(failure instanceof Error ? failure.message : 'projects failed to load')
        setLoading(false)
      },
    )

    return () => {
      cancelled = true
    }
  }, [workspace.id, nonce])

  // Where a project can run: environments belong to the install, not to this workspace, so they are read on their own.
  useEffect(() => {
    let cancelled = false
    void listEnvironments().then(
      (loaded) => {
        if (cancelled) return
        setEnvironments(loaded)
        setEnvironmentId((current) => (current !== '' ? current : (loaded[0]?.id ?? '')))
      },
      () => {
        // The list is an offer, not a requirement: a failure leaves the created project without one, which is a state.
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  const reload = (): void => setNonce((value) => value + 1)

  const open = (project: Project): void => {
    setError(null)
    void readProjectOverview(project.id).then(setSelected, (failure: unknown) => {
      setError(failure instanceof Error ? failure.message : 'the project failed to load')
    })
  }

  /** A write anywhere in this tab changes the list and the page, so both are read again from the server. */
  const refresh = (): void => {
    reload()
    if (selected !== null) {
      void readProjectOverview(selected.project.id).then(setSelected, () => undefined)
    }
  }

  async function run(work: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await work()
      reload()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'the change was not saved')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-xl text-sm text-muted-foreground">
          A project is one git repository in this workspace&rsquo;s container. Conversations filed under it start in its
          folder, read its AGENTS.md, and track goals, backlog, notes, releases and test results against it.
        </p>
        <Button variant="outline" size="sm" onClick={() => setAdding((current) => !current)}>
          {adding ? 'Cancel' : 'New project'}
        </Button>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {adding ? (
        <form
          className="flex flex-col gap-2 rounded-md border p-3"
          onSubmit={(event) => {
            event.preventDefault()
            void run(async () => {
              await createProject(workspace.id, {
                name,
                mode,
                environmentId,
                ...(mode === 'clone' ? { remoteUrl } : {}),
                ...(areaHint.trim() === '' ? {} : { areaHint: areaHint.trim() }),
              })
              setName('')
              setRemoteUrl('')
              setAreaHint('')
              setAdding(false)
            })
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="project-name">Name</Label>
            <Input
              id="project-name"
              value={name}
              required
              placeholder="chord-postgres"
              onChange={(event) => setName(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">The folder it clones into is this name, slugged.</p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="project-mode">How the folder comes to exist</Label>
            <select
              id="project-mode"
              className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
              value={mode}
              onChange={(event) => setMode(event.target.value as ProjectMode)}
            >
              {PROJECT_MODES.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {MODE_LABELS[candidate]}
                </option>
              ))}
            </select>
          </div>
          {mode === 'clone' ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="project-remote">Remote URL</Label>
              <Input
                id="project-remote"
                value={remoteUrl}
                required
                placeholder="https://github.com/Tctcl/chord-postgres.git"
                onChange={(event) => setRemoteUrl(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Cloned with the GitHub token in this install&rsquo;s credentials, so a private repository works.
              </p>
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <Label htmlFor="project-environment">Environment</Label>
            <select
              id="project-environment"
              className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
              value={environmentId}
              required
              onChange={(event) => setEnvironmentId(event.target.value)}
            >
              {environments.length === 0 ? <option value="">No environments yet</option> : null}
              {environments.map((environment) => (
                <option key={environment.id} value={environment.id}>
                  {environment.name} · {environment.folder}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              The container the folder is created in. Add or start one in Settings → Environments.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="project-area">First area (optional)</Label>
            <Input
              id="project-area"
              value={areaHint}
              placeholder="apps/backend"
              onChange={(event) => setAreaHint(event.target.value)}
            />
          </div>
          <div>
            <Button type="submit" size="sm" disabled={busy || environmentId === ''}>
              {busy ? 'Creating…' : 'Create project'}
            </Button>
          </div>
        </form>
      ) : null}

      {loading ? (
        <Spinner />
      ) : projects.length === 0 ? (
        <Empty className="p-4">
          <EmptyHeader>
            <EmptyTitle className="text-sm">No projects in this workspace.</EmptyTitle>
            <EmptyDescription className="text-xs">
              Clone a repository, start an empty one, or adopt a folder that is already in the container.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex flex-col gap-1">
          {projects.map((project) => (
            <li key={project.id} className="flex items-center gap-2 rounded-md border px-2 py-1.5">
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left text-sm hover:underline"
                aria-current={selected?.project.id === project.id ? 'true' : undefined}
                onClick={() => open(project)}
              >
                {project.name}
              </button>
              <Badge variant="secondary" className="shrink-0 text-[10px]">
                {project.folder}
              </Badge>
              <span className="shrink-0 text-xs text-muted-foreground">{project.defaultBranch}</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  void run(() => archiveProject(project.id))
                }}
              >
                Archive
              </Button>
            </li>
          ))}
        </ul>
      )}

      {selected === null ? null : (
        <div className="flex flex-col gap-3 rounded-md border p-3">
          <ProjectOverviewPane overview={selected} onOpenThread={onOpenThread} onChanged={refresh} />

          <div className="flex flex-col gap-2 border-t pt-3">
            <h3 className="text-sm font-medium">Environment</h3>
            <select
              aria-label={`Environment of ${selected.project.name}`}
              className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
              value={projects.find((candidate) => candidate.id === selected.project.id)?.environmentId ?? ''}
              onChange={(event) => {
                const next = event.target.value
                void run(async () => {
                  await updateProject(selected.project.id, { environmentId: next === '' ? null : next })
                })
              }}
            >
              <option value="">None — runs nowhere</option>
              {environments.map((environment) => (
                <option key={environment.id} value={environment.id}>
                  {environment.name} · {environment.folder}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              A project with no environment keeps its page and its items; its conversations run with no container.
            </p>
          </div>

          <div className="flex flex-col gap-2 border-t pt-3">
            <h3 className="text-sm font-medium">Areas</h3>
            <ul className="flex flex-wrap gap-1">
              {selected.areas.map((area) => (
                <li key={area.id}>
                  <Badge variant="outline" className="text-[10px]">
                    {area.slug}
                    {area.path === '' ? '' : ` → ${area.path}`}
                  </Badge>
                </li>
              ))}
              {selected.areas.length === 0 ? (
                <li className="text-xs text-muted-foreground">No areas yet: the whole repository is the project.</li>
              ) : null}
            </ul>
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                void run(async () => {
                  await createProjectArea(selected.project.id, { name: areaName, path: areaName })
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
      )}
    </div>
  )
}
