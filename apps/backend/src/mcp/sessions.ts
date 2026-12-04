import type { Extension, Registry } from '@earendil-works/pi-durable'
import type { Connection } from '@earendil-works/pi-env'

import type { AgentProfile } from '../agents/agent-repository.js'
import type { CapabilityLinks } from '../capabilities/capability-links.js'
import type { WorkspaceMcpServer, WorkspaceMcpServerRepository } from '../capabilities/mcp-repository.js'
import type { CredentialRepository } from '../credentials/credential-repository.js'
import type { Logger } from '../logger.js'
import { openDaemonStdio } from './daemon.js'
import type { McpSession, McpToolInfo } from './client.js'
import { connectSession } from './client.js'
import { launchEnv, launchHeaders } from './credentials.js'
import { createHttpChannel } from './http-channel.js'
import { createMcpExtension } from './tools.js'

/** A server that just failed is not retried on every turn: the cached tools keep answering meanwhile. */
const RETRY_AFTER_MS = 30_000

export interface McpSessionsOptions {
  readonly ownerId: string
  readonly links: Pick<CapabilityLinks, 'readAgent'>
  readonly servers: Pick<WorkspaceMcpServerRepository, 'find'>
  readonly credentials: Pick<CredentialRepository, 'readValue'>
  /** The process registry, because durable stores extension *names*: one that is not installed cannot be selected. */
  readonly registry: Pick<Registry, 'install'>
  /** The converse of `connectionOf`: the daemon behind a conversation's workspace, when it has one. */
  readonly openConnection: (conversationId: number) => Promise<Connection | undefined>
  readonly log: Logger
  /** Injected so a test does not wait a real minute for a server that never answers. */
  readonly timeouts?: { readonly request: number; readonly call: number } | undefined
}

export interface McpTurnTarget {
  readonly profile: AgentProfile
  /** The conversation whose container a stdio server runs in; absent while a thread is still being created. */
  readonly conversationId?: number | undefined
}

interface ServerEntry {
  tools: readonly McpToolInfo[]
  session: McpSession | undefined
  /** Epoch ms before which a failed server is not dialled again. */
  retryAt: number
}

const visible = (server: WorkspaceMcpServer | undefined): server is WorkspaceMcpServer =>
  server !== undefined && server.archivedAt === null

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

  const credentialOf = async (server: WorkspaceMcpServer): Promise<string | undefined> => {
    if (server.credentialId === null) return undefined
    const value = await options.credentials.readValue(options.ownerId, server.credentialId)
    if (value === undefined) {
      throw new Error(`its credential (${server.credentialId}) no longer exists`)
    }

    return value
  }

  /** Open the transport and do the handshake; the caller decides what a failure means. */
  const connect = async (server: WorkspaceMcpServer, conversationId: number | undefined): Promise<McpSession> => {
    const credential = await credentialOf(server)
    if (server.transport === 'http') {
      if (server.url === null || server.url === '') throw new Error('its URL is empty')

      return await connectSession(
        createHttpChannel({
          url: server.url,
          headers: launchHeaders(credential),
          timeoutMs: timeouts.request,
        }),
        timeouts,
      )
    }

    if (server.command === null || server.command === '') throw new Error('its command is empty')
    if (conversationId === undefined) throw new Error('a stdio server needs a workspace container to run in')
    const connection = await options.openConnection(conversationId)
    if (connection === undefined) {
      throw new Error('this workspace has no container to run it in; a stdio server needs one')
    }
    const { channel } = await openDaemonStdio(connection, {
      argv: [server.command, ...server.args],
      cwd: server.cwd ?? undefined,
      env: launchEnv(server.env, credential),
    })

    return await connectSession(channel, timeouts)
  }

  const sessionFor = async (server: WorkspaceMcpServer, conversationId: number | undefined): Promise<McpSession> => {
    const entry = entryOf(server.id)
    if (entry.session !== undefined) return entry.session
    if (closed) throw new Error('the MCP runtime is closed')

    const session = await connect(server, conversationId)
    entry.session = session
    entry.retryAt = 0

    return session
  }

  /** Dial the server and refresh what it offers; a failure leaves the last known tools in place. */
  const ensure = async (server: WorkspaceMcpServer, conversationId: number | undefined): Promise<ServerEntry> => {
    const entry = entryOf(server.id)
    if (entry.session !== undefined) return entry
    if (Date.now() < entry.retryAt) return entry
    if (closed) return entry

    try {
      const session = await connect(server, conversationId)
      const tools = await session.listTools()
      entry.session = session
      entry.tools = tools
      entry.retryAt = 0

      return entry
    } catch (error) {
      entry.retryAt = Date.now() + RETRY_AFTER_MS
      options.log.warn(
        { server: server.name, workspaceId: server.workspaceId, reason: error instanceof Error ? error.message : String(error) },
        'an MCP server could not be reached',
      )
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /** One server's extension, or `undefined` when it has never been reachable and so has nothing to offer. */
  const extensionFor = async (
    server: WorkspaceMcpServer,
    conversationId: number | undefined,
  ): Promise<Extension | undefined> => {
    let entry: ServerEntry
    try {
      entry = await ensure(server, conversationId)
    } catch {
      // Already logged; a server that is down keeps the tools it last advertised, so every call still answers.
      entry = entryOf(server.id)
    }
    if (entry.tools.length === 0) return undefined

    const extension = createMcpExtension(server, entry.tools, {
      serverName: server.name,
      session: () => sessionFor(server, conversationId),
    })
    options.registry.install(extension)

    return extension
  }

  return {
    async extensionsFor(target) {
      if (closed) return []
      const grants = await options.links.readAgent(target.profile.id)
      if (grants.mcpServers.length === 0) return []

      const found = await Promise.all(
        grants.mcpServers.map((id) => options.servers.find(target.profile.workspaceId, id)),
      )
      // Dialled together: one slow endpoint must not delay the others, and a turn waits for all of them anyway.
      const built = await Promise.all(
        found.filter(visible).map((server) => extensionFor(server, target.conversationId)),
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
