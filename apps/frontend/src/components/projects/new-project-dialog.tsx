import { useEffect, useState } from 'react'

import type { EnvironmentListing } from '../../lib/environment-api.ts'
import { listEnvironments } from '../../lib/environment-api.ts'
import type { Project, ProjectMode } from '../../lib/project-api.ts'
import { PROJECT_MODES, createProject } from '../../lib/project-api.ts'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'
import { Spinner } from '../ui/spinner.tsx'

const selectClass =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30'

const MODE_LABELS: Readonly<Record<ProjectMode, string>> = {
  clone: 'Clone a repository',
  init: 'Start an empty repository',
  empty: 'Adopt a folder that is already there',
}

/**
 * The one dialog that creates a project.
 *
 * It asks the three things a project needs: a name, the environment whose folder it is created in, and how that folder
 * comes to exist. A clone names a remote (and may name its branch); an init starts an empty repository; adopting keeps a
 * folder that is already there. Environments are read here because a project cannot be created without one, so an
 * install with none is told where to make one instead of being shown a form that cannot submit.
 */
export function NewProjectDialog({
  onCreated,
  onOpenEnvironments,
  onCancel,
}: {
  readonly onCreated: (project: Project) => void
  /** Opens Settings → Environments, where an install's first environment is created. */
  readonly onOpenEnvironments: () => void
  readonly onCancel: () => void
}) {
  const [environments, setEnvironments] = useState<readonly EnvironmentListing[] | null>(null)
  const [environmentId, setEnvironmentId] = useState('')
  const [name, setName] = useState('')
  const [mode, setMode] = useState<ProjectMode>('clone')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [defaultBranch, setDefaultBranch] = useState('')
  const [areaHint, setAreaHint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void listEnvironments().then(
      (loaded) => {
        if (cancelled) return
        setEnvironments(loaded)
        setEnvironmentId(loaded[0]?.id ?? '')
      },
      (failure: unknown) => {
        if (cancelled) return
        setError(failure instanceof Error ? failure.message : 'the environments failed to load')
        setEnvironments([])
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  const ready =
    environments !== null &&
    environmentId !== '' &&
    name.trim() !== '' &&
    (mode !== 'clone' || remoteUrl.trim() !== '')

  async function submit() {
    if (!ready || busy) return
    setBusy(true)
    setError(null)

    try {
      const created = await createProject({
        name: name.trim(),
        mode,
        environmentId,
        ...(mode === 'clone' ? { remoteUrl: remoteUrl.trim() } : {}),
        ...(mode === 'clone' && defaultBranch.trim() !== '' ? { defaultBranch: defaultBranch.trim() } : {}),
        ...(areaHint.trim() === '' ? {} : { areaHint: areaHint.trim() }),
      })
      onCreated(created)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'the project was not created')
      setBusy(false)
    }
  }

  const cancel = (
    <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
      Cancel
    </Button>
  )

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="presentation">
      <dialog
        open
        aria-label="New project"
        className="static m-0 flex w-full max-w-md flex-col gap-3 rounded-lg border bg-background p-4 text-foreground shadow-lg"
      >
        <h2 className="font-medium">New project</h2>

        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {environments === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Loading environments…
          </p>
        ) : environments.length === 0 ? (
          // A load failure is already the alert above; "no environments yet" would be a claim it cannot make.
          error !== null ? null : (
            <div className="flex flex-col gap-2 rounded-md border border-dashed p-3 text-sm">
              <p className="text-muted-foreground">
                No environments yet. A project is created in one, so create an environment first.
              </p>
              <Button type="button" size="sm" variant="ghost" className="w-fit" onClick={onOpenEnvironments}>
                Open environments settings
              </Button>
              <div className="flex justify-end">{cancel}</div>
            </div>
          )
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <div className="flex flex-col gap-1">
              <Label htmlFor="new-project-name">Name</Label>
              <Input
                id="new-project-name"
                value={name}
                required
                placeholder="chord-postgres"
                onChange={(event) => setName(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Its folder is this name, slugged, inside the environment.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="new-project-environment">Environment</Label>
              <select
                id="new-project-environment"
                className={selectClass}
                value={environmentId}
                required
                onChange={(event) => setEnvironmentId(event.target.value)}
              >
                {environments.map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.name} · {environment.folder}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">The container the folder is created in.</p>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="new-project-mode">How the folder comes to exist</Label>
              <select
                id="new-project-mode"
                className={selectClass}
                value={mode}
                onChange={(event) => setMode(event.target.value as ProjectMode)}
              >
                {PROJECT_MODES.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {MODE_LABELS[candidate]}
                  </option>
                ))}
              </select>
              {mode === 'empty' ? (
                <p className="text-xs text-muted-foreground">
                  A folder of this name must already be in the environment; what is in it is left as it is.
                </p>
              ) : null}
            </div>

            {mode === 'clone' ? (
              <>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="new-project-remote">Remote URL</Label>
                  <Input
                    id="new-project-remote"
                    value={remoteUrl}
                    required
                    placeholder="https://github.com/Tctcl/chord-postgres.git"
                    onChange={(event) => setRemoteUrl(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Cloned with the GitHub token in this install&rsquo;s credentials, so a private repository works.
                  </p>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="new-project-branch">Default branch (optional)</Label>
                  <Input
                    id="new-project-branch"
                    value={defaultBranch}
                    placeholder="main"
                    onChange={(event) => setDefaultBranch(event.target.value)}
                  />
                </div>
              </>
            ) : null}

            <div className="flex flex-col gap-1">
              <Label htmlFor="new-project-area">First area (optional)</Label>
              <Input
                id="new-project-area"
                value={areaHint}
                placeholder="apps/backend"
                onChange={(event) => setAreaHint(event.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2">
              {cancel}
              <Button type="submit" size="sm" disabled={!ready || busy}>
                {busy ? 'Creating…' : 'Create project'}
              </Button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  )
}
