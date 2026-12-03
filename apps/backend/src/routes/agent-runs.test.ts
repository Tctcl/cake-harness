import websocket from '@fastify/websocket'
import fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'

import type { Agent } from '../agent.js'
import { AppError } from '../errors.js'
import { registerErrorHandling } from '../error-handler.js'
import { ShellRuns, agentRunViewOf } from '../shells/runs.js'
import type { AgentRunView, ShellRunSink } from '../shells/runs.js'
import { agentRunRoutes, streamAgentRun } from './agent-runs.js'
import type { AgentRunSocket } from './agent-runs.js'

const THREAD_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'
const OTHER_THREAD_ID = '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80'
const CONVERSATION_ID = 41
const CHILD_CONVERSATION_ID = 42

interface Harness {
  readonly server: ReturnType<typeof fastify>
  readonly runs: ShellRuns
  readonly attached: string[]
  /** Moves the registry's clock on, so two runs started in the same millisecond still have an order. */
  tick(): void
  close(): Promise<void>
}

/**
 * Only the two methods the routes ask for, over a real registry: a fake `Agent` would let the list disagree with what a
 * run actually publishes, which is the one thing this suite is about.
 */
const agentOf = (runs: ShellRuns, attached: string[]): Pick<Agent, 'agentRuns' | 'attachAgentRun'> => ({
  async agentRuns(threadId) {
    if (threadId === OTHER_THREAD_ID) throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
    // The parent's own runs, plus the child conversation's, labelled by the delegation that owns it.
    const owners = new Map([[CHILD_CONVERSATION_ID, { id: 'delegation-1', subagentName: 'Reviewer' }]])

    return runs
      .list([CONVERSATION_ID, CHILD_CONVERSATION_ID])
      .map((run): AgentRunView => agentRunViewOf(run, owners.get(run.conversationId)))
  },

  async attachAgentRun(threadId, runId, sink: ShellRunSink) {
    if (threadId === OTHER_THREAD_ID) throw new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })
    const view = runs.view(runId)
    // A run of a conversation this thread cannot see is a miss rather than a redirect.
    if (view === undefined || (view.conversationId !== CONVERSATION_ID && view.conversationId !== CHILD_CONVERSATION_ID)) {
      return undefined
    }
    attached.push(runId)

    return runs.attach(runId, sink)
  },
})

const harnessOf = async (): Promise<Harness> => {
  const server = fastify()
  registerErrorHandling(server, { exposeDetails: true, sendIndex: undefined })
  let clock = 1000
  const runs = new ShellRuns({ now: () => clock })
  const attached: string[] = []
  await server.register(agentRunRoutes, { agent: agentOf(runs, attached) })
  await server.ready()

  return {
    server,
    runs,
    attached,
    tick: () => {
      clock += 10
    },
    close: async () => {
      await server.close()
    },
  }
}

const startRun = (runs: ShellRuns, id = 'call-1', conversationId = CONVERSATION_ID) =>
  runs.start({ id, conversationId, kind: 'foreground', command: 'make build', cols: 120, rows: 32 })

describe('the agent run list', () => {
  it('answers the conversation’s runs, newest first', async () => {
    const harness = await harnessOf()
    try {
      startRun(harness.runs, 'call-1')
      harness.tick()
      startRun(harness.runs, 'call-2')

      const response = await harness.server.inject({ method: 'GET', url: `/threads/${THREAD_ID}/agent-runs` })

      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject({
        runs: [
          { id: 'call-2', scope: 'main', subagentName: null, delegationId: null },
          { id: 'call-1', scope: 'main', subagentName: null, delegationId: null },
        ],
      })
    } finally {
      await harness.close()
    }
  })

  it('lists a sub agent’s run under the parent thread, labelled by the sub agent', async () => {
    const harness = await harnessOf()
    try {
      startRun(harness.runs, 'call-child', CHILD_CONVERSATION_ID)

      const response = await harness.server.inject({ method: 'GET', url: `/threads/${THREAD_ID}/agent-runs` })

      expect(response.json()).toMatchObject({
        runs: [{ id: 'call-child', scope: 'subagent', subagentName: 'Reviewer', delegationId: 'delegation-1' }],
      })
    } finally {
      await harness.close()
    }
  })

  it('answers 404 for a thread this user does not have', async () => {
    const harness = await harnessOf()
    try {
      const response = await harness.server.inject({ method: 'GET', url: `/threads/${OTHER_THREAD_ID}/agent-runs` })

      expect(response.statusCode).toBe(404)
      expect(response.json()).toMatchObject({ error: { code: 'THREAD_NOT_FOUND' } })
    } finally {
      await harness.close()
    }
  })

  it('answers 400 for a thread id that is not a uuid', async () => {
    const harness = await harnessOf()
    try {
      const response = await harness.server.inject({ method: 'GET', url: '/threads/not-a-thread/agent-runs' })

      expect(response.statusCode).toBe(400)
    } finally {
      await harness.close()
    }
  })
})

/** A socket that records what the pump sends, in the order it sent it. */
interface FakeSocket extends AgentRunSocket {
  readonly text: string[]
  readonly binary: string[]
  readonly closes: { readonly code: number; readonly reason: string }[]
  bytes: number
  bufferedValue: number
  readonly closeListeners: (() => void)[]
}

const socketOf = (): FakeSocket => {
  const text: string[] = []
  const binary: string[] = []
  const closes: { code: number; reason: string }[] = []
  const closeListeners: (() => void)[] = []
  const socket: FakeSocket = {
    text,
    binary,
    closes,
    bytes: 0,
    bufferedValue: 0,
    closeListeners,
    isOpen: () => true,
    buffered: () => socket.bufferedValue,
    sendText: (frame) => text.push(frame),
    sendBinary: (chunk) => binary.push(chunk.toString('utf8')),
    close: (code, reason) => closes.push({ code, reason }),
    onClose: (listener) => closeListeners.push(listener),
  }

  return socket
}

const parsed = (socket: FakeSocket) => socket.text.map((frame) => JSON.parse(frame) as { type: string; run?: { id: string } })

describe('the agent run socket', () => {
  it('sends ready, the replay, then live bytes, then the exit', async () => {
    const runs = new ShellRuns()
    const handle = startRun(runs)
    handle.output(new TextEncoder().encode('early '))
    const socket = socketOf()

    await streamAgentRun(socket, async (sink) => runs.attach('call-1', sink))

    expect(parsed(socket).map((frame) => frame.type)).toEqual(['ready'])
    expect(parsed(socket)[0]?.run?.id).toBe('call-1')
    expect(socket.binary).toEqual(['early '])

    handle.output(new TextEncoder().encode('late'))
    handle.finish({ exitCode: 0 })

    expect(socket.binary).toEqual(['early ', 'late'])
    expect(parsed(socket).map((frame) => frame.type)).toEqual(['ready', 'exit'])
    expect(parsed(socket)[1]).toMatchObject({ code: 0, bytes: 10 })
    expect(socket.closes).toEqual([{ code: 1000, reason: 'the run has ended' }])
  })

  it('opens a finished run with its last screen and an exit frame', async () => {
    const runs = new ShellRuns()
    startRun(runs).finish({ exitCode: 2 })
    const socket = socketOf()

    await streamAgentRun(socket, async (sink) => runs.attach('call-1', sink))

    expect(parsed(socket).map((frame) => frame.type)).toEqual(['ready', 'exit'])
    expect(parsed(socket)[1]).toMatchObject({ code: 2 })
  })

  it('holds bytes that arrive while the run is being attached until the replay is out', async () => {
    const runs = new ShellRuns()
    const handle = startRun(runs)
    handle.output(new TextEncoder().encode('replay'))
    const socket = socketOf()

    const pumping = streamAgentRun(socket, async (sink) => {
      const attachment = runs.attach('call-1', sink)
      // The program is still writing: these bytes reach the sink before the pump has sent anything.
      handle.output(new TextEncoder().encode('-live'))

      return attachment
    })
    await pumping

    expect(socket.binary).toEqual(['replay', '-live'])
    expect(socket.text).toHaveLength(1)
  })

  it('tells a lagging viewer to reattach instead of queueing its output', async () => {
    const runs = new ShellRuns()
    const handle = startRun(runs)
    const socket = socketOf()
    await streamAgentRun(socket, async (sink) => runs.attach('call-1', sink))

    socket.bufferedValue = 2 * 1024 * 1024
    handle.output(new TextEncoder().encode('dropped'))
    handle.output(new TextEncoder().encode('dropped too'))

    expect(socket.binary).toEqual([])
    expect(parsed(socket).map((frame) => frame.type)).toEqual(['ready', 'lagged'])

    // Once the client has caught up, output resumes and the flag is cleared rather than sent twice.
    socket.bufferedValue = 0
    handle.output(new TextEncoder().encode('seen'))
    socket.bufferedValue = 2 * 1024 * 1024
    handle.output(new TextEncoder().encode('dropped again'))

    expect(socket.binary).toEqual(['seen'])
    expect(parsed(socket).map((frame) => frame.type)).toEqual(['ready', 'lagged', 'lagged'])
  })

  it('detaches when the socket closes, so a closed tab is not a subscriber forever', async () => {
    const runs = new ShellRuns()
    const handle = startRun(runs)
    const socket = socketOf()
    await streamAgentRun(socket, async (sink) => runs.attach('call-1', sink))

    for (const listener of socket.closeListeners) listener()
    handle.output(new TextEncoder().encode('after the close'))

    expect(socket.binary).toEqual([])
  })

  it('answers an error frame and the unknown code for a run this process does not have', async () => {
    const socket = socketOf()

    await streamAgentRun(socket, async () => undefined)

    expect(parsed(socket)).toEqual([{ type: 'error', code: 'RUN_NOT_FOUND', message: 'that run does not exist' }])
    expect(socket.closes).toEqual([{ code: 4404, reason: 'that run does not exist' }])
  })

  it('streams a sub agent’s run through the parent thread', async () => {
    const harness = await harnessOf()
    try {
      const handle = startRun(harness.runs, 'call-child', CHILD_CONVERSATION_ID)
      handle.output(new TextEncoder().encode('child output'))
      const socket = socketOf()

      // The agent's own attachment, so the run only streams if the parent thread may see the child conversation.
      await streamAgentRun(socket, async (sink) => await agentOf(harness.runs, []).attachAgentRun(THREAD_ID, 'call-child', sink))

      expect(parsed(socket)[0]?.run?.id).toBe('call-child')
      expect(socket.binary).toEqual(['child output'])
    } finally {
      await harness.close()
    }
  })

  it('is not attached for a run of a conversation the thread does not own', async () => {
    const harness = await harnessOf()
    try {
      startRun(harness.runs, 'call-elsewhere', 99)
      const agent = agentOf(harness.runs, harness.attached)

      expect(await agent.attachAgentRun(THREAD_ID, 'call-elsewhere', { emit: () => {}, ended: () => {} })).toBeUndefined()
      expect(await agent.attachAgentRun(THREAD_ID, 'call-1', { emit: () => {}, ended: () => {} })).toBeUndefined()
      expect(harness.attached).toEqual([])
    } finally {
      await harness.close()
    }
  })
})

describe('the run socket route', () => {
  it('streams a real socket, and ignores anything the client sends', async () => {
    const server = fastify()
    registerErrorHandling(server, { exposeDetails: true, sendIndex: undefined })
    // The plugin the process registers before its routes: the upgrade listener has to exist first.
    await server.register(websocket)
    const runs = new ShellRuns({ now: () => 1000 })
    const handle = startRun(runs)
    await server.register(agentRunRoutes, { agent: agentOf(runs, []) })
    await server.listen({ host: '127.0.0.1', port: 0 })
    const address = server.server.address()
    if (address === null || typeof address === 'string') throw new Error('the server did not listen on a port')

    const socket = new WebSocket(
      `ws://127.0.0.1:${String(address.port)}/threads/${THREAD_ID}/agent-runs/call-1/live`,
    )
    socket.binaryType = 'arraybuffer'
    const frames: string[] = []
    const bytes: string[] = []
    const ready = Promise.withResolvers<void>()
    socket.addEventListener('message', (event: MessageEvent) => {
      if (typeof event.data === 'string') {
        frames.push(event.data)
        if ((JSON.parse(event.data) as { type: string }).type === 'ready') ready.resolve()

        return
      }
      bytes.push(new TextDecoder().decode(event.data as ArrayBuffer))
    })
    await ready.promise

    // A viewer that tries to resize the agent's program: nothing in this route reads a frame from the client.
    socket.send(JSON.stringify({ type: 'resize', cols: 40, rows: 10 }))
    handle.output(new TextEncoder().encode('still streaming'))
    await vi.waitFor(() => {
      expect(bytes).toEqual(['still streaming'])
    })

    expect(runs.view('call-1')).toMatchObject({ cols: 120, rows: 32 })
    expect(frames.map((frame) => (JSON.parse(frame) as { type: string }).type)).toEqual(['ready'])

    socket.close()
    await server.close()
  })
})
