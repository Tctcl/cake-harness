import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import type { AgentInput, AgentPatch, AgentProfile } from '../agents/agent-repository.js'
import type { TextEntry } from '../capabilities/text-repository.js'
import { AppError } from '../errors.js'
import { EXCLUSION_KINDS } from '../projects/overrides.js'
import type { ExclusionKind } from '../projects/overrides.js'
import type { ProjectRow, ProjectServer } from '../projects/overrides-api.js'
import { agentListSchema, agentSchema, createAgentBody, toAgent, updateAgentBody, withPolicy } from './agent-schemas.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const projectParams = {
  type: 'object',
  properties: { projectId: { type: 'string', pattern: uuid } },
  required: ['projectId'],
  additionalProperties: false,
} as const

const exclusionParams = {
  type: 'object',
  properties: {
    projectId: { type: 'string', pattern: uuid },
    kind: { type: 'string', enum: [...EXCLUSION_KINDS] },
    itemId: { type: 'string', pattern: uuid },
  },
  required: ['projectId', 'kind', 'itemId'],
  additionalProperties: false,
} as const

const serverParams = {
  type: 'object',
  properties: { projectId: { type: 'string', pattern: uuid }, serverId: { type: 'string', pattern: uuid } },
  required: ['projectId', 'serverId'],
  additionalProperties: false,
} as const

const exclusionBody = {
  type: 'object',
  properties: { excluded: { type: 'boolean' } },
  required: ['excluded'],
  additionalProperties: false,
} as const

const mcpAuthBody = {
  type: 'object',
  properties: { authId: { type: ['string', 'null'] } },
  required: ['authId'],
  additionalProperties: false,
} as const

const agentParams = {
  type: 'object',
  properties: { projectId: { type: 'string', pattern: uuid }, agentId: { type: 'string', pattern: uuid } },
  required: ['projectId', 'agentId'],
  additionalProperties: false,
} as const

const nameBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    description: { type: 'string', maxLength: 2000 },
    body: { type: 'string', maxLength: 100_000 },
  },
  required: ['name'],
  additionalProperties: false,
} as const

const serverBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    description: { type: 'string', maxLength: 2000 },
    icon: { type: ['string', 'null'] },
    transport: { type: 'string', enum: ['stdio', 'http'] },
    command: { type: ['string', 'null'] },
    args: { type: 'array', items: { type: 'string' } },
    cwd: { type: ['string', 'null'] },
    url: { type: ['string', 'null'] },
    env: { type: 'object', additionalProperties: { type: 'string' } },
  },
  required: ['name', 'transport'],
  additionalProperties: false,
} as const

const rowSchema = (item: Record<string, unknown>): Record<string, unknown> => ({
  type: 'object',
  properties: {
    ...item,
    excluded: { type: 'boolean' },
    owned: { type: 'boolean' },
  },
  required: Object.keys(item),
})

const capabilityRowProperties = {
  id: { type: 'string' },
  projectId: { type: ['string', 'null'] },
  name: { type: 'string' },
  description: { type: 'string' },
  archivedAt: { type: ['string', 'null'] },
} as const

const serverRowProperties = {
  ...capabilityRowProperties,
  icon: { type: ['string', 'null'] },
  transport: { type: 'string', enum: ['stdio', 'http'] },
  auths: {
    type: 'array',
    items: {
      type: 'object',
      properties: { id: { type: 'string' }, label: { type: 'string' } },
      required: ['id', 'label'],
    },
  },
  authId: { type: ['string', 'null'] },
} as const

const agentRowProperties = {
  ...capabilityRowProperties,
  allowAll: { type: 'boolean' },
} as const

const capabilitiesSchema = {
  type: 'object',
  properties: {
    agents: { type: 'array', items: rowSchema(agentRowProperties) },
    skills: { type: 'array', items: rowSchema(capabilityRowProperties) },
    mcp: { type: 'array', items: rowSchema(serverRowProperties) },
  },
  required: ['agents', 'skills', 'mcp'],
} as const

const stamp = (date: Date | null): string | null => (date === null ? null : date.toISOString())

const toAgentRow = (row: ProjectRow<AgentProfile>) => ({
  id: row.item.id,
  projectId: row.item.projectId,
  name: row.item.name,
  description: row.item.description,
  allowAll: row.item.allowAll,
  archivedAt: stamp(row.item.archivedAt),
  excluded: row.excluded,
  owned: row.owned,
})

const toSkillRow = (row: ProjectRow<TextEntry>) => ({
  id: row.item.id,
  projectId: row.item.projectId,
  name: row.item.name,
  description: row.item.description,
  archivedAt: stamp(row.item.archivedAt),
  excluded: row.excluded,
  owned: row.owned,
})

/**
 * A project's page over HTTP: the one read that fills its Agents, Skills and MCP tabs, and the writes each tab makes.
 *
 * Every list here is the whole catalogue with an `excluded` flag rather than a filtered one: the page shows a shared row
 * with its toggle off, so what a project hid stays visible and one click brings it back (#135).
 */
export const projectOverrideRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const { projectOverrides, projects, mcp } = options.agent

  const requireProject = async (projectId: string) => {
    const project = await projects.find(projectId)
    if (project === undefined) {
      throw new AppError('the project does not exist', { statusCode: 404, code: 'PROJECT_NOT_FOUND' })
    }

    return project
  }

  const mustExist = async (agent: AgentProfile | undefined): Promise<AgentProfile> => {
    if (agent === undefined) {
      throw new AppError('the agent does not exist', { statusCode: 404, code: 'AGENT_NOT_FOUND' })
    }

    return agent
  }

  const ownedAgent = async (projectId: string, agentId: string): Promise<AgentProfile> =>
    await mustExist(await projectOverrides.agent(projectId, agentId))

  server.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/capabilities',
    { schema: { params: projectParams, response: { 200: capabilitiesSchema } } },
    async (request) => {
      const { projectId } = request.params
      await requireProject(projectId)
      const exclusions = await projectOverrides.exclusions(projectId)
      const [agents, skills, servers, auths] = await Promise.all([
        projectOverrides.agents(projectId, exclusions.agents),
        projectOverrides.skills(projectId, exclusions.skills),
        projectOverrides.mcp(projectId, exclusions.mcp),
        projectOverrides.mcpAuths(projectId),
      ])
      // The auths of each server are read here rather than inside the tab, so the sheet opens with its list ready.
      const withAuths = await Promise.all(
        servers.map(async (row) => ({
          row,
          auths: (await mcp.auths.list(row.item.id)).map((auth) => ({ id: auth.id, label: auth.label })),
        })),
      )

      return {
        agents: agents.map(toAgentRow),
        skills: skills.map(toSkillRow),
        mcp: withAuths.map(({ row, auths: methods }) => ({
          id: row.item.id,
          projectId: row.item.projectId,
          name: row.item.name,
          description: row.item.description,
          icon: row.item.icon,
          transport: row.item.transport,
          archivedAt: stamp(row.item.archivedAt),
          excluded: row.excluded,
          owned: row.owned,
          auths: methods,
          authId: auths.get(row.item.id) ?? null,
        })),
      }
    },
  )

  server.put<{ Params: { projectId: string; kind: ExclusionKind; itemId: string }; Body: { excluded: boolean } }>(
    '/projects/:projectId/exclusions/:kind/:itemId',
    { schema: { params: exclusionParams, body: exclusionBody } },
    async (request) => {
      const { projectId, kind, itemId } = request.params
      await requireProject(projectId)
      await projectOverrides.setExcluded(kind, projectId, itemId, request.body.excluded)

      return { kind, itemId, excluded: request.body.excluded }
    },
  )

  server.put<{ Params: { projectId: string; serverId: string }; Body: { authId: string | null } }>(
    '/projects/:projectId/mcp/:serverId/auth',
    { schema: { params: serverParams, body: mcpAuthBody } },
    async (request) => {
      const { projectId, serverId } = request.params
      await requireProject(projectId)
      const server = await mcp.servers.find(serverId)
      if (server === undefined) {
        throw new AppError('the MCP server does not exist', { statusCode: 404, code: 'MCP_NOT_FOUND' })
      }
      if (request.body.authId !== null && (await mcp.auths.list(serverId)).every((auth) => auth.id !== request.body.authId)) {
        throw new AppError('that auth does not belong to this server', { statusCode: 400, code: 'MCP_AUTH_MISMATCH' })
      }
      await projectOverrides.setMcpAuth(projectId, serverId, request.body.authId)

      return { serverId, authId: request.body.authId }
    },
  )

  // What a new conversation in this project may run with: its own agents plus the shared ones it did not exclude. The
  // Agents tab reads the whole catalogue from `/capabilities` instead, because it must show the excluded rows too.
  server.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/agents',
    { schema: { params: projectParams, response: { 200: agentListSchema } } },
    async (request) => {
      const { projectId } = request.params
      await requireProject(projectId)
      const exclusions = await projectOverrides.exclusions(projectId)
      const rows = await projectOverrides.agents(projectId, exclusions.agents)

      return { agents: rows.filter((row) => !row.excluded).map((row) => toAgent(row.item)) }
    },
  )

  server.post<{ Params: { projectId: string }; Body: Omit<AgentInput, 'approvalPolicy'> & { approvalPolicy?: unknown } }>(
    '/projects/:projectId/agents',
    { schema: { params: projectParams, body: createAgentBody, response: { 201: agentSchema } } },
    async (request, reply) => {
      const agent = await projectOverrides.createAgent(request.params.projectId, withPolicy(request.body))

      return reply.code(201).send(toAgent(agent))
    },
  )

  // A project's own profile is edited from its page, so the page needs the writes the profile editor makes. Each one
  // first asks the project whether the agent is its own: an id from elsewhere answers 404 rather than editing it.
  server.get<{ Params: { projectId: string; agentId: string } }>(
    '/projects/:projectId/agents/:agentId',
    { schema: { params: agentParams, response: { 200: agentSchema } } },
    async (request) => toAgent(await ownedAgent(request.params.projectId, request.params.agentId)),
  )

  server.patch<{ Params: { projectId: string; agentId: string }; Body: Omit<AgentPatch, 'approvalPolicy'> & { approvalPolicy?: unknown } }>(
    '/projects/:projectId/agents/:agentId',
    { schema: { params: agentParams, body: updateAgentBody, response: { 200: agentSchema } } },
    async (request) => {
      await ownedAgent(request.params.projectId, request.params.agentId)
      const agent = await options.agent.updateAgent(request.params.agentId, withPolicy(request.body))

      return toAgent(await mustExist(agent))
    },
  )

  for (const [path, run] of [
    ['archive', (id: string) => options.agent.archiveAgent(id)],
    ['restore', (id: string) => options.agent.restoreAgent(id)],
  ] as const) {
    server.post<{ Params: { projectId: string; agentId: string } }>(
      `/projects/:projectId/agents/:agentId/${path}`,
      { schema: { params: agentParams, response: { 200: agentSchema } } },
      async (request) => {
        await ownedAgent(request.params.projectId, request.params.agentId)

        return toAgent(await mustExist(await run(request.params.agentId)))
      },
    )
  }

  server.delete<{ Params: { projectId: string; agentId: string } }>(
    '/projects/:projectId/agents/:agentId',
    { schema: { params: agentParams } },
    async (request, reply) => {
      await ownedAgent(request.params.projectId, request.params.agentId)
      await options.agent.deleteAgent(request.params.agentId)

      return reply.code(204).send()
    },
  )

  server.post<{ Params: { projectId: string }; Body: { name: string; description?: string; body?: string } }>(
    '/projects/:projectId/skills',
    { schema: { params: projectParams, body: nameBody } },
    async (request, reply) => {
      const skill = await projectOverrides.createSkill(request.params.projectId, request.body)

      return reply.code(201).send(toSkillRow({ item: skill, excluded: false, owned: true }))
    },
  )

  server.post<{ Params: { projectId: string }; Body: ProjectServerBody }>(
    '/projects/:projectId/mcp',
    { schema: { params: projectParams, body: serverBody } },
    async (request, reply) => {
      const created = await projectOverrides.createServer(request.params.projectId, request.body)

      return reply.code(201).send({
        id: created.id,
        projectId: created.projectId,
        name: created.name,
        description: created.description,
        icon: created.icon,
        transport: created.transport,
        archivedAt: stamp(created.archivedAt),
        excluded: false,
        owned: true,
        auths: [],
        authId: null,
      })
    },
  )
}

type ProjectServerBody = Parameters<Agent['projectOverrides']['createServer']>[1]

/** Re-exported for the tests that build a row by hand. */
export type { ProjectRow, ProjectServer }
