import type { FastifyPluginAsync } from 'fastify'

import type { ActorPayload } from '../auth/actor-payload.js'
import { actorSchema, toActorPayload } from '../auth/actor-payload.js'
import type { Agent } from '../agent.js'

/** Who the client is looking at. The sidebar reads the name; nothing else here decides what a route allows. */
export const meRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server) => {
  server.get('/me', { schema: { response: { 200: actorSchema } } }, async (request): Promise<ActorPayload> =>
    toActorPayload(request.actor),
  )
}
