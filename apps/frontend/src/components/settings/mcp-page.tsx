import { useCallback, useEffect, useState } from 'react'

import type { McpAuthKind, McpServer, McpServerAuth, McpServerUsage } from '../../lib/mcp-api.ts'
import { mcpAuthApi, mcpServerApi } from '../../lib/mcp-api.ts'
import { oauthCallbackOf, pathOfSection } from '../../lib/settings-history.ts'
import { MasterDetail, NEW_SELECTION } from '../layout/master-detail.tsx'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'
import { Spinner } from '../ui/spinner.tsx'

const messageOf = (failure: unknown, fallback: string): string => (failure instanceof Error ? failure.message : fallback)

/** The word each kind is shown as, so the list never speaks in column names. */
const AUTH_KIND_LABEL: Record<McpAuthKind, string> = {
  none: 'no auth',
  key: 'API key or header',
  bearer: 'bearer token',
  oauth: 'OAuth 2.1 sign-in',
  env: 'environment variable',
}

const AUTH_KINDS: readonly McpAuthKind[] = ['none', 'key', 'bearer', 'oauth', 'env']

interface EnvRow {
  readonly name: string
  readonly value: string
}

interface ServerDraft {
  readonly id: string | null
  readonly name: string
  readonly description: string
  readonly icon: string
  readonly transport: 'stdio' | 'http'
  readonly rows: readonly string[]
  readonly cwd: string
  readonly url: string
  readonly env: readonly EnvRow[]
}

const EMPTY: ServerDraft = {
  id: null,
  name: '',
  description: '',
  icon: '',
  transport: 'stdio',
  rows: [''],
  cwd: '',
  url: '',
  env: [],
}

const draftOf = (server: McpServer): ServerDraft => ({
  id: server.id,
  name: server.name,
  description: server.description,
  icon: server.icon ?? '',
  transport: server.transport,
  rows: [server.command ?? '', ...server.args],
  cwd: server.cwd ?? '',
  url: server.url ?? '',
  env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
})

const inputOf = (draft: ServerDraft) => {
  const base = {
    name: draft.name.trim(),
    description: draft.description,
    icon: draft.icon.trim() === '' ? null : draft.icon.trim(),
  }
  if (draft.transport === 'http') return { ...base, transport: 'http' as const, url: draft.url.trim() }

  return {
    ...base,
    transport: 'stdio' as const,
    command: (draft.rows[0] ?? '').trim(),
    args: draft.rows.slice(1).map((row) => row.trim()).filter((row) => row !== ''),
    cwd: draft.cwd.trim() === '' ? null : draft.cwd.trim(),
    env: Object.fromEntries(
      draft.env.filter((row) => row.name.trim() !== '').map((row) => [row.name.trim(), row.value]),
    ),
  }
}

const summaryOf = (server: McpServer): string =>
  server.transport === 'http'
    ? (server.url ?? '')
    : [server.command ?? '', ...server.args].filter((part) => part !== '').join(' ')

/**
 * Settings → MCP: one owner-level catalog of servers, the auth methods beside each, and who may reach it. The server is
 * described once because every container of an install runs the same image; what is per project is enabling it, and
 * what is per agent is which of its auth methods a run uses.
 */
export function McpPage() {
  const [servers, setServers] = useState<McpServer[] | null>(null)
  const [archived, setArchived] = useState<McpServer[]>([])
  const [selection, setSelection] = useState<string | null>(null)
  const [draft, setDraft] = useState<ServerDraft>(EMPTY)
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const reload = useCallback(() => setNonce((value) => value + 1), [])

  // A sign-in the server redirected back here carries `code` and `state` in the address bar. Finishing it is the same
  // call the paste box makes; the query is cleared first so a reload cannot try the one-use state again.
  useEffect(() => {
    const callback = oauthCallbackOf(window.location.search)
    if (callback === null) return
    window.history.replaceState(null, '', pathOfSection('mcp'))
    void mcpAuthApi.finishOauth({ code: callback.code, ...(callback.state === null ? {} : { state: callback.state }) }).then(
      () => {
        setNotice('The MCP sign-in is complete.')
        reload()
      },
      (failure: unknown) => {
        setError(messageOf(failure, 'the MCP sign-in could not be completed'))
      },
    )
  }, [reload])

  useEffect(() => {
    let cancelled = false
    void Promise.all([mcpServerApi.list(false), mcpServerApi.list(true)]).then(
      ([live, gone]) => {
        if (cancelled) return
        setServers(live)
        setArchived(gone)
        setError(null)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the MCP servers failed to load'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [nonce])

  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await action()
      setError(null)
    } catch (failure) {
      setError(messageOf(failure, 'that could not be saved'))
    } finally {
      setBusy(false)
      reload()
    }
  }

  const select = (id: string | null): void => {
    setSelection(id)
    if (id === NEW_SELECTION) {
      setDraft(EMPTY)

      return
    }
    const found = servers?.find((server) => server.id === id)
    if (found !== undefined) setDraft(draftOf(found))
  }

  const canSave =
    draft.name.trim() !== '' && (draft.transport === 'http' ? draft.url.trim() !== '' : (draft.rows[0] ?? '').trim() !== '')

  const save = (): void => {
    if (!canSave) return
    const input = inputOf(draft)
    void run(async () => {
      const saved = draft.id === null ? await mcpServerApi.create(input) : await mcpServerApi.update(draft.id, input)
      setSelection(saved.id)
      setDraft(draftOf(saved))
    })
  }

  const patch = (next: Partial<ServerDraft>): void => setDraft((current) => ({ ...current, ...next }))

  if (servers === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        {error === null ? (
          <>
            <Spinner /> Loading MCP servers…
          </>
        ) : (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </p>
    )
  }

  const archivedGroup =
    archived.length === 0 ? null : (
      <details className="rounded-md border p-3 text-sm">
        <summary className="cursor-pointer text-muted-foreground">Archived servers ({archived.length})</summary>
        <ul className="mt-2 flex flex-col gap-2">
          {archived.map((server) => (
            <li key={server.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{server.name}</span>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void run(async () => await mcpServerApi.setArchived(server.id, false))}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      </details>
    )

  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="max-w-3xl text-muted-foreground">
        A server is described once for the whole install, with every way it can authenticate. A project enables the
        servers it may use; an agent names a server and, when it has several, the auth method its runs spend.
      </p>
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {notice === null ? null : <output className="text-muted-foreground">{notice}</output>}
      <MasterDetail
        listLabel="MCP servers"
        newLabel="Add server"
        items={servers.map((server) => ({
          id: server.id,
          name: `${server.icon === null ? '' : `${server.icon} `}${server.name}`,
          detail: server.description || summaryOf(server),
          badge: (
            <Badge variant="secondary" className="text-[10px] font-normal">
              {server.transport}
            </Badge>
          ),
        }))}
        selection={selection}
        onSelect={select}
        emptyText="No MCP server is configured yet."
        archived={archivedGroup}
        renderDetail={(item) => (
          <form
            aria-label={draft.id === null ? 'New MCP server' : `Edit ${draft.name}`}
            className="flex max-w-2xl flex-col gap-3 rounded-md border p-4"
            onSubmit={(event) => {
              event.preventDefault()
              save()
            }}
          >
            <div className="flex items-center gap-2">
              <span className="font-medium">{draft.id === null ? 'New server' : draft.name}</span>
              {draft.id === null ? null : (
                <Badge variant="secondary" className="text-[10px] font-normal">
                  {draft.transport}
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-[4rem_1fr] gap-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="mcp-icon">Icon</Label>
                <Input
                  id="mcp-icon"
                  maxLength={16}
                  placeholder="🐙"
                  value={draft.icon}
                  onChange={(event) => patch({ icon: event.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="mcp-name">Name</Label>
                <Input
                  id="mcp-name"
                  required
                  placeholder="github"
                  value={draft.name}
                  onChange={(event) => patch({ name: event.target.value })}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="mcp-description">Description</Label>
              <Input
                id="mcp-description"
                placeholder="What the server gives a run"
                value={draft.description}
                onChange={(event) => patch({ description: event.target.value })}
              />
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="mcp-transport">Transport</Label>
              <select
                id="mcp-transport"
                className="h-9 w-fit rounded-md border bg-transparent px-2 text-sm"
                value={draft.transport}
                onChange={(event) => patch({ transport: event.target.value === 'http' ? 'http' : 'stdio' })}
              >
                <option value="stdio">stdio — a command run in the container</option>
                <option value="http">http — an endpoint</option>
              </select>
            </div>

            {draft.transport === 'http' ? (
              <div className="flex flex-col gap-1">
                <Label htmlFor="mcp-url">URL</Label>
                <Input
                  id="mcp-url"
                  placeholder="https://example.com/mcp"
                  value={draft.url}
                  onChange={(event) => patch({ url: event.target.value })}
                />
              </div>
            ) : (
              <CommandEditor draft={draft} patch={patch} />
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={busy || !canSave}>
                {draft.id === null ? 'Add server' : 'Save'}
              </Button>
              {draft.id === null ? null : (
                <>
                  <Button type="button" size="sm" variant="ghost" onClick={() => select(item?.id ?? null)}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void run(async () => await mcpServerApi.setArchived(draft.id ?? '', true))}
                  >
                    Archive
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await mcpServerApi.remove(draft.id ?? '')
                        setSelection(null)
                      })
                    }
                  >
                    Delete
                  </Button>
                </>
              )}
            </div>

            {draft.id === null ? null : (
              <ServerDetail serverId={draft.id} busy={busy} run={run} onChanged={reload} />
            )}
          </form>
        )}
      />
    </div>
  )
}

/** stdio's command line as one box per word, plus the directory and the literal variables it starts with. */
function CommandEditor({ draft, patch }: { draft: ServerDraft; patch: (next: Partial<ServerDraft>) => void }) {
  const setRow = (index: number, value: string): void =>
    patch({ rows: draft.rows.map((row, position) => (position === index ? value : row)) })

  return (
    <>
      <div className="flex flex-col gap-1">
        <span className="font-medium">Command</span>
        <span className="text-xs text-muted-foreground">
          One box per word: <code className="font-mono">npx</code>, then <code className="font-mono">-y</code>, then the
          package.
        </span>
        {draft.rows.map((row, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input
              aria-label={index === 0 ? 'Command' : `Argument ${index}`}
              placeholder={index === 0 ? 'npx' : '-y'}
              className="font-mono"
              value={row}
              onChange={(event) => setRow(index, event.target.value)}
            />
            {index === 0 ? null : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Remove argument ${index}`}
                onClick={() => patch({ rows: draft.rows.filter((_, position) => position !== index) })}
              >
                Remove
              </Button>
            )}
            {index === draft.rows.length - 1 ? (
              <Button type="button" size="sm" variant="outline" onClick={() => patch({ rows: [...draft.rows, ''] })}>
                Add argument
              </Button>
            ) : null}
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="mcp-cwd">Working directory</Label>
        <Input
          id="mcp-cwd"
          placeholder="/home/dev/workspace"
          className="font-mono"
          value={draft.cwd}
          onChange={(event) => patch({ cwd: event.target.value })}
        />
      </div>

      <div className="flex flex-col gap-1">
        <span className="font-medium">Variables</span>
        <span className="text-xs text-muted-foreground">
          Handed to the process literally. A value that is a secret belongs on an auth method, not here.
        </span>
        {draft.env.map((row, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input
              aria-label={`Variable ${index + 1} name`}
              placeholder="GITHUB_HOST"
              className="font-mono"
              value={row.name}
              onChange={(event) =>
                patch({
                  env: draft.env.map((entry, position) =>
                    position === index ? { ...entry, name: event.target.value } : entry,
                  ),
                })
              }
            />
            <Input
              aria-label={`Variable ${index + 1} value`}
              placeholder="github.example.com"
              className="font-mono"
              value={row.value}
              onChange={(event) =>
                patch({
                  env: draft.env.map((entry, position) =>
                    position === index ? { ...entry, value: event.target.value } : entry,
                  ),
                })
              }
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Remove variable ${index + 1}`}
              onClick={() => patch({ env: draft.env.filter((_, position) => position !== index) })}
            >
              Remove
            </Button>
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="w-fit"
          onClick={() => patch({ env: [...draft.env, { name: '', value: '' }] })}
        >
          Add variable
        </Button>
      </div>
    </>
  )
}

/**
 * The half of the editor that hangs off a saved server: its auth methods, and who uses it. Split from the server form
 * because both load on their own and a failed read of one must not empty the other.
 */
function ServerDetail({
  serverId,
  busy,
  run,
  onChanged,
}: {
  serverId: string
  busy: boolean
  run: (action: () => Promise<unknown>) => Promise<void>
  onChanged: () => void
}) {
  const [auths, setAuths] = useState<McpServerAuth[] | null>(null)
  const [usage, setUsage] = useState<McpServerUsage | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(() => {
    let cancelled = false
    void Promise.all([mcpAuthApi.list(serverId), mcpServerApi.usage(serverId)]).then(
      ([loadedAuths, loadedUsage]) => {
        if (cancelled) return
        setAuths(loadedAuths)
        setUsage(loadedUsage)
        setError(null)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the auth methods failed to load'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [serverId])

  useEffect(reload, [reload])

  if (error !== null) {
    return (
      <p role="alert" className="text-destructive">
        {error}
      </p>
    )
  }
  if (auths === null || usage === null) {
    return (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Spinner /> Loading auth methods…
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-4 border-t pt-3">
      <AuthList
        serverId={serverId}
        auths={auths}
        busy={busy}
        run={run}
        onChanged={() => {
          onChanged()
          reload()
        }}
      />

      <section aria-label="Used by" className="flex flex-col gap-2">
        <h3 className="font-medium">Used by</h3>
        <p className="text-xs text-muted-foreground">
          A project enables a server for its agents, on that project&rsquo;s page; the auth it names is what a run uses when
          the agent names none. This line only reports what is already enabled.
        </p>
        {usage.projects.length === 0 ? (
          <p className="text-muted-foreground">No project enables it yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {usage.projects.map((project) => (
              <li key={project.id} className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm">{project.name}</span>
                <span className="text-xs text-muted-foreground">
                  {auths.find((auth) => auth.id === project.authId)?.label ?? 'the server’s only auth, if it has one'}
                </span>
              </li>
            ))}
          </ul>
        )}
        {usage.agents.length === 0 ? null : (
          <p className="text-xs text-muted-foreground">
            Agents: {usage.agents
              .map((agent) => `${agent.name} (${auths.find((auth) => auth.id === agent.authId)?.label ?? 'the project’s choice'})`)
              .join(', ')}
          </p>
        )}
      </section>
    </div>
  )
}

/** One server's auth methods, each row editable on its own: the kind decides which two fields apply. */
function AuthList({
  serverId,
  auths,
  busy,
  run,
  onChanged,
}: {
  serverId: string
  auths: readonly McpServerAuth[]
  busy: boolean
  run: (action: () => Promise<unknown>) => Promise<void>
  onChanged: () => void
}) {
  const [adding, setAdding] = useState(false)
  const [label, setLabel] = useState('')
  const [kind, setKind] = useState<McpAuthKind>('bearer')
  const [headerName, setHeaderName] = useState('X-Api-Key')
  const [envName, setEnvName] = useState('MCP_CREDENTIAL')
  const [secret, setSecret] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')

  const add = (): void => {
    if (label.trim() === '') return
    void run(async () => {
      await mcpAuthApi.create(serverId, {
        label: label.trim(),
        kind,
        ...(kind === 'key' ? { headerName: headerName.trim() } : {}),
        ...(kind === 'env' ? { envName: envName.trim() } : {}),
        ...(kind === 'none' || kind === 'oauth' ? {} : { secret }),
        // A server without dynamic registration cannot be signed in to without a client the person registered by hand.
        ...(kind === 'oauth' && clientId.trim() !== '' ? { clientId: clientId.trim() } : {}),
        ...(kind === 'oauth' && clientSecret !== '' ? { clientSecret } : {}),
      })
      setAdding(false)
      setLabel('')
      setSecret('')
      setClientId('')
      setClientSecret('')
    }).then(onChanged)
  }

  return (
    <section aria-label="Auth methods" className="flex flex-col gap-2">
      <h3 className="font-medium">Auth methods</h3>
      {auths.length === 0 ? (
        <p className="text-muted-foreground">No auth method yet: a run reaches this server without one.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {auths.map((auth) => (
            <AuthRow
              key={auth.id}
              serverId={serverId}
              auth={auth}
              busy={busy}
              run={run}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}

      {adding ? (
        <div className="flex flex-col gap-2 rounded-md border border-dashed p-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="mcp-auth-label">Label</Label>
              <Input
                id="mcp-auth-label"
                placeholder="work PAT"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="mcp-auth-kind">Kind</Label>
              <select
                id="mcp-auth-kind"
                className="h-9 rounded-md border bg-transparent px-2 text-sm"
                value={kind}
                onChange={(event) => setKind(event.target.value as McpAuthKind)}
              >
                {AUTH_KINDS.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {AUTH_KIND_LABEL[candidate]}
                  </option>
                ))}
              </select>
            </div>
            {kind === 'key' ? (
              <div className="flex flex-col gap-1">
                <Label htmlFor="mcp-auth-header">Header</Label>
                <Input
                  id="mcp-auth-header"
                  className="font-mono"
                  value={headerName}
                  onChange={(event) => setHeaderName(event.target.value)}
                />
              </div>
            ) : null}
            {kind === 'env' ? (
              <div className="flex flex-col gap-1">
                <Label htmlFor="mcp-auth-env">Variable</Label>
                <Input
                  id="mcp-auth-env"
                  className="font-mono"
                  value={envName}
                  onChange={(event) => setEnvName(event.target.value)}
                />
              </div>
            ) : null}
            {kind === 'none' || kind === 'oauth' ? null : (
              <div className="flex flex-col gap-1">
                <Label htmlFor="mcp-auth-secret">Secret</Label>
                <Input
                  id="mcp-auth-secret"
                  type="password"
                  autoComplete="off"
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                />
              </div>
            )}
            {kind === 'oauth' ? (
              <>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="mcp-auth-client-id">Client ID</Label>
                  <Input
                    id="mcp-auth-client-id"
                    className="font-mono"
                    placeholder="only if the server does not register clients"
                    value={clientId}
                    onChange={(event) => setClientId(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="mcp-auth-client-secret">Client secret</Label>
                  <Input
                    id="mcp-auth-client-secret"
                    type="password"
                    autoComplete="off"
                    placeholder="optional"
                    value={clientSecret}
                    onChange={(event) => setClientSecret(event.target.value)}
                  />
                </div>
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" disabled={busy || label.trim() === ''} onClick={add}>
              Add auth method
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setAdding(true)}>
          Add auth method
        </Button>
      )}
    </section>
  )
}

function AuthRow({
  serverId,
  auth,
  busy,
  run,
  onChanged,
}: {
  serverId: string
  auth: McpServerAuth
  busy: boolean
  run: (action: () => Promise<unknown>) => Promise<void>
  onChanged: () => void
}) {
  const [connecting, setConnecting] = useState(false)
  const [flowId, setFlowId] = useState<string | null>(null)
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [editingClient, setEditingClient] = useState(false)
  const [clientId, setClientId] = useState(auth.oauth.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')

  const start = (): void => {
    setConnecting(true)
    setError(null)
    void mcpAuthApi.startOauth(serverId, auth.id).then(
      (started) => {
        setFlowId(started.flowId)
        setAuthorizationUrl(started.authorizationUrl)
        window.open(started.authorizationUrl, '_blank', 'noopener')
      },
      (failure: unknown) => {
        setConnecting(false)
        setError(messageOf(failure, 'the server’s sign-in could not be started'))
      },
    )
  }

  const finish = (): void => {
    if (flowId === null || code.trim() === '') return
    void run(async () => {
      await mcpAuthApi.finishOauth({ flowId, code: code.trim() })
      setConnecting(false)
      setFlowId(null)
      setCode('')
    }).then(onChanged)
  }

  const saveClient = (): void => {
    void run(async () => {
      await mcpAuthApi.update(serverId, auth.id, {
        clientId: clientId.trim() === '' ? null : clientId.trim(),
        // Left empty, the stored secret stays: it is write-only, so a blank field cannot mean “clear it”.
        ...(clientSecret === '' ? {} : { clientSecret }),
      })
      setClientSecret('')
      setEditingClient(false)
    }).then(onChanged)
  }

  const detail =
    auth.kind === 'key'
      ? `header ${auth.headerName ?? ''}`
      : auth.kind === 'env'
        ? `variable ${auth.envName ?? ''}`
        : auth.kind === 'oauth'
          ? auth.oauth.scopes.length === 0
            ? 'OAuth 2.1'
            : `OAuth 2.1 · ${auth.oauth.scopes.join(' ')}`
          : AUTH_KIND_LABEL[auth.kind]

  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{auth.label}</span>
        <Badge variant="secondary" className="text-[10px] font-normal">
          {AUTH_KIND_LABEL[auth.kind]}
        </Badge>
        <span className="text-xs text-muted-foreground">{detail}</span>
        <Badge
          variant={auth.status === 'ok' ? 'secondary' : 'destructive'}
          className="text-[10px] font-normal"
        >
          {auth.status === 'ok' ? (auth.hasSecret ? 'configured' : 'not signed in') : 'needs re-auth'}
        </Badge>
        <div className="ml-auto flex items-center gap-2">
          {auth.kind === 'oauth' ? (
            <>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditingClient(!editingClient)}>
                Client credentials
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busy || connecting} onClick={start}>
                {auth.status === 'ok' ? 'Sign in again' : 'Sign in'}
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-destructive"
            disabled={busy}
            onClick={() => void run(async () => await mcpAuthApi.remove(serverId, auth.id)).then(onChanged)}
          >
            Delete
          </Button>
        </div>
      </div>

      {auth.kind === 'oauth' && editingClient ? (
        <div className="flex flex-col gap-2 rounded-md border border-dashed p-3 text-xs">
          <p className="text-muted-foreground">
            The client this sign-in uses. A server that registers clients itself (dynamic registration) does not need one;
            one that does not publishes a client ID, and sometimes a secret, that you create with it.
          </p>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`mcp-auth-client-id-${auth.id}`}>Client ID</Label>
            <Input
              id={`mcp-auth-client-id-${auth.id}`}
              className="font-mono"
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`mcp-auth-client-secret-${auth.id}`}>Client secret</Label>
            <Input
              id={`mcp-auth-client-secret-${auth.id}`}
              type="password"
              autoComplete="off"
              placeholder={auth.oauth.hasClientSecret ? 'stored — leave empty to keep it' : 'optional'}
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
            />
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={saveClient}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditingClient(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {connecting && auth.kind === 'oauth' ? (
        <div className="flex flex-col gap-2 rounded-md border border-dashed p-3 text-xs">
          <p className="text-muted-foreground">
            The consent page opened in a new tab. It returns to <code className="font-mono">/settings/mcp</code> when the
            server allows it; otherwise it shows a code, which goes here.
          </p>
          {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}
          {authorizationUrl === null && error === null ? (
            <p>Discovering the server’s authorization endpoint…</p>
          ) : null}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor={`mcp-auth-code-${auth.id}`}>Code</Label>
              <Input
                id={`mcp-auth-code-${auth.id}`}
                className="font-mono"
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </div>
            <Button type="button" size="sm" disabled={busy || flowId === null || code.trim() === ''} onClick={finish}>
              Finish sign-in
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConnecting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  )
}
