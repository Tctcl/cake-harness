import { useEffect, useState } from 'react'

import type { AgentMcpLink, McpServer, McpServerAuth } from '../../lib/mcp-api.ts'
import { mcpAuthApi, mcpServerApi } from '../../lib/mcp-api.ts'
import { MCP_GRANT_PROBLEM_TEXT, mcpGrantProblem } from '../../lib/mcp-grant.ts'
import { Badge } from '../ui/badge.tsx'
import { Spinner } from '../ui/spinner.tsx'

/** One server the install catalogs, with the auth methods a run may use on it. */
interface Available {
  readonly server: McpServer
  readonly auths: readonly McpServerAuth[]
}

const messageOf = (failure: unknown, fallback: string): string => (failure instanceof Error ? failure.message : fallback)

/**
 * What of the install's MCP servers one agent may use, and which auth method its runs spend on each. The servers
 * themselves are described in Settings → MCP, and a project may hide one from its agents; this is the agent's own
 * selection on top of that.
 *
 * A grant outlives what makes it unreachable: archiving the server, or the project hiding it, leaves the row in place and
 * the run simply gets nothing from it. Such a row is marked unavailable, with the reason in its tooltip (#151).
 */
export function AgentMcpGrants({
  links,
  excludedServerIds,
  onChange,
}: {
  links: readonly AgentMcpLink[]
  /** The servers the agent's project hid; empty for an agent filed under no project, which no exclusion reaches. */
  excludedServerIds: ReadonlySet<string>
  onChange: (links: AgentMcpLink[]) => void
}) {
  const [available, setAvailable] = useState<readonly Available[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([mcpServerApi.list(false), mcpServerApi.list(true)]).then(
      async ([live, gone]) => {
        const servers = [...live, ...gone]
        const resolved = await Promise.all(
          servers.map(async (server): Promise<Available> => {
            const auths = await mcpAuthApi.list(server.id)

            return { server, auths }
          }),
        )

        return resolved
      },
    ).then(
      (loaded) => {
        if (!cancelled) setAvailable(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the MCP servers could not be read'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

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
          The servers this agent may use. An auth method is what the run spends; left empty, the project&rsquo;s choice
          decides, and then the server&rsquo;s own.
        </p>
      </div>
      {available.length === 0 ? (
        <p className="text-muted-foreground">
          No MCP server is catalogued yet. Servers are described in Settings → MCP.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {available.map(({ server, auths }) => {
            const link = chosen.get(server.id)
            const problem = link === undefined ? null : mcpGrantProblem(server, excludedServerIds)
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
                {problem === null ? null : (
                  <Badge variant="outline" className="shrink-0 text-[10px]" title={MCP_GRANT_PROBLEM_TEXT[problem]}>
                    unavailable
                  </Badge>
                )}
                {link === undefined || auths.length === 0 ? null : (
                  <select
                    aria-label={`Auth method for ${server.name}`}
                    className="h-8 rounded-md border bg-transparent px-2 text-xs"
                    value={link.authId ?? ''}
                    onChange={(event) => setAuth(server.id, event.target.value)}
                  >
                    <option value="">the project&rsquo;s choice, else the server&rsquo;s own</option>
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
