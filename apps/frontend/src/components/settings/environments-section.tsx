import { useEffect, useState } from 'react'

import type { DevEnvironment, EnvironmentDetail, EnvironmentListing, EnvironmentStatus, SshAccess } from '../../lib/environment-api.ts'
import {
  createEnvironment,
  deleteEnvironment,
  getEnvironment,
  getEnvironmentSsh,
  listEnvironments,
  setEnvironmentImage,
  startEnvironment,
  stopEnvironment,
} from '../../lib/environment-api.ts'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Spinner } from '../ui/spinner.tsx'
import { EnvironmentLogs } from '../environments/environment-logs.tsx'
import { EnvironmentResources } from '../environments/environment-resources.tsx'
import { EnvironmentSsh } from '../environments/environment-ssh.tsx'
import { EnvironmentTooling } from '../environments/environment-tooling.tsx'
import { MasterDetail } from '../layout/master-detail.tsx'

type BusyAction = 'start' | 'stop' | 'restart' | 'image' | null

const messageOf = (failure: unknown, fallback: string): string =>
  failure instanceof Error ? failure.message : fallback

const statusLabel = (status: EnvironmentStatus): string => {
  if (status === 'running') return 'Running'
  if (status === 'restarting') return 'Restarting'
  if (status === 'stopped') return 'Stopped'

  return 'Missing'
}

/**
 * One environment: where it is, what it is running, and the controls that change it. Start and stop belong here because
 * the container belongs to the environment — a project only names it, and a conversation only runs in it.
 */
function EnvironmentDetailPanel({
  environmentId,
  environmentName,
  onOpenSshKeys,
  onOpenTerminal,
  onSaved,
  onDeleted,
}: {
  environmentId: string
  environmentName: string | undefined
  onOpenSshKeys: () => void
  onOpenTerminal: (environmentId: string) => void
  onSaved: (environment: DevEnvironment) => void
  onDeleted: (environmentId: string) => void
}) {
  const [environment, setEnvironment] = useState<EnvironmentDetail | null>(null)
  const [ssh, setSsh] = useState<SshAccess | null>(null)
  const [image, setImage] = useState('')
  const [busy, setBusy] = useState<BusyAction>(null)
  const [error, setError] = useState<string | null>(null)

  // The caller keys this panel on the id, so switching environments remounts it and nothing stale is shown.
  useEffect(() => {
    let cancelled = false
    void Promise.all([getEnvironment(environmentId), getEnvironmentSsh(environmentId)]).then(
      ([loaded, access]) => {
        if (cancelled) return
        setEnvironment(loaded)
        setSsh(access)
        setImage(loaded.image)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the environment failed to load'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [environmentId])

  async function read() {
    const [reloaded, access] = await Promise.all([getEnvironment(environmentId), getEnvironmentSsh(environmentId)])
    setEnvironment(reloaded)
    setSsh(access)
    setImage(reloaded.image)
    onSaved(reloaded)
  }

  async function changeState(action: Exclude<BusyAction, 'image' | null>) {
    setBusy(action)
    setError(null)
    try {
      if (action === 'stop' || action === 'restart') await stopEnvironment(environmentId)
      if (action === 'start' || action === 'restart') await startEnvironment(environmentId)
      await read()
    } catch (failure) {
      setError(messageOf(failure, 'the container did not change state'))
    } finally {
      setBusy(null)
    }
  }

  async function saveImage(event: React.FormEvent) {
    event.preventDefault()
    const trimmed = image.trim()
    if (trimmed === '') return

    setBusy('image')
    setError(null)
    try {
      await setEnvironmentImage(environmentId, trimmed)
      await read()
    } catch (failure) {
      setError(messageOf(failure, 'the image could not be saved'))
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    setBusy(null)
    setError(null)
    try {
      await deleteEnvironment(environmentId)
      onDeleted(environmentId)
    } catch (failure) {
      // A project that names it is the one refusal worth reading: the message names the projects to move first.
      setError(messageOf(failure, 'the environment could not be deleted'))
    }
  }

  if (environment === null) {
    return error === null ? (
      <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Loading the environment…</p>
    ) : (
      <p role="alert" className="text-sm text-destructive">{error}</p>
    )
  }

  const running = environment.status === 'running'
  const restarting = environment.status === 'restarting'

  return (
    <div className="flex flex-col gap-4 text-sm">
      <section aria-label="Container status" className="flex flex-col gap-3 rounded-md border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-medium">Container</h2>
          <Badge variant={running ? 'default' : restarting ? 'destructive' : 'secondary'}>
            {statusLabel(environment.status)}
          </Badge>
          <div className="ml-auto flex flex-wrap gap-2">
            {restarting ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                aria-busy={busy === 'stop'}
                onClick={() => void changeState('stop')}
              >
                {busy === 'stop' ? 'Stopping…' : 'Stop'}
              </Button>
            ) : running ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  aria-busy={busy === 'restart'}
                  onClick={() => void changeState('restart')}
                >
                  {busy === 'restart' ? 'Restarting…' : 'Restart'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  aria-busy={busy === 'stop'}
                  onClick={() => void changeState('stop')}
                >
                  {busy === 'stop' ? 'Stopping…' : 'Stop'}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={busy !== null}
                aria-busy={busy === 'start'}
                onClick={() => void changeState('start')}
              >
                {busy === 'start' ? 'Starting…' : 'Start'}
              </Button>
            )}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {environment.containerId === null
            ? 'The container has not been created yet. Start it from the image below.'
            : `Container ${environment.containerId}`}
        </p>
        {restarting ? (
          <p role="alert" className="text-sm text-destructive">
            The container keeps exiting and Docker restarts it. The log below shows why; Stop ends the loop.
          </p>
        ) : null}

        <details className="rounded-md border bg-muted/20 p-3">
          <summary className="cursor-pointer font-medium">Image</summary>
          <form className="mt-3 flex flex-col gap-2" onSubmit={(event) => void saveImage(event)}>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Container image"
                value={image}
                placeholder="node:26"
                onChange={(event) => setImage(event.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                disabled={busy !== null || image.trim() === '' || image.trim() === environment.image}
              >
                {busy === 'image' ? 'Saving…' : 'Save'}
              </Button>
            </div>
            <span className="text-xs text-muted-foreground">
              An image change applies the next time a missing container is created; a running container keeps its image.
            </span>
          </form>
        </details>
      </section>

      {/* Any container that exists has a log, and a stopped or looping one is exactly when it is needed. */}
      {environment.containerId === null ? null : <EnvironmentLogs environmentId={environment.id} />}

      {running ? (
        <EnvironmentResources environmentId={environment.id} />
      ) : (
        <p className="rounded-md border border-dashed p-4 text-muted-foreground">
          Start the container to see live resource usage.
        </p>
      )}

      <section aria-label="Terminal access" className="flex items-center justify-between gap-4 rounded-md border p-4">
        <div>
          <h2 className="font-medium">Terminal</h2>
          <p className="text-xs text-muted-foreground">Open a shell in this environment’s container.</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => onOpenTerminal(environment.id)}>
          Open terminal
        </Button>
      </section>

      <EnvironmentSsh
        environmentId={environment.id}
        environmentName={environmentName ?? environment.name}
        folder={environment.folder}
        access={ssh}
        onOpenSshKeys={onOpenSshKeys}
      />

      <EnvironmentTooling
        environmentId={environment.id}
        tools={environment.tooling}
        restarting={busy === 'restart'}
        onRestart={async () => await changeState('restart')}
      />

      <section aria-label="Delete environment" className="flex items-center justify-between gap-4 rounded-md border p-4">
        <div>
          <h2 className="font-medium">Delete</h2>
          <p className="text-xs text-muted-foreground">
            Refused while a project names this environment; the message names them.
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => void remove()}>
          Delete
        </Button>
      </section>

      {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}
    </div>
  )
}

/**
 * Settings → Environments: the places a conversation can run in. Nothing else creates one — a project picks one, and a
 * conversation with no project picks one when it starts.
 */
export function EnvironmentsSection({
  onOpenSshKeys,
  onOpenTerminal,
}: {
  onOpenSshKeys: () => void
  onOpenTerminal: (environmentId: string) => void
}) {
  const [environments, setEnvironments] = useState<EnvironmentListing[] | null>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = (): void => {
    void listEnvironments().then(
      (loaded) => {
        setEnvironments(loaded)
        setError(null)
      },
      (failure: unknown) => setError(messageOf(failure, 'the environments failed to load')),
    )
  }

  useEffect(load, [])

  async function create() {
    if (name.trim() === '') return
    setBusy(true)
    setError(null)
    try {
      const saved = await createEnvironment({
        name: name.trim(),
        ...(folder.trim() === '' ? {} : { folder: folder.trim() }),
      })
      setName('')
      setFolder('')
      setSelection(saved.id)
      load()
    } catch (failure) {
      setError(messageOf(failure, 'the environment could not be created'))
    } finally {
      setBusy(false)
    }
  }

  const replace = (saved: DevEnvironment): void =>
    setEnvironments((current) => current?.map((candidate) =>
      candidate.id === saved.id ? { ...candidate, ...saved } : candidate) ?? null)

  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="max-w-3xl text-muted-foreground">
        Environments are the containers a conversation runs in. A project names one; a conversation with no project picks
        one when it starts.
      </p>
      {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}

      {environments === null ? (
        <p className="flex items-center gap-2 text-muted-foreground"><Spinner /> Loading environments…</p>
      ) : (
        <MasterDetail
          listLabel="Environments"
          newLabel="New environment"
          items={environments.map((environment) => ({
            id: environment.id,
            name: environment.name,
            detail:
              environment.projects.length === 0
                ? environment.folder
                : `${environment.folder} · ${environment.projects.map((project) => project.name).join(', ')}`,
            badge: <Badge variant="outline">{environment.kind === 'docker-container' ? 'container' : 'host'}</Badge>,
          }))}
          selection={selection}
          onSelect={setSelection}
          emptyText="No environments yet."
          renderDetail={(item) => {
            if (item === undefined) {
              return (
                <div className="flex flex-col gap-3 rounded-md border p-4">
                  <h2 className="font-medium">New environment</h2>
                  <label htmlFor="environment-name" className="font-medium">Name</label>
                  <Input
                    id="environment-name"
                    placeholder="Node"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <label htmlFor="environment-folder" className="font-medium">Folder</label>
                  <Input
                    id="environment-folder"
                    placeholder="/home/dev/workspace"
                    value={folder}
                    onChange={(event) => setFolder(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    The working root on the container: a project’s folder and a conversation’s files are resolved inside
                    it. Leave it empty for /home/dev/workspace.
                  </p>
                  <div>
                    <Button type="button" size="sm" disabled={busy || name.trim() === ''} onClick={() => void create()}>
                      {busy ? 'Creating…' : 'Create environment'}
                    </Button>
                  </div>
                </div>
              )
            }

            return (
              <EnvironmentDetailPanel
                key={item.id}
                environmentId={item.id}
                environmentName={item.name}
                onOpenSshKeys={onOpenSshKeys}
                onOpenTerminal={onOpenTerminal}
                onSaved={replace}
                onDeleted={(deleted) => {
                  setSelection(null)
                  setEnvironments((current) => current?.filter((candidate) => candidate.id !== deleted) ?? null)
                }}
              />
            )
          }}
        />
      )}
    </div>
  )
}
