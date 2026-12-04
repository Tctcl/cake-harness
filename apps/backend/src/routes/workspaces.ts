import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { parseApprovalPolicy } from '../approvals/policy.js'
import type { AgentInput, AgentPatch, AgentProfile } from '../agents/agent-repository.js'
import { THINKING_LEVELS } from '../agents/agent-repository.js'
import { AppError } from '../errors.js'
import { cakeEvents } from '../events/bus.js'
import type { Workspace, WorkspaceInput, WorkspacePatch } from '../workspaces/workspace-repository.js'
import type { SubagentInput, SubagentPatch, SubagentProfile } from '../subagents/subagent-repository.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const workspaceIdParams = {
  type: 'object',
  properties: { workspaceId: { type: 'string', pattern: uuid } },
  required: ['workspaceId'],
  additionalProperties: false,
} as const

const agentIdParams = {
  type: 'object',
  properties: { workspaceId: { type: 'string', pattern: uuid }, agentId: { type: 'string', pattern: uuid } },
  required: ['workspaceId', 'agentId'],
  additionalProperties: false,
} as const

const subagentIdParams = {
  type: 'object',
  properties: { workspaceId: { type: 'string', pattern: uuid }, subagentId: { type: 'string', pattern: uuid } },
  required: ['workspaceId', 'subagentId'],
  additionalProperties: false,
} as const

/**
 * A policy as the settings screens send it: a layer, so every field is optional and an absent one leaves the layer
 * below it alone. The patterns are checked as regular expressions where they are stored, not here, so the error names
 * the rule.
 */
const approvalPolicyBody = {
  type: 'object',
  properties: {
    tools: {
      type: 'object',
      additionalProperties: { type: 'string', enum: ['allow', 'ask', 'deny'] },
    },
    commands: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 60 },
          label: { type: 'string', minLength: 1, maxLength: 200 },
          pattern: { type: 'string', minLength: 1, maxLength: 400 },
          decision: { type: 'string', enum: ['allow', 'ask', 'deny'] },
        },
        required: ['id', 'label', 'pattern', 'decision'],
        additionalProperties: false,
      },
    },
    outsideWorkspace: { type: 'string', enum: ['allow', 'ask', 'deny'] },
  },
  additionalProperties: false,
} as const

/** A stored pattern that cannot compile would make every shell command it should catch slip past the rule. */
const checkedPolicy = (value: unknown) => {
  const policy = parseApprovalPolicy(value)
  for (const rule of policy.commands) {
    try {
      new RegExp(rule.pattern)
    } catch {
      throw new AppError(`the pattern of the rule "${rule.id}" is not a regular expression`, {
        statusCode: 400,
        code: 'APPROVAL_PATTERN_INVALID',
      })
    }
  }

  return policy
}

// Archiving is a filter, not a second resource, so it rides on the list as a query flag: absent means live rows only.
const archivedQuery = {
  type: 'object',
  properties: { archived: { type: 'string', enum: ['true', 'false'] } },
  additionalProperties: false,
} as const

const workspaceProperties = {
  id: { type: 'string' },
  name: { type: 'string' },
  description: { type: 'string' },
  isDefault: { type: 'boolean' },
  allowAll: { type: 'boolean' },
  archivedAt: { type: ['string', 'null'] },
  position: { type: 'integer' },
  approvalPolicy: approvalPolicyBody,
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

const workspaceSchema = {
  type: 'object',
  properties: workspaceProperties,
  required: [
    'id',
    'name',
    'description',
    'isDefault',
    'allowAll',
    'archivedAt',
    'position',
    'approvalPolicy',
    'createdAt',
    'updatedAt',
  ],
} as const

const workspaceListSchema = {
  type: 'object',
  properties: { workspaces: { type: 'array', items: workspaceSchema } },
  required: ['workspaces'],
} as const

const createWorkspaceBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    allowAll: { type: 'boolean' },
    approvalPolicy: approvalPolicyBody,
  },
  required: ['name'],
  additionalProperties: false,
} as const

const updateWorkspaceBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    allowAll: { type: 'boolean' },
    approvalPolicy: approvalPolicyBody,
  },
  additionalProperties: false,
} as const

// The whole order at once, top first: a single moved row is a client-side notion, and sending it alone would let two
// users' drags interleave into an order neither of them asked for.
const reorderWorkspacesBody = {
  type: 'object',
  properties: {
    order: { type: 'array', items: { type: 'string', pattern: uuid }, uniqueItems: true },
  },
  required: ['order'],
  additionalProperties: false,
} as const

export const agentProperties = {
  id: { type: 'string' },
  // `null` is a global definition: seeded once per owner and visible in every workspace.
  workspaceId: { type: ['string', 'null'] },
  name: { type: 'string' },
  description: { type: 'string' },
  isDefault: { type: 'boolean' },
  allowAll: { type: 'boolean' },
  systemPromptAppend: { type: 'string' },
  instructions: { type: 'string' },
  credentialId: { type: ['string', 'null'] },
  modelId: { type: ['string', 'null'] },
  thinkingLevel: { type: 'string' },
  approvalPolicy: approvalPolicyBody,
  archivedAt: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

export const agentSchema = {
  type: 'object',
  properties: agentProperties,
  required: [
    'id',
    'workspaceId',
    'name',
    'description',
    'isDefault',
    'allowAll',
    'systemPromptAppend',
    'instructions',
    'credentialId',
    'modelId',
    'thinkingLevel',
    'approvalPolicy',
    'archivedAt',
    'createdAt',
    'updatedAt',
  ],
} as const

export const agentListSchema = {
  type: 'object',
  properties: { agents: { type: 'array', items: agentSchema } },
  required: ['agents'],
} as const

/** What an agent runs with. `null` hands the key or the model back to the workspace's default. */
const runSettingsProperties = {
  credentialId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
  modelId: { anyOf: [{ type: 'string', minLength: 1, maxLength: 200 }, { type: 'null' }] },
  thinkingLevel: { type: 'string', enum: [...THINKING_LEVELS] },
} as const

export const createAgentBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    allowAll: { type: 'boolean' },
    systemPromptAppend: { type: 'string' },
    instructions: { type: 'string' },
    approvalPolicy: approvalPolicyBody,
    ...runSettingsProperties,
  },
  required: ['name'],
  additionalProperties: false,
} as const

export const updateAgentBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    allowAll: { type: 'boolean' },
    systemPromptAppend: { type: 'string' },
    instructions: { type: 'string' },
    approvalPolicy: approvalPolicyBody,
    ...runSettingsProperties,
  },
  additionalProperties: false,
} as const

interface WorkspaceIdParams {
  workspaceId: string
}

interface AgentIdParams {
  workspaceId: string
  agentId: string
}

interface SubagentIdParams {
  workspaceId: string
  subagentId: string
}

export interface ArchivedQuery {
  archived?: 'true' | 'false'
}

type CreateWorkspaceBody = Omit<WorkspaceInput, 'approvalPolicy'> & { approvalPolicy?: unknown }

type UpdateWorkspaceBody = Omit<WorkspacePatch, 'approvalPolicy'> & { approvalPolicy?: unknown }

type ReorderWorkspacesBody = { order: string[] }

type CreateAgentBody = Omit<AgentInput, 'approvalPolicy'> & { approvalPolicy?: unknown }

type UpdateAgentBody = Omit<AgentPatch, 'approvalPolicy'> & { approvalPolicy?: unknown }

type CreateSubagentBody = SubagentInput

type UpdateSubagentBody = SubagentPatch

const notFound = (message: string, code: string): AppError =>
  new AppError(message, { statusCode: 404, code })

/** A body that carries a policy gets it validated once, here, so no repository ever stores an unreadable one. */
export const withPolicy = <T extends { readonly approvalPolicy?: unknown }>(
  body: T,
): Omit<T, 'approvalPolicy'> & { approvalPolicy?: ReturnType<typeof checkedPolicy> } => {
  const { approvalPolicy, ...rest } = body

  return approvalPolicy === undefined ? rest : { ...rest, approvalPolicy: checkedPolicy(approvalPolicy) }
}

const toWorkspace = (workspace: Workspace) => ({
  ...workspace,
  // `Date` serializes through `String()`, which is not the ISO form the response schema promises.
  archivedAt: workspace.archivedAt === null ? null : workspace.archivedAt.toISOString(),
  createdAt: workspace.createdAt.toISOString(),
  updatedAt: workspace.updatedAt.toISOString(),
})

export const toAgent = (agent: AgentProfile) => ({
  ...agent,
  archivedAt: agent.archivedAt === null ? null : agent.archivedAt.toISOString(),
  createdAt: agent.createdAt.toISOString(),
  updatedAt: agent.updatedAt.toISOString(),
})

export const subagentProperties = {
  id: { type: 'string' },
  workspaceId: { type: ['string', 'null'] },
  name: { type: 'string' },
  description: { type: 'string' },
  allowAll: { type: 'boolean' },
  // Callable from every workspace that can see it, without a caller row per parent.
  callableByAll: { type: 'boolean' },
  systemPromptAppend: { type: 'string' },
  instructions: { type: 'string' },
  credentialId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
  modelId: { type: 'string', minLength: 1, maxLength: 200 },
  thinkingLevel: { type: 'string', enum: [...THINKING_LEVELS] },
  allowedModels: {
    type: 'array',
    items: { type: 'string', minLength: 1, maxLength: 200 },
    minItems: 1,
    uniqueItems: true,
  },
  callableBy: { type: 'array', items: { type: 'string', pattern: uuid }, uniqueItems: true },
  archivedAt: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

export const subagentSchema = {
  type: 'object',
  properties: subagentProperties,
  required: [
    'id',
    'workspaceId',
    'name',
    'description',
    'allowAll',
    'callableByAll',
    'systemPromptAppend',
    'instructions',
    'credentialId',
    'modelId',
    'thinkingLevel',
    'allowedModels',
    'callableBy',
    'archivedAt',
    'createdAt',
    'updatedAt',
  ],
} as const

export const subagentListSchema = {
  type: 'object',
  properties: { subagents: { type: 'array', items: subagentSchema } },
  required: ['subagents'],
} as const

export const createSubagentBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: subagentProperties.description,
    allowAll: subagentProperties.allowAll,
    callableByAll: subagentProperties.callableByAll,
    systemPromptAppend: subagentProperties.systemPromptAppend,
    instructions: subagentProperties.instructions,
    credentialId: subagentProperties.credentialId,
    modelId: subagentProperties.modelId,
    thinkingLevel: subagentProperties.thinkingLevel,
    allowedModels: subagentProperties.allowedModels,
    callableBy: subagentProperties.callableBy,
  },
  required: ['name', 'modelId', 'allowedModels'],
  additionalProperties: false,
} as const

export const updateSubagentBody = { ...createSubagentBody, required: [] } as const

export const toSubagent = (subagent: SubagentProfile) => ({
  ...subagent,
  archivedAt: subagent.archivedAt === null ? null : subagent.archivedAt.toISOString(),
  createdAt: subagent.createdAt.toISOString(),
  updatedAt: subagent.updatedAt.toISOString(),
})

export const workspaceRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const workspaceListChanged = (): void => cakeEvents.publish({ type: 'workspaces' })
  // Archiving a workspace hides the conversations below it, and so does archiving an agent: both move a list the sidebar
  // draws, so both are announced.
  const threadListChanged = (): void => cakeEvents.publish({ type: 'threads' })

  server.get<{ Querystring: ArchivedQuery }>(
    '/workspaces',
    { schema: { querystring: archivedQuery, response: { 200: workspaceListSchema } } },
    async (request) => ({
      workspaces: (await options.agent.workspaces({ archived: request.query.archived === 'true' })).map(
        toWorkspace,
      ),
    }),
  )

  server.post<{ Body: CreateWorkspaceBody }>(
    '/workspaces',
    { schema: { body: createWorkspaceBody, response: { 201: workspaceSchema } } },
    async (request, reply) => {
      const created = await options.agent.createWorkspace(withPolicy(request.body))
      workspaceListChanged()

      return reply.code(201).send(toWorkspace(created))
    },
  )

  // Before the `:workspaceId` routes on purpose: "order" is a word, not an id, and matching it as one would be a 404
  // dressed as a workspace lookup.
  server.put<{ Body: ReorderWorkspacesBody }>(
    '/workspaces/order',
    { schema: { body: reorderWorkspacesBody, response: { 200: workspaceListSchema } } },
    async (request) => {
      const workspaces = await options.agent.reorderWorkspaces(request.body.order)
      workspaceListChanged()

      return { workspaces: workspaces.map(toWorkspace) }
    },
  )

  server.get<{ Params: WorkspaceIdParams }>(
    '/workspaces/:workspaceId',
    { schema: { params: workspaceIdParams, response: { 200: workspaceSchema } } },
    async (request) => {
      const all = await options.agent.workspaces()
      const workspace = all.find((candidate) => candidate.id === request.params.workspaceId)
      if (workspace === undefined) {
        throw notFound('the workspace does not exist', 'WORKSPACE_NOT_FOUND')
      }

      return toWorkspace(workspace)
    },
  )

  server.patch<{ Params: WorkspaceIdParams; Body: UpdateWorkspaceBody }>(
    '/workspaces/:workspaceId',
    { schema: { params: workspaceIdParams, body: updateWorkspaceBody, response: { 200: workspaceSchema } } },
    async (request) => {
      const workspace = await options.agent.updateWorkspace(request.params.workspaceId, withPolicy(request.body))
      if (workspace === undefined) {
        throw notFound('the workspace does not exist', 'WORKSPACE_NOT_FOUND')
      }
      workspaceListChanged()

      return toWorkspace(workspace)
    },
  )

  server.post<{ Params: WorkspaceIdParams }>(
    '/workspaces/:workspaceId/archive',
    { schema: { params: workspaceIdParams, response: { 200: workspaceSchema } } },
    async (request) => {
      const workspace = await options.agent.archiveWorkspace(request.params.workspaceId)
      if (workspace === undefined) {
        throw notFound('the workspace does not exist', 'WORKSPACE_NOT_FOUND')
      }
      workspaceListChanged()
      threadListChanged()

      return toWorkspace(workspace)
    },
  )

  server.post<{ Params: WorkspaceIdParams }>(
    '/workspaces/:workspaceId/restore',
    { schema: { params: workspaceIdParams, response: { 200: workspaceSchema } } },
    async (request) => {
      const workspace = await options.agent.restoreWorkspace(request.params.workspaceId)
      if (workspace === undefined) {
        throw notFound('the workspace does not exist', 'WORKSPACE_NOT_FOUND')
      }
      workspaceListChanged()

      return toWorkspace(workspace)
    },
  )

  server.delete<{ Params: WorkspaceIdParams }>(
    '/workspaces/:workspaceId',
    { schema: { params: workspaceIdParams } },
    async (request, reply) => {
      const removed = await options.agent.deleteWorkspace(request.params.workspaceId)
      if (!removed) throw notFound('the workspace does not exist', 'WORKSPACE_NOT_FOUND')
      workspaceListChanged()

      return reply.code(204).send()
    },
  )

  server.get<{ Params: WorkspaceIdParams; Querystring: ArchivedQuery }>(
    '/workspaces/:workspaceId/agents',
    { schema: { params: workspaceIdParams, querystring: archivedQuery, response: { 200: agentListSchema } } },
    async (request) => {
      const agents = await options.agent.agents(request.params.workspaceId, {
        archived: request.query.archived === 'true',
      })

      return { agents: agents.map(toAgent) }
    },
  )

  server.post<{ Params: WorkspaceIdParams; Body: CreateAgentBody }>(
    '/workspaces/:workspaceId/agents',
    { schema: { params: workspaceIdParams, body: createAgentBody, response: { 201: agentSchema } } },
    async (request, reply) => {
      const created = await options.agent.createAgent(request.params.workspaceId, withPolicy(request.body))

      return reply.code(201).send(toAgent(created))
    },
  )

  server.patch<{ Params: AgentIdParams; Body: UpdateAgentBody }>(
    '/workspaces/:workspaceId/agents/:agentId',
    { schema: { params: agentIdParams, body: updateAgentBody, response: { 200: agentSchema } } },
    async (request) => {
      const agent = await options.agent.updateAgent(request.params.agentId, withPolicy(request.body))
      if (agent === undefined) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')

      return toAgent(agent)
    },
  )

  server.post<{ Params: AgentIdParams }>(
    '/workspaces/:workspaceId/agents/:agentId/archive',
    { schema: { params: agentIdParams, response: { 200: agentSchema } } },
    async (request) => {
      const agent = await options.agent.archiveAgent(request.params.agentId)
      if (agent === undefined) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')
      threadListChanged()

      return toAgent(agent)
    },
  )

  server.post<{ Params: AgentIdParams }>(
    '/workspaces/:workspaceId/agents/:agentId/restore',
    { schema: { params: agentIdParams, response: { 200: agentSchema } } },
    async (request) => {
      const agent = await options.agent.restoreAgent(request.params.agentId)
      if (agent === undefined) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')
      threadListChanged()

      return toAgent(agent)
    },
  )

  server.delete<{ Params: AgentIdParams }>(
    '/workspaces/:workspaceId/agents/:agentId',
    { schema: { params: agentIdParams } },
    async (request, reply) => {
      const removed = await options.agent.deleteAgent(request.params.agentId)
      if (!removed) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')
      threadListChanged()

      return reply.code(204).send()
    },
  )

  server.get<{ Params: WorkspaceIdParams; Querystring: ArchivedQuery }>(
    '/workspaces/:workspaceId/subagents',
    { schema: { params: workspaceIdParams, querystring: archivedQuery, response: { 200: subagentListSchema } } },
    async (request) => ({
      subagents: (
        await options.agent.subagents(request.params.workspaceId, { archived: request.query.archived === 'true' })
      ).map(toSubagent),
    }),
  )

  server.post<{ Params: WorkspaceIdParams; Body: CreateSubagentBody }>(
    '/workspaces/:workspaceId/subagents',
    { schema: { params: workspaceIdParams, body: createSubagentBody, response: { 201: subagentSchema } } },
    async (request, reply) =>
      reply.code(201).send(toSubagent(await options.agent.createSubagent(request.params.workspaceId, request.body))),
  )

  server.patch<{ Params: SubagentIdParams; Body: UpdateSubagentBody }>(
    '/workspaces/:workspaceId/subagents/:subagentId',
    { schema: { params: subagentIdParams, body: updateSubagentBody, response: { 200: subagentSchema } } },
    async (request) => {
      const subagent = await options.agent.updateSubagent(request.params.subagentId, request.body)
      if (subagent === undefined) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return toSubagent(subagent)
    },
  )

  server.post<{ Params: SubagentIdParams }>(
    '/workspaces/:workspaceId/subagents/:subagentId/archive',
    { schema: { params: subagentIdParams, response: { 200: subagentSchema } } },
    async (request) => {
      const subagent = await options.agent.archiveSubagent(request.params.subagentId)
      if (subagent === undefined) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return toSubagent(subagent)
    },
  )

  server.post<{ Params: SubagentIdParams }>(
    '/workspaces/:workspaceId/subagents/:subagentId/restore',
    { schema: { params: subagentIdParams, response: { 200: subagentSchema } } },
    async (request) => {
      const subagent = await options.agent.restoreSubagent(request.params.subagentId)
      if (subagent === undefined) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return toSubagent(subagent)
    },
  )

  server.delete<{ Params: SubagentIdParams }>(
    '/workspaces/:workspaceId/subagents/:subagentId',
    { schema: { params: subagentIdParams } },
    async (request, reply) => {
      const removed = await options.agent.deleteSubagent(request.params.subagentId)
      if (!removed) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return reply.code(204).send()
    },
  )
}
