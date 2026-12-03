import { request } from './http.ts'

/**
 * The agent's shell runs: what a conversation's bash calls are doing, and a socket that shows one of them.
 *
 * The contract is `docs/terminals.md` and `apps/backend/src/routes/agent-runs.ts`. Bytes arrive as binary frames and are
 * never decoded here — the emulator renders them — and text frames are the control messages below.
 *
 * There is no write and no resize in this module on purpose: v1 is a viewer. The program's terminal is fixed at 120×32
 * by the backend, so the tab scales or scrolls rather than telling the agent's program how wide it is.
 */

export type AgentRunStatus = 'running' | 'done' | 'failed'

/** Which conversation a run belongs to: the open one, or a sub agent's child conversation behind a delegation. */
export type AgentRunScope = 'main' | 'subagent'

export interface AgentRun {
  readonly id: string
  readonly conversationId: number
  readonly kind: 'foreground' | 'background'
  readonly label: string
  readonly command: string
  readonly status: AgentRunStatus
  /**
   * The list adds these three; the `ready` frame carries the run alone, so a viewer that only needs its size does not
   * depend on a delegation lookup it will never show.
   */
  readonly scope?: AgentRunScope
  /** The sub agent whose delegation owns the child conversation, or null for the conversation's own runs. */
  readonly subagentName?: string | null
  readonly delegationId?: string | null
  readonly startedAt: string
  readonly endedAt: string | null
  readonly exitCode: number | null
  readonly error: string | null
  readonly durationMs: number | null
  readonly cols: number
  readonly rows: number
  readonly bytes: number
}

/** Frames the server sends as text. Output arrives beside them as binary frames. */
export type AgentRunFrame =
  | { readonly type: 'ready'; readonly run: AgentRun }
  | {
    readonly type: 'exit'
    readonly code: number | null
    readonly durationMs: number | null
    readonly bytes: number
    readonly error: string | null
  }
  /** The viewer fell behind and output was dropped: reattach, and the replay starts from the same screen. */
  | { readonly type: 'lagged' }
  | { readonly type: 'error'; readonly code: string; readonly message: string }

/** `4404` means this run is gone: it was never this backend's, or the process restarted. */
export const CLOSE_UNKNOWN_RUN = 4404

/** The run a tool call publishes under: the backend names it after the call, so a row can open its own run. */
export const runIdOfCall = (callId: string): string => `call-${callId}`

const root = (threadId: string): string => `/threads/${encodeURIComponent(threadId)}/agent-runs`

export const listAgentRuns = async (threadId: string): Promise<AgentRun[]> =>
  (await request<{ runs: AgentRun[] }>(root(threadId))).runs

export interface AgentRunExit {
  readonly code: number | null
  readonly durationMs: number | null
  readonly bytes: number
  readonly error: string | null
}

export interface AgentRunHandlers {
  /** The run as the backend has it now, before any output. */
  readonly onReady: (run: AgentRun) => void
  /** PTY bytes, exactly as the program wrote them. */
  readonly onOutput: (bytes: Uint8Array) => void
  readonly onExit: (exit: AgentRunExit) => void
  /** Output was dropped while this client was behind: reattach to replay from the ring. */
  readonly onLagged: () => void
  readonly onError: (failure: { readonly code: string; readonly message: string }) => void
  readonly onClosed: (event: CloseEvent) => void
}

/** A viewer, so the only thing it can do to the socket is stop reading it. */
export interface AgentRunAttachment {
  readonly close: () => void
}

const socketUrl = (path: string): string => {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'

  return `${scheme}://${window.location.host}${path}`
}

const asRun = (candidate: unknown): AgentRun | undefined => {
  if (typeof candidate !== 'object' || candidate === null) return undefined

  const run = candidate as Partial<AgentRun>
  if (typeof run.id !== 'string' || typeof run.label !== 'string' || typeof run.command !== 'string') return undefined

  return run as AgentRun
}

/** A frame this client does not understand is dropped rather than thrown: the socket outlives one bad message. */
const parseServerFrame = (text: string): AgentRunFrame | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }

  if (typeof parsed !== 'object' || parsed === null) return undefined

  const candidate = parsed as { type?: unknown; run?: unknown; message?: unknown; code?: unknown }
  if (candidate.type === 'ready') {
    const run = asRun(candidate.run)

    return run === undefined ? undefined : { type: 'ready', run }
  }
  if (candidate.type === 'lagged') return { type: 'lagged' }
  if (candidate.type === 'exit') {
    const frame = parsed as { code?: unknown; durationMs?: unknown; bytes?: unknown; error?: unknown }

    return {
      type: 'exit',
      code: typeof frame.code === 'number' ? frame.code : null,
      durationMs: typeof frame.durationMs === 'number' ? frame.durationMs : null,
      bytes: typeof frame.bytes === 'number' ? frame.bytes : 0,
      error: typeof frame.error === 'string' ? frame.error : null,
    }
  }
  if (candidate.type === 'error' && typeof candidate.message === 'string') {
    return {
      type: 'error',
      code: typeof candidate.code === 'string' ? candidate.code : 'RUN_ERROR',
      message: candidate.message,
    }
  }

  return undefined
}

/**
 * Opens the socket and reports what arrives on it. The first `ready` frame carries the run, and the backend replays the
 * output produced so far as one binary frame, which this hands over like any other.
 */
export const attachAgentRun = (
  threadId: string,
  runId: string,
  handlers: AgentRunHandlers,
): AgentRunAttachment => {
  const socket = new WebSocket(socketUrl(`${root(threadId)}/${encodeURIComponent(runId)}/live`))
  socket.binaryType = 'arraybuffer'

  socket.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (typeof event.data === 'string') {
      const frame = parseServerFrame(event.data)
      if (frame === undefined) return
      if (frame.type === 'ready') handlers.onReady(frame.run)
      else if (frame.type === 'exit') handlers.onExit(frame)
      else if (frame.type === 'lagged') handlers.onLagged()
      else handlers.onError({ code: frame.code, message: frame.message })

      return
    }

    if (event.data instanceof ArrayBuffer) handlers.onOutput(new Uint8Array(event.data))
  })

  socket.addEventListener('close', (event) => handlers.onClosed(event))

  return {
    close: () => socket.close(),
  }
}
