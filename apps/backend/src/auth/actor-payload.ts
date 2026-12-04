import type { Actor } from './actor.js'

/** The identity as the client reads it: who it is, and which step signing in still needs. */
export interface ActorPayload {
  readonly id: string
  readonly name: string
  readonly username: string | null
  readonly pending: string | null
}

export const toActorPayload = (actor: Actor): ActorPayload => ({
  id: actor.id,
  name: actor.displayName,
  username: actor.username,
  pending: actor.pending,
})

/** The response shape `/auth/session`, `/auth/login` and `/me` all answer with. */
export const actorSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    username: { type: ['string', 'null'] },
    pending: { type: ['string', 'null'] },
  },
  required: ['id', 'name', 'username', 'pending'],
} as const
