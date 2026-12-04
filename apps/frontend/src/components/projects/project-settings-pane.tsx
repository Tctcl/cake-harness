import { useState } from 'react'

import type { ProjectOverview } from '../../lib/project-api.ts'
import { archiveProject, updateProject } from '../../lib/project-api.ts'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'

const messageOf = (failure: unknown, fallback: string): string => (failure instanceof Error ? failure.message : fallback)

/** One labelled fact: what a project was created with, which the page shows rather than asks again. */
function Fact({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  )
}

/**
 * The Settings tab of a project: what it is called, where its folder lives, which repository it came from, the
 * environment its conversations run in, its default branch, and the way out.
 *
 * The folder and the repository are shown but not edited: they name what was created on disk, and renaming them here
 * would leave the folder behind.
 */
export function ProjectSettingsPane({
  project,
  environments,
  onChanged,
}: {
  readonly project: ProjectOverview['project'] & { readonly environmentId: string | null }
  readonly environments: readonly { readonly id: string; readonly name: string; readonly folder: string }[]
  readonly onChanged: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await work()
      setError(null)
      onChanged()
    } catch (failure) {
      setError(messageOf(failure, 'that change did not save'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">Settings</h3>
        <p className="text-xs text-muted-foreground">What this project is, and where its conversations run.</p>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Fact label="Name">{project.name}</Fact>
        <Fact label="Folder">
          <span className="font-mono text-xs">{project.folder}</span>
        </Fact>
        <Fact label="Repository">
          {project.remoteUrl === null ? <span className="text-muted-foreground">None — the folder was not cloned</span> : (
            <span className="break-all font-mono text-xs">{project.remoteUrl}</span>
          )}
        </Fact>
        <Fact label="Default branch">
          <Badge variant="secondary" className="text-[10px]">
            {project.defaultBranch}
          </Badge>
        </Fact>
      </dl>

      <div className="flex flex-col gap-1">
        <label className="text-sm font-medium" htmlFor="project-settings-environment">
          Environment
        </label>
        <select
          id="project-settings-environment"
          className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
          value={project.environmentId ?? ''}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value
            void run(async () => {
              await updateProject(project.id, { environmentId: next === '' ? null : next })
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

      <div className="flex flex-col gap-1 border-t pt-3">
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          className="self-start"
          onClick={() => {
            void run(async () => {
              await archiveProject(project.id)
            })
          }}
        >
          Archive this project
        </Button>
        <p className="text-xs text-muted-foreground">
          Archiving takes it out of the list; its conversations and items stay where they are.
        </p>
      </div>
    </div>
  )
}
