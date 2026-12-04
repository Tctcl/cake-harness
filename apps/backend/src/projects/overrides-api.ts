import type { AgentInput, AgentProfile } from '../agents/agent-repository.js'
import { AppError } from '../errors.js'
import type { TextEntry, TextInput } from '../capabilities/text-repository.js'
import type { McpServer, McpServerInput } from '../mcp/server-repository.js'
import { isProjectOwned } from './overrides.js'
import type { ExclusionKind, ProjectExclusions } from './overrides.js'

/** A skill a project page lists or creates is the same row the owner's catalog holds, filed under the project. */
export type ProjectSkill = TextEntry

export type ProjectSkillInput = TextInput

/** A server a project page lists or creates is the same row Settings → MCP holds, filed under the project. */
export type ProjectServer = McpServer

/** Creating a server from a project page is the same write as from Settings → MCP, filed under the project. */
export type ProjectServerInput = McpServerInput

/** One row of a project tab: the catalog row, whether this project excluded it, and whether the project owns it. */
export interface ProjectRow<T> {
  readonly item: T
  readonly excluded: boolean
  readonly owned: boolean
}

export interface ProjectOverridesApi {
  exclusions(projectId: string): Promise<ProjectExclusions>
  /** Exclude or include one shared row for this project; a project-owned row cannot be excluded. */
  setExcluded(kind: ExclusionKind, projectId: string, itemId: string, excluded: boolean): Promise<void>
  /** The agents a thread in this project may pick: the workspace's and the owner's, plus the project's own. */
  agents(projectId: string, workspaceId: string, excluded: ReadonlySet<string>): Promise<ProjectRow<AgentProfile>[]>
  createAgent(projectId: string, input: AgentInput): Promise<AgentProfile>
  /** One agent, when it is filed in this project: what makes a project page's edit and archive its own to make. */
  agent(projectId: string, agentId: string): Promise<AgentProfile | undefined>
  /** The skills this project offers: the owner's shared ones minus its exclusions, plus its own. */
  skills(projectId: string, excluded: ReadonlySet<string>): Promise<ProjectRow<ProjectSkill>[]>
  createSkill(projectId: string, input: ProjectSkillInput): Promise<ProjectSkill>
  /** The servers this project's runs could reach: what its workspace enables, plus the project's own. */
  mcp(projectId: string, workspaceId: string, excluded: ReadonlySet<string>): Promise<ProjectRow<ProjectServer>[]>
  createServer(projectId: string, input: ProjectServerInput): Promise<ProjectServer>
  /** The auth each shared server runs with here; a server with no entry falls back to the workspace's default. */
  mcpAuths(projectId: string): Promise<ReadonlyMap<string, string>>
  setMcpAuth(projectId: string, serverId: string, authId: string | null): Promise<void>
}

/**
 * One project's view of the shared catalogue (K-design §2, §3.2): what it excluded, what it owns, and the writes a
 * project page performs. Everything here is exclusion-only — a project adds rows of its own or hides shared ones, and
 * nothing it does takes a grant away from an agent: the grant stays, the place it runs in stops offering it (#151).
 */
export const createProjectOverridesApi = (options: {
  readonly ownerId: string
  readonly readProject: (id: string) => Promise<{ readonly workspaceId: string } | undefined>
  readonly overrides: {
    exclusions(projectId: string): Promise<ProjectExclusions>
    setExcluded(kind: ExclusionKind, projectId: string, itemId: string, excluded: boolean): Promise<void>
    mcpAuths(projectId: string): Promise<ReadonlyMap<string, string>>
    setMcpAuth(projectId: string, serverId: string, authId: string | null): Promise<void>
  }
  /** The workspace's own agents, which is the superset every project narrows. */
  readonly listAgents: (workspaceId: string) => Promise<AgentProfile[]>
  readonly createAgentInProject: (projectId: string, input: AgentInput) => Promise<AgentProfile>
  readonly readAgent: (id: string) => Promise<AgentProfile | undefined>
  readonly listSkills: (options: { readonly projectId: string }) => Promise<ProjectSkill[]>
  readonly createSkill: (input: ProjectSkillInput, projectId: string) => Promise<ProjectSkill>
  readonly listServers: (options: { readonly projectId: string }) => Promise<ProjectServer[]>
  readonly createServer: (input: ProjectServerInput, projectId: string) => Promise<ProjectServer>
  readonly enabledServers: (workspaceId: string) => Promise<readonly string[]>
}): ProjectOverridesApi => {
  const row = <T extends { readonly id: string; readonly projectId: string | null }>(
    item: T,
    excluded: ReadonlySet<string>,
  ): ProjectRow<T> => ({
    item,
    // `owned` and `excluded` never both hold: an exclusion names a shared row, and the repository refuses the other case.
    excluded: item.projectId === null && excluded.has(item.id),
    owned: isProjectOwned(item),
  })

  const workspaceOf = async (projectId: string): Promise<string> => {
    const project = await options.readProject(projectId)
    if (project === undefined) {
      throw new AppError('the project does not exist', { statusCode: 404, code: 'PROJECT_NOT_FOUND' })
    }

    return project.workspaceId
  }

  return {
    exclusions: (projectId) => options.overrides.exclusions(projectId),

    async setExcluded(kind, projectId, itemId, excluded) {
      await workspaceOf(projectId)
      await options.overrides.setExcluded(kind, projectId, itemId, excluded)
    },

    async agents(projectId, workspaceId, excluded) {
      const visible = await options.listAgents(workspaceId)

      return visible
        .filter((agent) => agent.projectId === null || agent.projectId === projectId)
        .map((agent) => row(agent, excluded))
    },

    async createAgent(projectId, input) {
      await workspaceOf(projectId)

      return await options.createAgentInProject(projectId, input)
    },

    async agent(projectId, agentId) {
      const found = await options.readAgent(agentId)

      return found?.projectId === projectId ? found : undefined
    },

    async skills(projectId, excluded) {
      const visible = await options.listSkills({ projectId })

      return visible.map((skill) => row(skill, excluded))
    },

    async createSkill(projectId, input) {
      await workspaceOf(projectId)

      return await options.createSkill(input, projectId)
    },

    async mcp(projectId, workspaceId, excluded) {
      const [enabled, visible] = await Promise.all([
        options.enabledServers(workspaceId),
        options.listServers({ projectId }),
      ])
      const on = new Set(enabled)

      // A shared server the workspace does not enable is not the project's to switch on: the workspace's enable list
      // answers that, and a project never widens what its workspace allowed.
      return visible
        .filter((server) => server.projectId !== null || on.has(server.id))
        .map((server) => row(server, excluded))
    },

    async createServer(projectId, input) {
      await workspaceOf(projectId)

      return await options.createServer(input, projectId)
    },

    mcpAuths: (projectId) => options.overrides.mcpAuths(projectId),

    async setMcpAuth(projectId, serverId, authId) {
      await workspaceOf(projectId)
      await options.overrides.setMcpAuth(projectId, serverId, authId)
    },
  }
}
