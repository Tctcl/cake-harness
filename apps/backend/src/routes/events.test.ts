import { request } from 'node:http'

import fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { cakeEvents } from '../events/bus.js'
import type { ChatThread } from '../threads/thread-repository.js'
import { eventRoutes } from './events.js'
import { projectRoutes } from './projects.js'
import { threadRoutes } from './threads.js'

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
const AGENT_ID = '5d4e3f6a-7b8c-4d0e-9f1a-2b3c4d5e6f70'
const PROJECT_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'

const thread: ChatThread = {
  id: THREAD_ID,
  title: null,
  titleSource: 'auto',
  autoTitleEntryId: null,
  agentId: AGENT_ID,
  durableConversationId: 7,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
  projectId: null,
  areaId: null,
  environmentId: null,
  archivedAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
}

/**
 * A server with the real route modules and a stubbed agent: the publish points are the subject, not the database behind
 * them. The modules are registered the way the app registers them, so the frames come out of the same route a client
 * reads.
 */
const serve = async (): Promise<FastifyInstance> => {
  const agent = {
    createThread: async () => thread,
    updateThread: async () => thread,
    projects: {
      update: async () => ({
        id: PROJECT_ID,
        position: 0,
        environmentId: null,
        name: 'Renamed',
        slug: 'renamed',
        folder: 'renamed',
        remoteUrl: null,
        defaultBranch: 'main',
        credentialId: null,
        approvalPolicy: { tools: {}, commands: [], outsideWorkspace: undefined },
        archivedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    },
  } as unknown as Agent
  const server = fastify()
  await server.register(eventRoutes)
  await server.register(threadRoutes, { agent })
  await server.register(projectRoutes, { agent })

  await server.listen({ host: '127.0.0.1', port: 0 })

  return server
}

const portOf = (server: FastifyInstance): number => {
  const address = server.server.address()
  if (address === null || typeof address === 'string') throw new Error('the test server has no port')

  return address.port
}

interface Stream {
  readonly chunks: string[]
  headers: Record<string, string | string[] | undefined>
  status: number | undefined
  close: () => void
  readonly opened: Promise<void>
  readonly text: () => string
}

/** Read `GET /events` the way a client's `EventSource` does: one keep-alive socket that only ever receives frames. */
const subscribe = (port: number): Stream => {
  const chunks: string[] = []
  let opened = (): void => undefined
  const reached = new Promise<void>((resolve) => {
    opened = resolve
  })

  const stream: Stream = {
    chunks,
    headers: {},
    status: undefined,
    close: () => undefined,
    opened: reached,
    text: () => chunks.join(''),
  }

  const call = request({ host: '127.0.0.1', port, path: '/events', headers: { accept: 'text/event-stream' } }, (response) => {
    stream.headers = response.headers
    stream.status = response.statusCode
    response.setEncoding('utf8')
    response.on('data', (chunk: string) => chunks.push(chunk))
    opened()
  })
  call.on('error', () => undefined)
  call.end()
  stream.close = () => call.destroy()

  return stream
}

const waitFor = async (condition: () => boolean, timeoutMs = 5000): Promise<void> => {
  const startedAt = Date.now()
  while (!condition()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('the condition did not become true in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('GET /events', () => {
  it('streams what the bus publishes, with the headers a proxy needs to leave it alone', async () => {
    const server = await serve()
    const stream = subscribe(portOf(server))
    try {
      await stream.opened
      expect(stream.status).toBe(200)
      expect(stream.headers['content-type']).toBe('text/event-stream; charset=utf-8')
      expect(stream.headers['cache-control']).toBe('no-cache, no-transform')
      expect(stream.headers['x-accel-buffering']).toBe('no')
      expect(cakeEvents.size).toBe(1)

      cakeEvents.publish({ type: 'threads' })
      await waitFor(() => stream.text().includes('event: threads\n'))

      cakeEvents.publish({ type: 'projects' })
      await waitFor(() => stream.text().includes('event: projects\n'))

      // The frame carries the event as its payload too, so a client can read either the name or the body.
      expect(stream.text()).toContain('data: {"type":"threads"}')
    } finally {
      stream.close()
      await server.close()
    }
  })

  it('lets go of its subscription when the client hangs up', async () => {
    const server = await serve()
    const stream = subscribe(portOf(server))
    try {
      await stream.opened
      expect(cakeEvents.size).toBe(1)

      stream.close()
      await waitFor(() => cakeEvents.size === 0)
    } finally {
      await server.close()
    }
  })

  it('says threads when a conversation is created through the API', async () => {
    const server = await serve()
    const stream = subscribe(portOf(server))
    try {
      await stream.opened

      const created = await server.inject({ method: 'POST', url: '/threads', payload: {} })

      expect(created.statusCode).toBe(201)
      await waitFor(() => stream.text().includes('data: {"type":"threads"}'))
    } finally {
      stream.close()
      await server.close()
    }
  })

  it('says projects when a project is edited through the API', async () => {
    const server = await serve()
    const stream = subscribe(portOf(server))
    try {
      await stream.opened

      const updated = await server.inject({
        method: 'PATCH',
        url: `/projects/${PROJECT_ID}`,
        payload: { name: 'Renamed' },
      })

      expect(updated.statusCode).toBe(200)
      await waitFor(() => stream.text().includes('data: {"type":"projects"}'))
    } finally {
      stream.close()
      await server.close()
    }
  })
})
