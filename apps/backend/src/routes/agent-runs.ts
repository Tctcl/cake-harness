import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { AppError } from '../errors.js'
import type { ShellRunAttachment, ShellRunSink, ShellRunView } from '../shells/runs.js'

/**
 * The agent's shell runs, as the agent terminal tab reads them: a list under the conversation, and a socket per run.
 *
 * The bytes are the pty's own, sent as binary frames and never decoded here — the emulator in the tab renders escape
 * sequences, and this process only forwards them. Everything in a text frame is a control message.
 *
 * One asymmetry is deliberate: the client sends nothing. v1 is a viewer, so a run's terminal is fixed at 120×32 and no
 * frame from the browser can change what the program sees.
 */

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const runParams = {
  type: 'object',
  properties: {
    threadId: { type: 'string', pattern: uuid },
    // A run id names the call or the job it belongs to, so it is not a uuid and must not be validated as one.
    runId: { type: 'string', minLength: 1, maxLength: 200 },
  },
  required: ['threadId', 'runId'],
  additionalProperties: false,
} as const

const threadParams = {
  type: 'object',
  properties: { threadId: { type: 'string', pattern: uuid } },
  required: ['threadId'],
  additionalProperties: false,
} as const

const runSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    conversationId: { type: 'integer' },
    kind: { type: 'string', enum: ['foreground', 'background'] },
    label: { type: 'string' },
    command: { type: 'string' },
    status: { type: 'string', enum: ['running', 'done', 'failed'] },
    startedAt: { type: 'string' },
    endedAt: { type: ['string', 'null'] },
    exitCode: { type: ['integer', 'null'] },
    error: { type: ['string', 'null'] },
    durationMs: { type: ['integer', 'null'] },
    cols: { type: 'integer' },
    rows: { type: 'integer' },
    bytes: { type: 'integer' },
    scope: { type: 'string', enum: ['main', 'subagent'] },
    subagentName: { type: ['string', 'null'] },
    delegationId: { type: ['string', 'null'] },
  },
  required: [
    'id',
    'conversationId',
    'kind',
    'label',
    'command',
    'status',
    'startedAt',
    'endedAt',
    'exitCode',
    'error',
    'durationMs',
    'cols',
    'rows',
    'bytes',
    'scope',
    'subagentName',
    'delegationId',
  ],
} as const

const runListSchema = {
  type: 'object',
  properties: { runs: { type: 'array', items: runSchema } },
  required: ['runs'],
} as const

/** The run socket's control frames. Output arrives beside them as binary frames. */
export type AgentRunFrame =
  | { readonly type: 'ready'; readonly run: ShellRunView }
  | {
    readonly type: 'exit'
    readonly code: number | null
    readonly durationMs: number | null
    readonly bytes: number
    readonly error: string | null
  }
  /** The viewer fell behind and bytes were dropped: reattach, and the ring replays from where the screen was. */
  | { readonly type: 'lagged' }
  | { readonly type: 'error'; readonly code: string; readonly message: string }

/** `4404` means this process has no such run: it finished and was forgotten, or the backend restarted. */
export const CLOSE_UNKNOWN_RUN = 4404

/** Past this much unsent output the viewer is lagging rather than watching, and replaying beats queueing. */
const LAG_BYTES = 1024 * 1024

/** What the pump needs of a socket. Six closures over `ws`, which is what lets the pump be tested without one. */
export interface AgentRunSocket {
  isOpen(): boolean
  /** Bytes the transport still holds for this client: the only backpressure signal a websocket gives. */
  buffered(): number
  sendText(text: string): void
  sendBinary(bytes: Buffer): void
  close(code: number, reason: string): void
  onClose(listener: () => void): void
}

const exitFrame = (run: ShellRunView): AgentRunFrame => ({
  type: 'exit',
  code: run.exitCode,
  durationMs: run.durationMs,
  bytes: run.bytes,
  error: run.error,
})

/**
 * The pump: `ready`, then the replay as one binary frame, then live bytes, then the exit.
 *
 * The run is attached through `open` rather than handed in already attached, so the sink the producer writes to is the
 * one created here: bytes that arrive while the socket is being set up are held rather than lost, and the client always
 * sees `ready` and the replay before the first live frame. A run that already finished answers all three at once, which
 * is how the tab opens the last screen of a command that ended before it was opened.
 */
export const streamAgentRun = async (
  socket: AgentRunSocket,
  open: (sink: ShellRunSink) => Promise<ShellRunAttachment | undefined>,
): Promise<void> => {
  let closed = false
  let live = false
  let lagged = false
  let finished: ShellRunView | undefined
  const held: Buffer[] = []

  const send = (frame: AgentRunFrame): void => {
    if (!closed && socket.isOpen()) socket.sendText(JSON.stringify(frame))
  }

  const sendBytes = (chunk: Buffer): void => {
    if (closed || !socket.isOpen()) return
    // The socket is what is bounded, not the producer: dropping and asking the client to reattach replays the ring,
    // while queueing here would grow the process with output nobody is reading.
    if (socket.buffered() > LAG_BYTES) {
      if (lagged) return
      lagged = true
      send({ type: 'lagged' })

      return
    }
    lagged = false
    socket.sendBinary(chunk)
  }

  const finish = (run: ShellRunView): void => {
    if (!live) {
      finished = run

      return
    }
    send(exitFrame(run))
    socket.close(1000, 'the run has ended')
  }

  socket.onClose(() => {
    closed = true
  })

  const attachment = await open({
    emit: (chunk) => {
      if (live) sendBytes(chunk)
      else held.push(chunk)
    },
    ended: finish,
  })

  if (attachment === undefined) {
    send({ type: 'error', code: 'RUN_NOT_FOUND', message: 'that run does not exist' })
    socket.close(CLOSE_UNKNOWN_RUN, 'that run does not exist')

    return
  }

  // The socket can close while the run is being attached: then nothing will read this run's bytes again.
  if (closed) {
    attachment.detach()

    return
  }
  socket.onClose(() => {
    attachment.detach()
  })

  const { run, replay } = attachment
  send({ type: 'ready', run })
  // After `ready` and before any live byte, so the emulator can be mounted sized and pre-filled.
  if (replay.length > 0 && socket.isOpen()) socket.sendBinary(replay)

  live = true
  for (const chunk of held) sendBytes(chunk)
  held.length = 0

  const ended = finished ?? (attachment.done ? run : undefined)
  if (ended !== undefined) {
    send(exitFrame(ended))
    socket.close(1000, 'the run has ended')
  }
}

export interface AgentRunRoutesOptions {
  readonly agent: Pick<Agent, 'agentRuns' | 'attachAgentRun'>
}

/**
 * Mounted under the thread because that is what authorizes a viewer: "may I see this conversation" is one rule, and the
 * environment a command ran in stays on this side of the boundary. A sub agent's run is listed and streamed here too,
 * through the delegation that owns the child conversation it ran in.
 */
export const agentRunRoutes: FastifyPluginAsync<AgentRunRoutesOptions> = async (server, options) => {
  server.get<{ Params: { threadId: string } }>(
    '/threads/:threadId/agent-runs',
    { schema: { params: threadParams, response: { 200: runListSchema } } },
    async (request) => ({ runs: await options.agent.agentRuns(request.params.threadId) }),
  )

  server.get<{ Params: { threadId: string; runId: string } }>(
    '/threads/:threadId/agent-runs/:runId/live',
    { websocket: true, schema: { params: runParams } },
    (socket, request) => {
      void streamAgentRun(
        {
          isOpen: () => socket.readyState === socket.OPEN,
          buffered: () => socket.bufferedAmount,
          sendText: (text) => socket.send(text),
          sendBinary: (bytes) => socket.send(bytes, { binary: true }),
          close: (code, reason) => socket.close(code, reason),
          onClose: (listener) => socket.on('close', listener),
        },
        async (sink) => await options.agent.attachAgentRun(request.params.threadId, request.params.runId, sink),
      ).catch((error: unknown) => {
        request.log.error({ err: error }, 'failed to stream an agent run')
        // Someone else's conversation, or one that is gone: the panel's own close code, so it stops retrying.
        if (error instanceof AppError && error.statusCode === 404) {
          socket.close(CLOSE_UNKNOWN_RUN, 'that conversation does not exist')

          return
        }
        socket.close(1011, 'the run could not be streamed')
      })
    },
  )
}
