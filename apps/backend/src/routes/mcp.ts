import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import type { McpServerAuth, McpServerAuthInput, McpServerAuthPatch } from '../mcp/auth-repository.js'
import { MCP_AUTH_KINDS } from '../mcp/auth-resolution.js'
import type { McpServer, McpServerInput, McpServerPatch } from '../mcp/server-repository.js'
import { AppError } from '../errors.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const idParams = (name: string) =>
  ({
    type: 'object',
    properties: { [name]: { type: 'string', pattern: uuid } },
    required: [name],
    additionalProperties: false,
  }) as const

const serverParams = idParams('id')
const authParams = {
  type: 'object',
  properties: { id: { type: 'string', pattern: uuid }, authId: { type: 'string', pattern: uuid } },
  required: ['id', 'authId'],
  additionalProperties: false,
} as const
const workspaceParams = idParams('workspaceId')
const agentParams = idParams('agentId')

const archivedQuery = {
  type: 'object',
  properties: { archived: { type: 'string', enum: ['true', 'false'] } },
  additionalProperties: false,
} as const

const timestamps = {
  archivedAt: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

const serverSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string' },
    icon: { type: ['string', 'null'] },
    transport: { type: 'string', enum: ['stdio', 'http'] },
    command: { type: ['string', 'null'] },
    args: { type: 'array', items: { type: 'string' } },
    cwd: { type: ['string', 'null'] },
    url: { type: ['string', 'null'] },
    env: { type: 'object', additionalProperties: { type: 'string' } },
    ...timestamps,
  },
  required: [
    'id',
    'name',
    'description',
    'icon',
    'transport',
    'command',
    'args',
    'cwd',
    'url',
    'env',
    'archivedAt',
    'createdAt',
    'updatedAt',
  ],
} as const

// The transport decides which of `command`/`url` is meaningful, so the schema allows either and the database refuses the
// pair that contradicts it.
const serverInputBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    icon: { type: ['string', 'null'], maxLength: 16 },
    transport: { type: 'string', enum: ['stdio', 'http'] },
    command: { type: 'string', minLength: 1 },
    args: { type: 'array', items: { type: 'string' } },
    cwd: { type: 'string', minLength: 1 },
    url: { type: 'string', minLength: 1 },
    env: { type: 'object', additionalProperties: { type: 'string' } },
  },
  required: ['name', 'transport'],
  additionalProperties: false,
} as const

const serverPatchBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    icon: { type: ['string', 'null'], maxLength: 16 },
    transport: { type: 'string', enum: ['stdio', 'http'] },
    command: { type: ['string', 'null'] },
    args: { type: 'array', items: { type: 'string' } },
    cwd: { type: ['string', 'null'] },
    url: { type: ['string', 'null'] },
    env: { type: 'object', additionalProperties: { type: 'string' } },
  },
  additionalProperties: false,
} as const

const authSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    serverId: { type: 'string' },
    label: { type: 'string' },
    kind: { type: 'string', enum: [...MCP_AUTH_KINDS] },
    headerName: { type: ['string', 'null'] },
    envName: { type: ['string', 'null'] },
    hasSecret: { type: 'boolean' },
    oauth: {
      type: 'object',
      properties: {
        authorizationEndpoint: { type: ['string', 'null'] },
        tokenEndpoint: { type: ['string', 'null'] },
        registrationEndpoint: { type: ['string', 'null'] },
        clientId: { type: ['string', 'null'] },
        resource: { type: ['string', 'null'] },
        scopes: { type: 'array', items: { type: 'string' } },
        expiresAt: { type: ['string', 'null'] },
      },
    },
    status: { type: 'string', enum: ['ok', 'needs-reauth'] },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
  required: [
    'id',
    'serverId',
    'label',
    'kind',
    'headerName',
    'envName',
    'hasSecret',
    'oauth',
    'status',
    'createdAt',
    'updatedAt',
  ],
} as const

const authInputBody = {
  type: 'object',
  properties: {
    label: { type: 'string', minLength: 1 },
    kind: { type: 'string', enum: [...MCP_AUTH_KINDS] },
    headerName: { type: ['string', 'null'], minLength: 1 },
    envName: { type: ['string', 'null'], minLength: 1 },
    // Write-only: a secret is never read back, and leaving it out of a patch keeps the stored one.
    secret: { type: ['string', 'null'] },
  },
  required: ['label', 'kind'],
  additionalProperties: false,
} as const

const authPatchBody = {
  type: 'object',
  properties: {
    label: { type: 'string', minLength: 1 },
    kind: { type: 'string', enum: [...MCP_AUTH_KINDS] },
    headerName: { type: ['string', 'null'], minLength: 1 },
    envName: { type: ['string', 'null'], minLength: 1 },
    secret: { type: ['string', 'null'] },
  },
  additionalProperties: false,
} as const

const workspaceLinksBody = {
  type: 'object',
  properties: {
    servers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          serverId: { type: 'string', pattern: uuid },
          defaultAuthId: { type: ['string', 'null'], pattern: uuid },
        },
        required: ['serverId'],
        additionalProperties: false,
      },
    },
  },
  required: ['servers'],
  additionalProperties: false,
} as const

const agentLinksBody = {
  type: 'object',
  properties: {
    servers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          serverId: { type: 'string', pattern: uuid },
          authId: { type: ['string', 'null'], pattern: uuid },
        },
        required: ['serverId'],
        additionalProperties: false,
      },
    },
  },
  required: ['servers'],
  additionalProperties: false,
} as const

const workspaceLinksSchema = {
  type: 'object',
  properties: {
    servers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          serverId: { type: 'string' },
          defaultAuthId: { type: ['string', 'null'] },
        },
      },
    },
  },
  required: ['servers'],
} as const

const agentLinksSchema = {
  type: 'object',
  properties: {
    servers: {
      type: 'array',
      items: {
        type: 'object',
        properties: { serverId: { type: 'string' }, authId: { type: ['string', 'null'] } },
      },
    },
  },
  required: ['servers'],
} as const

const usageSchema = {
  type: 'object',
  properties: {
    workspaces: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          defaultAuthId: { type: ['string', 'null'] },
        },
      },
    },
    agents: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          workspaceId: { type: 'string' },
          authId: { type: ['string', 'null'] },
        },
      },
    },
  },
  required: ['workspaces', 'agents'],
} as const

const startSchema = {
  type: 'object',
  properties: {
    flowId: { type: 'string' },
    authorizationUrl: { type: 'string' },
    redirectUri: { type: 'string' },
  },
  required: ['flowId', 'authorizationUrl', 'redirectUri'],
} as const

const finishBody = {
  type: 'object',
  properties: {
    code: { type: 'string', minLength: 1 },
    flowId: { type: 'string', pattern: uuid },
    // The authorization server echoed the attempt's state back to `/settings/mcp`; either key finds the one attempt.
    state: { type: 'string', minLength: 1 },
  },
  required: ['code'],
  additionalProperties: false,
} as const

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString())

const toServerJson = (server: McpServer) => ({
  ...server,
  archivedAt: iso(server.archivedAt),
  createdAt: server.createdAt.toISOString(),
  updatedAt: server.updatedAt.toISOString(),
})

const toAuthJson = (auth: McpServerAuth) => ({
  ...auth,
  status: auth.status,
  oauth: { ...auth.oauth },
  createdAt: auth.createdAt.toISOString(),
  updatedAt: auth.updatedAt.toISOString(),
})

export const mcpRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const { mcp, mcpOauth } = options.agent

  server.get<{ Querystring: { archived?: 'true' | 'false' } }>(
    '/mcp/servers',
    {
      schema: {
        querystring: archivedQuery,
        response: { 200: { type: 'object', properties: { servers: { type: 'array', items: serverSchema } } } },
      },
    },
    async (request) => ({
      servers: (await mcp.servers.list({ archived: request.query.archived === 'true' })).map(toServerJson),
    }),
  )

  server.post<{ Body: McpServerInput }>(
    '/mcp/servers',
    { schema: { body: serverInputBody, response: { 201: serverSchema } } },
    async (request, reply) =>
      reply.code(201).send(toServerJson(await mcp.servers.create(request.body))),
  )

  server.get<{ Params: { id: string } }>(
    '/mcp/servers/:id',
    { schema: { params: serverParams, response: { 200: serverSchema } } },
    async (request) => {
      const found = await mcp.servers.find(request.params.id)
      if (found === undefined) throw notFound('MCP_NOT_FOUND')

      return toServerJson(found)
    },
  )

  server.patch<{ Params: { id: string }; Body: McpServerPatch }>(
    '/mcp/servers/:id',
    { schema: { params: serverParams, body: serverPatchBody, response: { 200: serverSchema } } },
    async (request) => toServerJson(await mcp.servers.update(request.params.id, request.body)),
  )

  server.post<{ Params: { id: string } }>(
    '/mcp/servers/:id/archive',
    { schema: { params: serverParams, response: { 200: serverSchema } } },
    async (request) => toServerJson(await mcp.servers.archive(request.params.id)),
  )

  server.post<{ Params: { id: string } }>(
    '/mcp/servers/:id/restore',
    { schema: { params: serverParams, response: { 200: serverSchema } } },
    async (request) => toServerJson(await mcp.servers.restore(request.params.id)),
  )

  server.delete<{ Params: { id: string } }>(
    '/mcp/servers/:id',
    { schema: { params: serverParams } },
    async (request, reply) => {
      await mcp.servers.remove(request.params.id)

      return reply.code(204).send()
    },
  )

  server.get<{ Params: { id: string } }>(
    '/mcp/servers/:id/usage',
    { schema: { params: serverParams, response: { 200: usageSchema } } },
    async (request) => await mcp.usage(request.params.id),
  )

  server.get<{ Params: { id: string } }>(
    '/mcp/servers/:id/auths',
    {
      schema: {
        params: serverParams,
        response: { 200: { type: 'object', properties: { auths: { type: 'array', items: authSchema } } } },
      },
    },
    async (request) => ({ auths: (await mcp.auths.list(request.params.id)).map(toAuthJson) }),
  )

  server.post<{ Params: { id: string }; Body: McpServerAuthInput }>(
    '/mcp/servers/:id/auths',
    { schema: { params: serverParams, body: authInputBody, response: { 201: authSchema } } },
    async (request, reply) =>
      reply.code(201).send(toAuthJson(await mcp.auths.create(request.params.id, request.body))),
  )

  server.patch<{ Params: { id: string; authId: string }; Body: McpServerAuthPatch }>(
    '/mcp/servers/:id/auths/:authId',
    { schema: { params: authParams, body: authPatchBody, response: { 200: authSchema } } },
    async (request) =>
      toAuthJson(await mcp.auths.update(request.params.id, request.params.authId, request.body)),
  )

  server.delete<{ Params: { id: string; authId: string } }>(
    '/mcp/servers/:id/auths/:authId',
    { schema: { params: authParams } },
    async (request, reply) => {
      await mcp.auths.remove(request.params.id, request.params.authId)

      return reply.code(204).send()
    },
  )

  server.post<{ Params: { id: string; authId: string } }>(
    '/mcp/servers/:id/auths/:authId/oauth/start',
    { schema: { params: authParams, response: { 200: startSchema } } },
    async (request) => await mcpOauth.start(request.params.id, request.params.authId),
  )

  server.post<{ Body: { code: string; flowId?: string; state?: string } }>(
    '/mcp/oauth/finish',
    {
      schema: {
        body: finishBody,
        response: {
          200: {
            type: 'object',
            properties: { serverId: { type: 'string' }, authId: { type: 'string' } },
          },
        },
      },
    },
    async (request) => await mcpOauth.finish(request.body),
  )

  server.get<{ Params: { workspaceId: string } }>(
    '/workspaces/:workspaceId/mcp',
    { schema: { params: workspaceParams, response: { 200: workspaceLinksSchema } } },
    async (request) => ({
      servers: (await mcp.workspaceServers(request.params.workspaceId)).map((link) => ({
        serverId: link.serverId,
        defaultAuthId: link.defaultAuthId,
      })),
    }),
  )

  server.put<{ Params: { workspaceId: string }; Body: { servers: readonly { serverId: string; defaultAuthId?: string | null }[] } }>(
    '/workspaces/:workspaceId/mcp',
    { schema: { params: workspaceParams, body: workspaceLinksBody, response: { 200: workspaceLinksSchema } } },
    async (request) => ({
      servers: (await mcp.setWorkspaceServers(request.params.workspaceId, request.body.servers)).map((link) => ({
        serverId: link.serverId,
        defaultAuthId: link.defaultAuthId,
      })),
    }),
  )

  server.get<{ Params: { agentId: string } }>(
    '/agents/:agentId/mcp',
    { schema: { params: agentParams, response: { 200: agentLinksSchema } } },
    async (request) => ({
      servers: (await mcp.agentServers(request.params.agentId)).map((link) => ({
        serverId: link.serverId,
        authId: link.authId,
      })),
    }),
  )

  server.put<{ Params: { agentId: string }; Body: { servers: readonly { serverId: string; authId?: string | null }[] } }>(
    '/agents/:agentId/mcp',
    { schema: { params: agentParams, body: agentLinksBody, response: { 200: agentLinksSchema } } },
    async (request) => ({
      servers: (await mcp.setAgentServers(request.params.agentId, request.body.servers)).map((link) => ({
        serverId: link.serverId,
        authId: link.authId,
      })),
    }),
  )
}

const notFound = (code: string) => new AppError('the MCP server does not exist', { statusCode: 404, code })
