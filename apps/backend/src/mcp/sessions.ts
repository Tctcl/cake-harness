import type { Extension, Registry } from '@earendil-works/pi-durable'
import type { Connection } from '@earendil-works/pi-env'

import type { AgentProfile } from '../agents/agent-repository.js'
import type { Logger } from '../logger.js'
import type { ProjectExclusions } from '../projects/overrides.js'
import type { McpAuthLaunch } from './auth-resolution.js'
import { authEnv, authHeaders } from './auth-resolution.js'
import type { McpCatalog } from './catalog.js'
import type { McpSession, McpToolInfo } from './client.js'
import { connectSession } from './client.js'
import { openDaemonStdio } from './daemon.js'
import { createHttpChannel } from './http-channel.js'
import { createMcpExtension } from './tools.js'

/** A server that just failed is not retried on every turn: the cached tools keep answering meanwhile. */
const RETRY_AFTER_MS = 30_000

/** What opening a transport needs of a server row, so this module does not depend on the repository's whole shape. */
interface LaunchableServer {
  readonly id: string
  readonly name: string
  readonly transport: 'stdio' | 'http'
  readonly command: string | null
  readonly args: readonly string[]
  readonly cwd: string | null
  readonly url: string | null
  readonly env: Readonly<Record<string, string>>
}

export interface McpSessionsOptions {
  readonly ownerId: string
  /** The catalog answers both questions a turn has: what this agent was granted, and which auth that grant uses. */
  readonly catalog: Pick<McpCatalog, 'agentServers' | 'resolve' | 'reauthorize'>
  /** What the thread's project took away from the shared catalogue, and which auth it chose for what it kept. */
  readonly overrides: {
    exclusions(projectId: string): Promise<ProjectExclusions>
    mcpAuths(projectId: string): Promise<ReadonlyMap<string, string>>
  }
  /** The process registry, because durable stores extension *names*: one that is not installed cannot be selected. */
  readonly registry: Pick<Registry, 'install'>
  /** The daemon behind a conversation's environment, when there is one. */
  readonly openConnection: (conversationId: number) => Promise<Connection | undefined>
  readonly log: Logger
  /** Injected so a test does not wait a real minute for a server that never answers. */
  readonly timeouts?: { readonly request: number; readonly call: number } | undefined
}

export interface McpTurnTarget {
  readonly profile: AgentProfile
  /** The project the thread is filed under; absent for a thread filed under none, which sees the shared catalogue. */
  readonly projectId?: string | undefined
  /** The conversation whose container a stdio server runs in; absent while a thread is still being created. */
  readonly conversationId?: number | undefined
}

interface ServerEntry {
  tools: readonly McpToolInfo[]
  session: McpSession | undefined
  /** Epoch ms before which a failed server is not dialled again. */
  retryAt: number
}

/**
 * The MCP servers behind one turn's grants, and the sessions they are reached through.
 *
 * A session lives in this process rather than the container: a remote server is an endpoint the backend calls, and a
 * stdio server's process outlives the tool calls that use it. When the container is recreated its process dies with it,
 * the session fails, and the next call opens a new one — which is why the session is a promise the tool asks for rather
 * than a client captured at turn time.
 */
export interface McpSessions {
  /** The extensions this agent's granted servers bring, installed in the registry and ready to be selected. */
  extensionsFor(target: McpTurnTarget): Promise<readonly Extension[]>
  close(): Promise<void>
}

export const createMcpSessions = (options: McpSessionsOptions): McpSessions => {
  const entries = new Map<string, ServerEntry>()
  const timeouts = options.timeouts ?? { request: 10_000, call: 60_000 }
  let closed = false

  const entryOf = (serverId: string): ServerEntry => {
    const existing = entries.get(serverId)
    if (existing !== undefined) return existing
    const created: ServerEntry = { tools: [], session: undefined, retryAt: 0 }
    entries.set(serverId, created)

    return created
  }

  /** Open the transport and do the handshake; the caller decides what a failure means. */
  const open = async (
    server: LaunchableServer,
    auth: McpAuthLaunch | null,
    conversationId: number | undefined,
  ): Promise<McpSession> => {
    if (server.transport === 'http') {
      if (server.url === null || server.url === '') throw new Error('its URL is empty')

      // A 401 means the grant was spent or revoked mid-session: the catalog refreshes it once and the channel retries with
      // what came back, so a rotated token does not cost the turn.
      const reauthorize =
        auth !== null && auth.kind === 'oauth'
          ? async (): Promise<Record<string, string> | null> => {
            const renewed = await options.catalog.reauthorize(server.id, auth.id)

            return renewed === null ? null : authHeaders(renewed)
          }
          : undefined

      return await connectSession(
        createHttpChannel({ url: server.url, headers: authHeaders(auth), reauthorize, timeoutMs: timeouts.request }),
        timeouts,
      )
    }

    if (server.command === null || server.command === '') throw new Error('its command is empty')
    if (conversationId === undefined) throw new Error('a stdio server needs a project container to run in')
    const connection = await options.openConnection(conversationId)
    if (connection === undefined) {
      throw new Error('this project has no container to run it in; a stdio server needs one')
    }
    const { channel } = await openDaemonStdio(connection, {
      argv: [server.command, ...server.args],
      cwd: server.cwd ?? undefined,
      env: authEnv(server.env, auth),
    })

    return await connectSession(channel, timeouts)
  }

  return {
    async extensionsFor(target) {
      if (closed) return []
      const grants = await options.catalog.agentServers(target.profile.id)
      if (grants.length === 0) return []

      const projectId = target.projectId
      // The project's own opinions, read once for the turn: what it excluded, and which auth it chose for each server it
      // kept. Read before the dials, because both halves of `resolve` need them.
      const [exclusions, projectAuths] = projectId === undefined
        ? [undefined, undefined]
        : await Promise.all([options.overrides.exclusions(projectId), options.overrides.mcpAuths(projectId)])
      const scope = projectId === undefined
        ? undefined
        : (serverId: string) => ({
          projectId,
          excluded: exclusions?.mcp.has(serverId) ?? false,
          mcpAuthId: projectAuths?.get(serverId) ?? null,
        })

      // Resolved together: one slow read must not delay the others, and a turn waits for all of them anyway.
      const resolved = await Promise.all(
        grants.map(async (grant) => {
          try {
            return await options.catalog.resolve(grant.serverId, grant.authId, scope?.(grant.serverId))
          } catch (error) {
            // A server whose auth is ambiguous or unusable is reported once here rather than failing the turn.
            options.log.warn(
              {
                serverId: grant.serverId,
                projectId,
                reason: error instanceof Error ? error.message : String(error),
              },
              'an MCP server could not be resolved',
            )

            return undefined
          }
        }),
      )

      const built = await Promise.all(
        resolved.map(async (found): Promise<Extension | undefined> => {
          if (found === undefined) return undefined
          const { server, auth } = found
          const entry = entryOf(server.id)
          if (entry.session === undefined && Date.now() >= entry.retryAt) {
            try {
              const session = await open(server, auth, target.conversationId)
              entry.tools = await session.listTools()
              entry.session = session
              entry.retryAt = 0
            } catch (error) {
              entry.retryAt = Date.now() + RETRY_AFTER_MS
              options.log.warn(
                {
                  server: server.name,
                  projectId,
                  reason: error instanceof Error ? error.message : String(error),
                },
                'an MCP server could not be reached',
              )
            }
          }
          // A server that has never been reachable has nothing to offer; the next turn tries it again.
          if (entry.tools.length === 0) return undefined

          const extension = createMcpExtension(server, entry.tools, {
            serverName: server.name,
            session: async () => {
              if (entry.session !== undefined) return entry.session
              if (closed) throw new Error('the MCP runtime is closed')
              const session = await open(server, auth, target.conversationId)
              entry.session = session

              return session
            },
          })
          options.registry.install(extension)

          return extension
        }),
      )

      return built.filter((extension): extension is Extension => extension !== undefined)
    },

    async close() {
      closed = true
      for (const entry of entries.values()) entry.session?.close()
      entries.clear()
    },
  }
}
