import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import type { AgentInput, AgentPatch } from '../agents/agent-repository.js'
import type { SubagentInput, SubagentPatch } from '../subagents/subagent-repository.js'
import { AppError } from '../errors.js'
import {
  agentListSchema,
  agentSchema,
  createAgentBody,
  createSubagentBody,
  subagentListSchema,
  subagentSchema,
  toAgent,
  toSubagent,
  updateAgentBody,
  updateSubagentBody,
  withPolicy,
} from './workspaces.js'
import type { ArchivedQuery } from './workspaces.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const agentIdParams = {
  type: 'object',
  properties: { agentId: { type: 'string', pattern: uuid } },
  required: ['agentId'],
  additionalProperties: false,
} as const

const subagentIdParams = {
  type: 'object',
  properties: { subagentId: { type: 'string', pattern: uuid } },
  required: ['subagentId'],
  additionalProperties: false,
} as const

const archivedQuery = {
  type: 'object',
  properties: { archived: { type: 'string', enum: ['true', 'false'] } },
  additionalProperties: false,
} as const

type AgentIdParams = { agentId: string }
type SubagentIdParams = { subagentId: string }
type CreateAgentBody = Omit<AgentInput, 'approvalPolicy'> & { approvalPolicy?: unknown }
type UpdateAgentBody = Omit<AgentPatch, 'approvalPolicy'> & { approvalPolicy?: unknown }
type CreateSubagentBody = SubagentInput
type UpdateSubagentBody = SubagentPatch

const notFound = (message: string, code: string): AppError => new AppError(message, { statusCode: 404, code })

/**
 * The owner's global profiles: the rows `agents.workspace_id IS NULL`, which every workspace sees and no workspace owns.
 * They live under `/agents` rather than under a workspace because there is no workspace to nest them in: Settings edits
 * them once for the whole install, and a workspace's own tabs only read them.
 */
export const agentRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  server.get<{ Querystring: ArchivedQuery }>(
    '/agents',
    { schema: { querystring: archivedQuery, response: { 200: agentListSchema } } },
    async (request) => ({
      agents: (await options.agent.globalAgents({ archived: request.query.archived === 'true' })).map(toAgent),
    }),
  )

  server.post<{ Body: CreateAgentBody }>(
    '/agents',
    { schema: { body: createAgentBody, response: { 201: agentSchema } } },
    async (request, reply) =>
      reply.code(201).send(toAgent(await options.agent.createGlobalAgent(withPolicy(request.body)))),
  )

  server.patch<{ Params: AgentIdParams; Body: UpdateAgentBody }>(
    '/agents/:agentId',
    { schema: { params: agentIdParams, body: updateAgentBody, response: { 200: agentSchema } } },
    async (request) => {
      const agent = await options.agent.updateAgent(request.params.agentId, withPolicy(request.body))
      if (agent === undefined) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')

      return toAgent(agent)
    },
  )

  server.post<{ Params: AgentIdParams }>(
    '/agents/:agentId/archive',
    { schema: { params: agentIdParams, response: { 200: agentSchema } } },
    async (request) => {
      const agent = await options.agent.archiveAgent(request.params.agentId)
      if (agent === undefined) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')

      return toAgent(agent)
    },
  )

  server.post<{ Params: AgentIdParams }>(
    '/agents/:agentId/restore',
    { schema: { params: agentIdParams, response: { 200: agentSchema } } },
    async (request) => {
      const agent = await options.agent.restoreAgent(request.params.agentId)
      if (agent === undefined) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')

      return toAgent(agent)
    },
  )

  server.delete<{ Params: AgentIdParams }>(
    '/agents/:agentId',
    { schema: { params: agentIdParams } },
    async (request, reply) => {
      const removed = await options.agent.deleteAgent(request.params.agentId)
      if (!removed) throw notFound('the agent does not exist', 'AGENT_NOT_FOUND')

      return reply.code(204).send()
    },
  )

  server.get<{ Querystring: ArchivedQuery }>(
    '/agents/subagents',
    { schema: { querystring: archivedQuery, response: { 200: subagentListSchema } } },
    async (request) => ({
      subagents: (await options.agent.globalSubagents({ archived: request.query.archived === 'true' }))
        .map(toSubagent),
    }),
  )

  server.post<{ Body: CreateSubagentBody }>(
    '/agents/subagents',
    { schema: { body: createSubagentBody, response: { 201: subagentSchema } } },
    async (request, reply) =>
      reply.code(201).send(toSubagent(await options.agent.createGlobalSubagent(request.body))),
  )

  server.patch<{ Params: SubagentIdParams; Body: UpdateSubagentBody }>(
    '/agents/subagents/:subagentId',
    { schema: { params: subagentIdParams, body: updateSubagentBody, response: { 200: subagentSchema } } },
    async (request) => {
      const subagent = await options.agent.updateSubagent(request.params.subagentId, request.body)
      if (subagent === undefined) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return toSubagent(subagent)
    },
  )

  server.post<{ Params: SubagentIdParams }>(
    '/agents/subagents/:subagentId/archive',
    { schema: { params: subagentIdParams, response: { 200: subagentSchema } } },
    async (request) => {
      const subagent = await options.agent.archiveSubagent(request.params.subagentId)
      if (subagent === undefined) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return toSubagent(subagent)
    },
  )

  server.post<{ Params: SubagentIdParams }>(
    '/agents/subagents/:subagentId/restore',
    { schema: { params: subagentIdParams, response: { 200: subagentSchema } } },
    async (request) => {
      const subagent = await options.agent.restoreSubagent(request.params.subagentId)
      if (subagent === undefined) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return toSubagent(subagent)
    },
  )

  server.delete<{ Params: SubagentIdParams }>(
    '/agents/subagents/:subagentId',
    { schema: { params: subagentIdParams } },
    async (request, reply) => {
      const removed = await options.agent.deleteSubagent(request.params.subagentId)
      if (!removed) throw notFound('the sub agent does not exist', 'SUBAGENT_NOT_FOUND')

      return reply.code(204).send()
    },
  )
}
