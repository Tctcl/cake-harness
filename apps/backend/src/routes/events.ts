import type { FastifyPluginAsync } from 'fastify'

import type { CakeEvent } from '../events/bus.js'
import { cakeEvents } from '../events/bus.js'

/** How often an idle stream says something, so a proxy keeps the connection and a dead client is noticed. */
const HEARTBEAT_MS = 25_000

/**
 * How many bytes may sit unread before frames are dropped. An event is a few dozen bytes, so this is not about one frame:
 * it is the ceiling for a client that stopped reading altogether, which a heartbeat alone would grow forever.
 */
const BUFFER_LIMIT = 1024 * 1024

const STREAM_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  // nginx buffers a proxied response unless it is told not to, which would hold every invalidation until the socket closed.
  'x-accel-buffering': 'no',
} as const

/**
 * One frame per event, named after its type as well as carried in `data`: an `EventSource` hears named frames with
 * `addEventListener`, and a client that only wants "something changed" can ignore the name and read the payload.
 */
const frame = (event: CakeEvent): string => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`

/** Named, not a comment: an `EventSource` never sees a comment, so a client could not tell a quiet socket from a dead one. */
const ping = (): string => 'event: ping\ndata: {}\n\n'

/**
 * The invalidation stream every signed-in client keeps open. Registered like the other route modules, so `registerActor`
 * authenticates it; nothing here names the actor, because the bus carries no audience (see `events/bus.ts`).
 */
export const eventRoutes: FastifyPluginAsync = async (server) => {
  server.get('/events', async (_request, reply) => {
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, STREAM_HEADERS)
    // Without this the headers sit in Node's buffer until the first frame, which an idle stream sends 25 s later: a client
    // waits that long to hear the stream is open, and a proxy that sees nothing may not treat it as established.
    raw.flushHeaders()

    const write = (bytes: string): void => {
      if (raw.writableEnded || raw.writableLength > BUFFER_LIMIT) return
      raw.write(bytes)
    }

    const heartbeat = setInterval(() => write(ping()), HEARTBEAT_MS)
    // A listener must not throw: it runs inside the request that made the change, and a dead socket is the stream's own
    // business rather than that request's failure.
    const unsubscribe = cakeEvents.subscribe((event) => write(frame(event)))
    let closed = false

    raw.on('close', () => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      unsubscribe()
      raw.end()
    })

    // Nothing is awaited: the response is the subscription, and the client ends it by closing the socket.
  })
}
