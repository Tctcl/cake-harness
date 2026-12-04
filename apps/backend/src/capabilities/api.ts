import { AppError } from '../errors.js'
import { assertWithinCeiling } from '../agents/capabilities.js'
import type { AgentGrants, CapabilityLinks, WorkspaceGrants } from './capability-links.js'
import type { SkillRepository, TextEntry, TextInput, TextPatch } from './text-repository.js'
import type { Tool, ToolRepository } from './tool-repository.js'

/** A workspace's ceiling as the API reports it: the grants plus the flag that makes the grants moot. */
export interface WorkspaceGrantSet {
  readonly allowAll: boolean
  readonly grants: WorkspaceGrants
}

/** The skill catalog behind its routes. */
export interface TextCatalog {
  list(query?: { archived?: boolean | undefined }): Promise<TextEntry[]>
  find(id: string): Promise<TextEntry | undefined>
  create(input: TextInput): Promise<TextEntry>
  update(id: string, patch: TextPatch): Promise<TextEntry>
  archive(id: string): Promise<TextEntry>
  restore(id: string): Promise<TextEntry>
  remove(id: string): Promise<void>
}

/**
 * Everything the capability surface needs, in one object the routes can reach through the agent.
 *
 * The catalogs are workspace-independent: a tool, skill or credential exists once per owner, and a workspace only
 * decides which of them are reachable. That is why the links live here rather than on the catalog rows. MCP servers have
 * their own catalog (`mcp/catalog.ts`), because a grant there names an auth method as well as a server.
 */
export interface CapabilityApi {
  readonly tools: {
    list(query?: { archived?: boolean | undefined }): Promise<Tool[]>
  }
  readonly skills: TextCatalog
  workspaceGrants(workspaceId: string): Promise<WorkspaceGrantSet>
  setWorkspaceGrants(workspaceId: string, grants: WorkspaceGrants): Promise<WorkspaceGrantSet>
  agentGrants(agentId: string): Promise<AgentGrants>
  setAgentGrants(agentId: string, grants: AgentGrants): Promise<AgentGrants>
}

export interface CapabilityApiOptions {
  readonly ownerId: string
  readonly tools: ToolRepository
  readonly skills: SkillRepository
  readonly links: CapabilityLinks
  readonly readWorkspace: (id: string) => Promise<{ readonly allowAll: boolean; readonly archivedAt: Date | null } | undefined>
  readonly readAgent: (
    id: string,
  ) => Promise<{ readonly workspaceId: string | null; readonly archivedAt: Date | null } | undefined>
}

const unknown = (what: string): AppError =>
  new AppError(`the ${what} does not exist`, { statusCode: 404, code: `${what.toUpperCase()}_NOT_FOUND` })

const archivedScope = (query: { archived?: boolean | undefined } | undefined) => ({
  archived: query?.archived,
})

const textCatalog = (
  repository: SkillRepository,
  ownerId: string,
): TextCatalog => ({
  list: (query) => repository.list(ownerId, archivedScope(query)),
  find: (id) => repository.find(id),
  create: (input) => repository.create(ownerId, input),
  update: (id, patch) => repository.update(id, patch),
  archive: (id) => repository.archive(id),
  restore: (id) => repository.restore(id),
  remove: (id) => repository.delete(id),
})

/**
 * Binds the repositories to one owner and one harness registry. Every method here answers a route: nothing caches, so a
 * catalog edit is visible to the next request rather than to the next restart.
 */
export const createCapabilityApi = (options: CapabilityApiOptions): CapabilityApi => {
  const { ownerId, links } = options

  const workspaceGrants = async (workspaceId: string): Promise<WorkspaceGrantSet> => {
    const workspace = await options.readWorkspace(workspaceId)
    if (workspace === undefined) throw unknown('workspace')

    return { allowAll: workspace.allowAll, grants: await links.readWorkspace(workspaceId) }
  }

  const agentGrants = async (agentId: string): Promise<AgentGrants> => {
    if ((await options.readAgent(agentId)) === undefined) throw unknown('agent')

    return links.readAgent(agentId)
  }

  return {
    tools: {
      list: (query) => options.tools.list(ownerId, archivedScope(query)),
    },
    skills: textCatalog(options.skills, ownerId),
    workspaceGrants,

    async setWorkspaceGrants(workspaceId, grants) {
      const workspace = await options.readWorkspace(workspaceId)
      if (workspace === undefined) throw unknown('workspace')

      await links.replaceWorkspace(workspaceId, grants)

      return workspaceGrants(workspaceId)
    },

    agentGrants,

    async setAgentGrants(agentId, grants) {
      const agent = await options.readAgent(agentId)
      if (agent === undefined) throw unknown('agent')

      // A global profile has no workspace to check against, and a workspace may link something another does not: its
      // effective grant is decided per workspace at run time instead. Skills stay in the editor to be granted anyway.
      if (agent.workspaceId !== null) {
        const workspace = await options.readWorkspace(agent.workspaceId)
        if (workspace === undefined) throw unknown('workspace')

        // Skills retain their workspace ceiling. Tools are agent grants and need no workspace intersection.
        assertWithinCeiling({ allowAll: workspace.allowAll, ...(await links.readWorkspace(agent.workspaceId)) }, grants)
      }

      await links.replaceAgent(agentId, grants)

      return agentGrants(agentId)
    },
  }
}
