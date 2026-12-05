import { AppError } from '../errors.js'
import type { AgentGrants, CapabilityLinks } from './capability-links.js'
import type { SkillRepository, TextEntry, TextInput, TextPatch } from './text-repository.js'
import type { Tool, ToolRepository } from './tool-repository.js'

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
 * The catalogs are owner-wide: a tool, skill or credential exists once per owner, and a grant is what makes one
 * reachable from a profile. That is why the links live here rather than on the catalog rows. MCP servers have their own
 * catalog (`mcp/catalog.ts`), because a grant there names an auth method as well as a server.
 */
export interface CapabilityApi {
  readonly tools: {
    list(query?: { archived?: boolean | undefined }): Promise<Tool[]>
  }
  readonly skills: TextCatalog
  agentGrants(agentId: string): Promise<AgentGrants>
  setAgentGrants(agentId: string, grants: AgentGrants): Promise<AgentGrants>
}

export interface CapabilityApiOptions {
  readonly ownerId: string
  readonly tools: ToolRepository
  readonly skills: SkillRepository
  readonly links: CapabilityLinks
  readonly readAgent: (id: string) => Promise<{ readonly archivedAt: Date | null } | undefined>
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

  const agentGrants = async (agentId: string): Promise<AgentGrants> => {
    if ((await options.readAgent(agentId)) === undefined) throw unknown('agent')

    return links.readAgent(agentId)
  }

  return {
    tools: {
      list: (query) => options.tools.list(ownerId, archivedScope(query)),
    },
    skills: textCatalog(options.skills, ownerId),
    agentGrants,

    async setAgentGrants(agentId, grants) {
      if ((await options.readAgent(agentId)) === undefined) throw unknown('agent')

      await links.replaceAgent(agentId, grants)

      return agentGrants(agentId)
    },
  }
}
