import { request } from 'node:http'

import fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { failedUpdate } from '../agent.js'
import type { Agent, StopWatch, ThreadUpdate } from '../agent.js'
import { threadRoutes } from './threads.js'

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'

/** One frame of the shape the route serializes; only what a frame needs to be large and countable. */
const updateOf = (index: number, text: string): ThreadUpdate => ({
  title: 'A thread',
  sequence: index,
  emittedAt: Date.now(),
  messages: [],
  tools: [],
  run: null,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
  context: null,
  live: { blocks: [{ type: 'text', text }], tools: [], turns: 1, compacting: 0, failure: null },
  delegations: [],
  todos: { items: [], done: 0, total: 0, failingChecks: 0 },
  stop: null,
})

/** A server that serves only the thread routes: the stream is the route under test, not the database behind it. */
const serve = async (watch: Agent['watch']): Promise<FastifyInstance> => {
  const server = fastify()
  await server.register(threadRoutes, { agent: { watch } as unknown as Agent })
  await server.listen({ host: '127.0.0.1', port: 0 })

  return server
}

const portOf = (server: FastifyInstance): number => {
  const address = server.server.address()
  if (address === null || typeof address === 'string') throw new Error('the test server has no port')

  return address.port
}

interface Subscriber {
  readonly chunks: string[]
  readonly destroy: () => void
  readonly closed: Promise<void>
}

/**
 * Open the stream and read it, or not: `reading: false` leaves the response paused, which is what a backgrounded phone
 * does — the frames pile up in the socket and nothing asks the server to slow down.
 */
const subscribe = (port: number, reading: boolean): Subscriber => {
  const chunks: string[] = []
  let destroy = (): void => undefined
  const closed = new Promise<void>((resolve) => {
    const call = request(
      {
        host: '127.0.0.1',
        port,
        path: `/threads/${THREAD_ID}/stream`,
        headers: { accept: 'text/event-stream' },
      },
      (response) => {
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          if (reading) chunks.push(chunk)
        })
        response.on('close', resolve)
        if (!reading) response.pause()
      },
    )
    call.on('error', () => undefined)
    call.end()
    destroy = () => {
      call.destroy()
    }
  })

  return { chunks, destroy: () => destroy(), closed }
}

const waitFor = async (condition: () => boolean, timeoutMs = 5000): Promise<void> => {
  const startedAt = Date.now()
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('the condition did not become true in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /threads/:threadId/stream', () => {
  it('keeps producing frames while a subscriber never reads, and detaches once when it leaves', async () => {
    const frameSize = 64 * 1024
    const total = 200
    const detach = vi.fn(async () => undefined) as unknown as StopWatch & { mock: { calls: unknown[] } }
    let emitted = 0
    const watch: Agent['watch'] = async (_threadId, onChange) => {
      onChange(updateOf(0, 'first'))
      // The run goes on whether or not anyone is listening; a socket that is not being read must not slow it down.
      void (async () => {
        for (let index = 1; index <= total; index += 1) {
          onChange(updateOf(index, 'x'.repeat(frameSize)))
          await new Promise((resolve) => setImmediate(resolve))
        }
        emitted = total
      })()

      return detach
    }
    const server = await serve(watch)
    const subscriber = subscribe(portOf(server), false)
    try {
      await waitFor(() => emitted === total)
      expect(detach.mock.calls).toHaveLength(0)

      subscriber.destroy()
      await waitFor(() => detach.mock.calls.length > 0)
      // One detach, not one per close event: the response and the request both report the socket going away.
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(detach.mock.calls).toHaveLength(1)
    } finally {
      await server.close()
    }
  })

  it('opens with a retry hint and a named update, and pings instead of relying on a comment', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] })
    const watch: Agent['watch'] = async (_threadId, onChange) => {
      onChange(updateOf(1, 'the window'))

      return async () => undefined
    }
    const server = await serve(watch)
    const subscriber = subscribe(portOf(server), true)
    try {
      await waitFor(() => subscriber.chunks.join('').includes('event: update'))
      const opening = subscriber.chunks.join('')
      expect(opening.startsWith('retry: 3000\n\n')).toBe(true)
      expect(JSON.parse(opening.split('data: ')[1]?.split('\n')[0] ?? '{}')).toMatchObject({ sequence: 1 })

      await vi.advanceTimersByTimeAsync(15_000)

      await waitFor(() => subscriber.chunks.join('').includes('event: ping'))
      expect(subscriber.chunks.join('')).toContain('event: ping\ndata: {"time":')
    } finally {
      subscriber.destroy()
      await server.close()
    }
  })

  it('ends the stream when the watcher reports the Session failed, after the frame that says so', async () => {
    let report!: () => void
    const ended = new Promise<void>((resolve) => {
      report = resolve
    })
    const detach = vi.fn(async () => undefined)
    const watch: Agent['watch'] = async (_threadId, onChange, onEnd) => {
      onChange(updateOf(1, 'the window'))
      // The failure is the last word: a run whose Session died cannot commit anything more, and the client reconnects.
      onChange(failedUpdate(updateOf(1, 'the window'), new Error('store: storage failed'), 2))
      onEnd?.()
      report()

      return detach
    }
    const server = await serve(watch)
    const subscriber = subscribe(portOf(server), true)
    try {
      await ended
      // The socket goes away, so the browser's EventSource reconnects on the Session the next request rebuilds.
      await subscriber.closed
      const body = subscriber.chunks.join('')
      expect(body).toContain('"detail":"store: storage failed"')
      await waitFor(() => detach.mock.calls.length > 0)
    } finally {
      subscriber.destroy()
      await server.close()
    }
  })

  it('does not leave a rejected detach unhandled', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    const watch: Agent['watch'] = async (_threadId, onChange) => {
      onChange(updateOf(1, 'the window'))

      return async () => {
        throw new Error('the conversation went away with the database')
      }
    }
    const server = await serve(watch)
    const subscriber = subscribe(portOf(server), true)
    try {
      await waitFor(() => subscriber.chunks.join('').includes('event: update'))
      subscriber.destroy()
      await subscriber.closed
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      await server.close()
    }
  })
})
