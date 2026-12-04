import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const webhookParams = {
  type: 'object',
  properties: { id: { type: 'string', pattern: uuid } },
  required: ['id'],
  additionalProperties: false,
} as const

/** A delivery is a GitHub payload with a diff's worth of context in it; the body is capped well above that. */
export const WEBHOOK_BODY_LIMIT = 1024 * 1024

/**
 * The one route in Cake that a machine calls without a session, so it is `public: true` and says nothing about whether
 * a trigger's id exists: a stranger gets the same answer for an unknown id as for a bad signature.
 *
 * The body is parsed as text rather than JSON, because the signature covers the bytes that arrived, not a re-encoding
 * of them. The service checks the signature before it reads anything out of those bytes.
 */
export const triggerWebhookRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  server.addContentTypeParser(
    'application/json',
    { parseAs: 'string', bodyLimit: WEBHOOK_BODY_LIMIT },
    (_request, body, done) => {
      done(null, body)
    },
  )

  server.post<{ Params: { id: string } }>(
    '/webhooks/triggers/:id',
    { schema: { params: webhookParams }, config: { public: true } },
    async (request, reply) => {
      const body = typeof request.body === 'string' ? request.body : ''
      const headers: Record<string, string | undefined> = {}
      for (const [name, value] of Object.entries(request.headers)) {
        headers[name] = typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined
      }
      const outcome = await options.agent.triggers.webhook({ id: request.params.id, headers, body })

      // `limited` is both "signature refused" and "too many requests", and it must not tell them apart: a caller that
      // can read one from the other can probe for a secret, and a caller that guesses nothing has no reason to try.
      if (outcome === 'limited') return reply.code(429).send({ error: { code: 'TRIGGER_REFUSED', message: 'refused' } })
      if (outcome === 'unknown') {
        return reply.code(404).send({ error: { code: 'TRIGGER_NOT_FOUND', message: 'no such trigger' } })
      }
      if (outcome === 'duplicate') return reply.code(202).send({ status: 'duplicate' })
      if (outcome === 'skipped') return reply.code(200).send({ status: 'skipped' })

      return reply.code(202).send({ status: outcome })
    },
  )
}
