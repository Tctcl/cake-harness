import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { AppError } from '../errors.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const shareIdParams = {
  type: 'object',
  properties: { id: { type: 'string', pattern: uuid } },
  required: ['id'],
  additionalProperties: false,
} as const

const shareLinkSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    token: { type: 'string' },
    kind: { type: 'string', enum: ['artifact', 'conversation'] },
    targetId: { type: 'string' },
    targetName: { type: ['string', 'null'] },
    entryIds: { type: ['array', 'null'], items: { type: 'integer' } },
    createdAt: { type: 'string' },
    expiresAt: { type: ['string', 'null'] },
    revokedAt: { type: ['string', 'null'] },
  },
  required: ['id', 'token', 'kind', 'targetId', 'targetName', 'entryIds', 'createdAt', 'expiresAt', 'revokedAt'],
  additionalProperties: false,
} as const

const createShareBody = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['artifact', 'conversation'] },
    targetId: { type: 'string', pattern: uuid },
    entryIds: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 500 },
    expiresInHours: { type: ['number', 'null'], exclusiveMinimum: 0 },
  },
  required: ['kind', 'targetId'],
  additionalProperties: false,
} as const

const shareListSchema = {
  type: 'object',
  properties: { links: { type: 'array', items: shareLinkSchema } },
  required: ['links'],
  additionalProperties: false,
} as const

/**
 * Creating, listing and revoking share links. A link is a bearer capability, so creating one is the owner's own act: the
 * service checks the target belongs to them, and the list only ever holds their links. The public page those tokens open
 * is registered separately (`public-share.ts`), because it must answer without a session.
 */
export const shareRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  server.post<{
    Body: { kind: 'artifact' | 'conversation'; targetId: string; entryIds?: number[]; expiresInHours?: number | null }
  }>(
    '/shares',
    { schema: { body: createShareBody, response: { 201: shareLinkSchema } } },
    async (request, reply) => {
      const link = await options.agent.shares.create({
        kind: request.body.kind,
        targetId: request.body.targetId,
        ...(request.body.entryIds === undefined ? {} : { entryIds: request.body.entryIds }),
        ...(request.body.expiresInHours === undefined ? {} : { expiresInHours: request.body.expiresInHours }),
      })

      return reply.code(201).send(link)
    },
  )

  server.get('/shares', { schema: { response: { 200: shareListSchema } } }, async () => ({
    links: await options.agent.shares.list(),
  }))

  server.delete<{ Params: { id: string } }>(
    '/shares/:id',
    { schema: { params: shareIdParams } },
    async (request, reply) => {
      const revoked = await options.agent.shares.revoke(request.params.id)
      if (!revoked) {
        throw new AppError('the share link does not exist or is already revoked', {
          statusCode: 404,
          code: 'SHARE_NOT_FOUND',
        })
      }

      return reply.code(204).send()
    },
  )
}
