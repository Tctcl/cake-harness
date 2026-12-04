import { AppError } from '../errors.js'
import type { McpServerAuth, McpServerAuthInput, McpServerAuthPatch } from './auth-repository.js'
import type { McpServerAuthRepository } from './auth-repository.js'
import type { AuthCandidate, McpAuthKind, McpAuthLaunch, McpTransport } from './auth-resolution.js'
import { authProblem, chooseAuth } from './auth-resolution.js'
import type {
  AgentMcpLink,
  McpServer,
  McpServerInput,
  McpServerPatch,
  McpServerUsage,
  WorkspaceMcpLink,
} from './server-repository.js'
import type { McpServerRepository } from './server-repository.js'

/** A server paired with the auth a launch will use, its secret already open. */
export interface ResolvedMcpServer {
  readonly server: McpServer
  readonly auth: McpAuthLaunch | null
}

/** Where a run happens, for the two questions a project answers: which servers it may reach, and which auth it picks. */
export interface McpResolveScope {
  /** The project the thread is filed under; a thread filed under none passes nothing and sees the owner-wide catalogue. */
  readonly projectId: string
  /** Whether that project excluded this server. An excluded server is not reachable, whatever the agent was granted. */
  readonly excluded?: boolean | undefined
  /** The auth the project chose for this server, when the agent did not name one. */
  readonly mcpAuthId?: string | null | undefined
}

export interface McpCatalogOptions {
  readonly ownerId: string
  readonly servers: McpServerRepository
  readonly auths: McpServerAuthRepository
  readonly readWorkspace: (
    id: string,
  ) => Promise<{ readonly name: string; readonly archivedAt: Date | null } | undefined>
  readonly readAgent: (
    id: string,
  ) => Promise<{ readonly name: string; readonly workspaceId: string | null; readonly archivedAt: Date | null } | undefined>
}

/** The fields a kind owns; anything a kind does not own is written as `null`, so switching kind cannot leave a stale one. */
const fieldsFor = (
  kind: McpAuthKind,
  input: { readonly headerName?: string | null | undefined; readonly envName?: string | null | undefined },
): { readonly headerName: string | null; readonly envName: string | null } => {
  switch (kind) {
    case 'none':
    case 'bearer':
    case 'oauth':
      return { headerName: null, envName: null }
    case 'key':
      return { headerName: input.headerName ?? null, envName: null }
    case 'env':
      return { headerName: null, envName: input.envName ?? null }
  }
}

/** What a row must say to be usable at all, refused before the database's own check has to explain it. */
const assertComplete = (
  kind: McpAuthKind,
  fields: { readonly headerName: string | null; readonly envName: string | null },
  hasSecret: boolean,
): void => {
  const problem =
    kind === 'key' && fields.headerName === null
      ? 'a header name is required'
      : kind === 'env' && fields.envName === null
        ? 'a variable name is required'
        : (kind === 'key' || kind === 'bearer' || kind === 'env') && !hasSecret
          ? 'a secret is required'
          : null
  if (problem === null) return

  throw new AppError(`that auth method cannot be saved: ${problem}`, {
    statusCode: 400,
    code: 'MCP_AUTH_INVALID',
  })
}

/** A kind only means something on one transport; saying so on write beats a run failing later. */
const assertFits = (transport: McpTransport, kind: McpAuthKind): void => {
  const problem =
    transport === 'stdio' && kind === 'key'
      ? 'a header cannot be set on a stdio server'
      : transport === 'stdio' && kind === 'oauth'
        ? 'a sign-in only applies to an http server'
        : transport === 'http' && kind === 'env'
          ? 'a variable only applies to a stdio server'
          : null
  if (problem === null) return

  throw new AppError(`that auth method cannot be saved: ${problem}`, {
    statusCode: 400,
    code: 'MCP_AUTH_INVALID',
  })
}

/**
 * The MCP catalog: servers, their auth methods, and the two link tables that say who may reach which. Every route and the
 * MCP runtime read through here rather than through the repositories, so "which auth does this run use" has one answer.
 */
export type { AgentMcpLink, McpServerUsage, WorkspaceMcpLink }

export interface McpCatalog {
  readonly servers: {
    /**
     * The owner-wide servers by default; with a `projectId`, everything that project may reach — its own rows and the
     * shared ones it did not exclude. `excluded` is the project's own set, read by the caller that already has it.
     */
    list(query?: {
      archived?: boolean | undefined
      projectId?: string | undefined
      excluded?: ReadonlySet<string> | undefined
    }): Promise<McpServer[]>
    find(id: string): Promise<McpServer | undefined>
    /** `projectId` files the server under one project; `null` is the owner-wide catalogue. */
    create(input: McpServerInput, projectId?: string | null): Promise<McpServer>
    update(id: string, patch: McpServerPatch): Promise<McpServer>
    archive(id: string): Promise<McpServer>
    restore(id: string): Promise<McpServer>
    remove(id: string): Promise<void>
  }
  readonly auths: {
    list(serverId: string): Promise<McpServerAuth[]>
    create(serverId: string, input: McpServerAuthInput): Promise<McpServerAuth>
    update(serverId: string, id: string, patch: McpServerAuthPatch): Promise<McpServerAuth>
    remove(serverId: string, id: string): Promise<void>
  }
  usage(serverId: string): Promise<McpServerUsage>
  workspaceServers(workspaceId: string): Promise<WorkspaceMcpLink[]>
  setWorkspaceServers(workspaceId: string, links: readonly { serverId: string; defaultAuthId?: string | null }[]): Promise<WorkspaceMcpLink[]>
  agentServers(agentId: string): Promise<AgentMcpLink[]>
  setAgentServers(agentId: string, links: readonly { serverId: string; authId?: string | null }[]): Promise<AgentMcpLink[]>
  /**
   * The server and the auth a run uses, resolved the one documented way. A workspace-wide server must be enabled for the
   * workspace and not excluded by the thread's project; a project-owned one needs no workspace link, because the project
   * that owns it is the whole of its reach. An archived server is `undefined`, which is what a turn treats as gone.
   */
  resolve(
    workspaceId: string,
    serverId: string,
    agentAuthId?: string | null,
    scope?: McpResolveScope,
  ): Promise<ResolvedMcpServer | undefined>
}

const notFound = (what: string): AppError =>
  new AppError(`the ${what} does not exist`, { statusCode: 404, code: `${what.toUpperCase()}_NOT_FOUND` })

const serverNotFound = (): AppError =>
  new AppError('the MCP server does not exist', { statusCode: 404, code: 'MCP_NOT_FOUND' })

export const createMcpCatalog = (options: McpCatalogOptions): McpCatalog => {
  const { ownerId } = options

  const serverOr404 = async (id: string): Promise<McpServer> => {
    const server = await options.servers.find(ownerId, id)
    if (server === undefined) throw serverNotFound()

    return server
  }

  const setWorkspaceServers: McpCatalog['setWorkspaceServers'] = async (workspaceId, links) => {
    if ((await options.readWorkspace(workspaceId)) === undefined) throw notFound('workspace')
    // Every server must belong to this owner, and every default must be one of that server's own auths.
    for (const link of links) {
      const server = await serverOr404(link.serverId)
      if (link.defaultAuthId === undefined || link.defaultAuthId === null) continue
      if ((await options.auths.find(ownerId, server.id, link.defaultAuthId)) === undefined) {
        throw new AppError('that default auth does not belong to this server', {
          statusCode: 400,
          code: 'MCP_AUTH_MISMATCH',
        })
      }
    }

    await options.servers.setWorkspaceLinks(workspaceId, links)
    return await workspaceServers(workspaceId)
  }

  const workspaceServers: McpCatalog['workspaceServers'] = async (workspaceId) =>
    await options.servers.workspaceLinks(workspaceId)

  const agentServers: McpCatalog['agentServers'] = async (agentId) => await options.servers.agentLinks(agentId)

  const setAgentServers: McpCatalog['setAgentServers'] = async (agentId, links) => {
    const agent = await options.readAgent(agentId)
    if (agent === undefined) throw notFound('agent')
    // A global profile has no workspace of its own: what it may use is resolved against whichever workspace the run is
    // in, and a server that workspace does not enable is simply not offered to that turn.
    const enabled = agent.workspaceId === null
      ? undefined
      : new Set((await workspaceServers(agent.workspaceId)).map((link) => link.serverId))
    for (const link of links) {
      const server = await serverOr404(link.serverId)
      if (enabled !== undefined && !enabled.has(server.id)) {
        throw new AppError(`the workspace does not enable: ${server.name}`, {
          statusCode: 400,
          code: 'CAPABILITY_NOT_ALLOWED',
        })
      }
      if (link.authId === undefined || link.authId === null) continue
      if ((await options.auths.find(ownerId, server.id, link.authId)) === undefined) {
        throw new AppError('that auth does not belong to this server', {
          statusCode: 400,
          code: 'MCP_AUTH_MISMATCH',
        })
      }
    }

    await options.servers.setAgentLinks(agentId, links)
    return await agentServers(agentId)
  }

  const resolve: McpCatalog['resolve'] = async (workspaceId, serverId, agentAuthId, scope) => {
    const server = await options.servers.find(ownerId, serverId)
    if (server === undefined || server.archivedAt !== null) return undefined
    const enabled = (await workspaceServers(workspaceId)).find((link) => link.serverId === serverId)
    if (server.projectId === null) {
      // The shared catalogue: the workspace decides whether it is on at all, the project whether this thread may use it.
      if (enabled === undefined || scope?.excluded === true) return undefined
    } else if (scope?.projectId !== server.projectId) {
      // A project-owned server is reachable only from its own project; no workspace link is asked for.
      return undefined
    }

    const rows = await options.auths.list(ownerId, serverId)
    const auths: AuthCandidate[] = rows.map((auth) => ({ id: auth.id, label: auth.label }))
    const chosen = chooseAuth(server.name, auths, {
      agentAuthId: agentAuthId ?? undefined,
      projectAuthId: scope?.mcpAuthId ?? undefined,
      workspaceDefaultAuthId: enabled?.defaultAuthId ?? undefined,
    })
    if (chosen === null) return { server, auth: null }

    const launch = await options.auths.launch(ownerId, serverId, chosen.id)
    if (launch === undefined) throw new AppError('its auth method no longer exists', { statusCode: 409, code: 'MCP_AUTH_MISSING' })
    const problem = authProblem(launch, server.transport)
    if (problem !== null) {
      throw new AppError(`the MCP server "${server.name}" cannot be used: ${problem}`, {
        statusCode: 409,
        code: 'MCP_AUTH_UNUSABLE',
      })
    }

    return { server, auth: launch }
  }

  return {
    servers: {
      list: (query) => options.servers.list(ownerId, query ?? {}),
      find: (id) => options.servers.find(ownerId, id),
      create: (input, projectId) => options.servers.create(ownerId, input, projectId ?? null),
      update: (id, patch) => options.servers.update(ownerId, id, patch),
      archive: (id) => options.servers.archive(ownerId, id),
      restore: (id) => options.servers.restore(ownerId, id),
      remove: (id) => options.servers.delete(ownerId, id),
    },

    auths: {
      list: async (serverId) => {
        await serverOr404(serverId)

        return await options.auths.list(ownerId, serverId)
      },
      create: async (serverId, input) => {
        const server = await serverOr404(serverId)
        assertFits(server.transport, input.kind)
        const fields = fieldsFor(input.kind, input)
        assertComplete(input.kind, fields, typeof input.secret === 'string' && input.secret !== '')

        return await options.auths.create(ownerId, serverId, { ...input, ...fields })
      },
      update: async (serverId, id, patch) => {
        const server = await serverOr404(serverId)
        const current = await options.auths.find(ownerId, serverId, id)
        if (current === undefined) throw notFound('mcp_auth')
        const kind = patch.kind ?? current.kind
        if (patch.kind !== undefined) assertFits(server.transport, kind)
        // A kind owns three columns, so a patch carries all three: a changed kind cannot keep the old kind's field.
        // `??` would turn an explicit `null` into "keep the old one", so the patch is asked whether it said anything at
        // all: clearing a field has to be expressible.
        const fields = fieldsFor(kind, {
          headerName: patch.headerName === undefined ? current.headerName : patch.headerName,
          envName: patch.envName === undefined ? current.envName : patch.envName,
        })
        const hasSecret = patch.secret !== undefined ? patch.secret !== null && patch.secret !== '' : current.hasSecret
        assertComplete(kind, fields, hasSecret)
        // `none` and `oauth` carry no secret at all, so switching to either drops the one the old kind stored; switching
        // between the kinds that do carry one keeps it, which is what makes "change the header name" one edit.
        const clearsSecret = patch.kind !== undefined && (kind === 'none' || kind === 'oauth')

        return await options.auths.update(ownerId, serverId, id, {
          ...patch,
          kind,
          ...fields,
          ...(clearsSecret ? { secret: null } : {}),
        })
      },
      remove: async (serverId, id) => {
        await serverOr404(serverId)
        await options.auths.remove(ownerId, serverId, id)
      },
    },

    usage: async (serverId) => {
      await serverOr404(serverId)

      return await options.servers.usage(serverId)
    },

    workspaceServers,
    setWorkspaceServers,
    agentServers,
    setAgentServers,
    resolve,
  }
}
