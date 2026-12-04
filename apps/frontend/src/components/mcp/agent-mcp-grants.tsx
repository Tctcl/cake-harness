import { useEffect, useState } from 'react'

import type { AgentMcpLink, McpServer, McpServerAuth } from '../../lib/mcp-api.ts'
import { mcpAuthApi, mcpServerApi, workspaceMcpApi } from '../../lib/mcp-api.ts'
import { Spinner } from '../ui/spinner.tsx'

/** One server this workspace enables, with the auth methods a run may use on it. */
interface Available {
  readonly server: McpServer
  readonly auths: readonly McpServerAuth[]
  readonly defaultAuthId: string | null
}

const messageOf = (failure: unknown, fallback: string): string => (failure instanceof Error ? failure.message : fallback)

/**
 * What of this workspace's enabled MCP servers one agent may use, and which auth method its runs spend on each. The
 * servers themselves are described in Settings → MCP; a workspace enables them there, and this is the agent's own
 * selection on top.
 */
export function AgentMcpGrants({
  workspaceId,
  links,
  onChange,
}: {
  workspaceId: string
  links: readonly AgentMcpLink[]
  onChange: (links: AgentMcpLink[]) => void
}) {
  const [available, setAvailable] = useState<readonly Available[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      workspaceMcpApi.list(workspaceId),
      mcpServerApi.list(false),
      mcpServerApi.list(true),
    ]).then(
      async ([enabled, live, gone]) => {
        const byId = new Map([...live, ...gone].map((server) => [server.id, server]))
        const resolved = await Promise.all(
          enabled.map(async (link): Promise<Available | undefined> => {
            const server = byId.get(link.serverId)
            if (server === undefined) return undefined

            return { server, auths: await mcpAuthApi.list(link.serverId), defaultAuthId: link.defaultAuthId }
          }),
        )

        return resolved.filter((entry): entry is Available => entry !== undefined)
      },
    ).then(
      (loaded) => {
        if (!cancelled) setAvailable(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the workspace’s MCP servers could not be read'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [workspaceId])

  if (error !== null) {
    return (
      <p role="alert" className="text-destructive">
        {error}
      </p>
    )
  }
  if (available === null) {
    return (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Spinner /> Loading MCP servers…
      </p>
    )
  }

  const chosen = new Map(links.map((link) => [link.serverId, link]))
  const toggle = (serverId: string, enabled: boolean): void =>
    onChange(
      enabled
        ? [...links, { serverId, authId: null }]
        : links.filter((link) => link.serverId !== serverId),
    )
  const setAuth = (serverId: string, authId: string): void =>
    onChange(
      links.map((link) =>
        link.serverId === serverId ? { ...link, authId: authId === '' ? null : authId } : link,
      ),
    )

  return (
    <section aria-label="MCP servers" className="flex flex-col gap-2">
      <div>
        <h3 className="font-medium">MCP servers</h3>
        <p className="text-xs text-muted-foreground">
          The servers this workspace enables. An auth method is what the run spends; left empty, the workspace&rsquo;s
          default is used.
        </p>
      </div>
      {available.length === 0 ? (
        <p className="text-muted-foreground">
          This workspace enables no MCP server yet. Servers are described and enabled in Settings → MCP.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {available.map(({ server, auths, defaultAuthId }) => {
            const link = chosen.get(server.id)
            return (
              <li key={server.id} className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-foreground"
                    checked={link !== undefined}
                    onChange={(event) => toggle(server.id, event.target.checked)}
                  />
                  <span className="truncate">
                    {server.icon === null ? '' : `${server.icon} `}
                    {server.name}
                  </span>
                </label>
                {link === undefined || auths.length === 0 ? null : (
                  <select
                    aria-label={`Auth method for ${server.name}`}
                    className="h-8 rounded-md border bg-transparent px-2 text-xs"
                    value={link.authId ?? ''}
                    onChange={(event) => setAuth(server.id, event.target.value)}
                  >
                    <option value="">
                      {defaultAuthId === null ? 'the server’s only auth, if it has one' : 'the workspace default'}
                    </option>
                    {auths.map((auth) => (
                      <option key={auth.id} value={auth.id}>
                        {auth.label}
                      </option>
                    ))}
                  </select>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
