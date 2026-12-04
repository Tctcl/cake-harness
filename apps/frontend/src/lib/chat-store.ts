import type {
  ChatContext,
  ChatDelegation,
  ChatLive,
  ChatLiveTool,
  ChatMessage,
  ChatRun,
  ChatStopReason,
  ChatTodoList,
  ChatToolCall,
  ChatUpdate,
  ChatUsage,
} from './chat-api.ts'
import { readMessages, resumeThread, sendMessage, stopThread, streamPath } from './chat-api.ts'
import { HttpError } from './http.ts'

/** The server-sent event a thread's stream carries each frame in; it must match `frame('update', …)` in the backend. */
export const STREAM_EVENT = 'update'

/**
 * The event an idle stream sends instead of a comment: an `EventSource` cannot see comments, so a named frame is what
 * lets the pane tell a live socket that has nothing to say from one that died. It must match `frame('ping', …)`.
 */
export const PING_EVENT = 'ping'

/** The first wait before a dropped stream is opened again, doubled per attempt up to the cap. */
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30_000

/**
 * How long a connected stream may say nothing before the pane stops trusting it. The backend pings every 15 s, so this
 * is three missed pings: a tab restored from the background may hold a socket that died without ever reporting it.
 */
const STALE_STREAM_MS = 45_000

/** Whether an optimistic line is still on its way to the backend, or gave up and offers a retry. */
export type PendingState = 'sending' | 'failed'

/** A line the user typed that the transcript does not carry yet. It is shown until its own entry arrives. */
export interface PendingInput {
  /** Negative and unique per pane, so it can key a list beside real entries without ever colliding with one. */
  readonly localId: number
  readonly text: string
  readonly state: PendingState
  /**
   * The newest stored entry when this line was sent, so a line that failed stays where it was typed instead of sinking to
   * the bottom of the transcript. Null when nothing was stored yet, and it never moves: a retry keeps the same row.
   */
  readonly afterId: number | null
}

/** `connecting` until the first frame, `live` while the stream delivers, `error` while it is reconnecting. */
export type StreamStatus = 'connecting' | 'live' | 'error'

export interface ThreadSnapshot {
  /** Current server title, or undefined until a stream frame supplies it. */
  readonly title: string | null | undefined
  /** Oldest first, ordered by entry id. */
  readonly messages: readonly ChatMessage[]
  readonly pending: readonly PendingInput[]
  /** The cursor for the page above these lines, or null once the start of the conversation is loaded. */
  readonly nextCursor: string | null
  readonly status: StreamStatus
  /**
   * Epoch milliseconds on this browser's clock when the newest frame or ping arrived, or null before the first one. Frames
   * carry the server's own `emittedAt` too, but elapsed time has to be measured on one clock, so receipts are used.
   */
  readonly lastFrameAt: number | null
  /** When each live tool slot was first seen working, by call id, so a running call can show how long it has been running. */
  readonly toolStartedAt: Readonly<Record<string, number>>
  readonly loadingOlder: boolean
  readonly error: string | null
  /** The backend's stable code for `error`, so the pane can offer the fix for a refusal it recognises. */
  readonly errorCode: string | null
  /** Tool calls of the run, newest last; the pane renders them between the lines. */
  readonly tools: readonly ChatToolCall[]
  /** The model the newest answer ran with, or null until the agent has answered once. */
  readonly run: ChatRun | null
  readonly usage: ChatUsage
  /** The request the newest answer was given, so the info panel can report the size of the context as it is now. */
  readonly context: ChatContext | null
  /** What the conversation is doing right now: streaming reasoning and text, running tools, or why a run died. */
  readonly live: ChatLive
  /**
   * When the run in flight started, as this client saw it, or null when nothing is running. A tool that prints nothing
   * commits nothing, so no frame arrives while it works; the clock this drives is what tells the reader the run is alive.
   */
  readonly runStartedAt: number | null
  /** Compact child conversations started by this thread, in the server's start order. */
  readonly delegations: readonly ChatDelegation[]
  /** The conversation's task list, as the newest frame carried it: status and evidence, no check output. */
  readonly todos: ChatTodoList
  /** Why the conversation is not moving, or null while a run is working: what the banner above the composer says. */
  readonly stop: ChatStopReason | null
}

const NO_USAGE: ChatUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }
const NO_LIVE: ChatLive = { blocks: [], tools: [], turns: 0, compacting: 0, failure: null }
const NO_TODOS: ChatTodoList = { items: [], done: 0, total: 0, failingChecks: 0 }

/**
 * Whether the live state says a run is in flight: a partial answer, a tool round, a compaction, or a run that exists.
 * An optimistic line is not a run on its own, but it does mean one is expected, which is why the snapshot's clock counts
 * it too.
 */
export const liveIsActive = (live: ChatLive): boolean =>
  live.blocks.length > 0 ||
  live.tools.some((tool) => tool.status !== 'done') ||
  live.turns > 0 ||
  live.compacting > 0

/** One open stream and its reconnect state. Kept apart from the snapshot, which is only ever what a frame said. */
interface Connection {
  readonly source: EventSource
  /** Consecutive failed connections: drives the backoff, and is reset by a successful open. */
  readonly attempt: number
}

interface ThreadEntry {
  snapshot: ThreadSnapshot
  readonly listeners: Set<() => void>
  /** The open stream, or undefined while a reconnect is pending (or after the last one gave up). */
  connection: Connection | undefined
  /** The pending reconnect, so opening the thread by hand does not race the timer into a second stream. */
  retry: ReturnType<typeof setTimeout> | undefined
  /** The attempt the next reconnect counts as, so the backoff survives the wait between streams. */
  attempt: number
  /** A newest-page read is in flight. Frames keep arriving, so a second read would only repeat the first. */
  reloading: boolean
  /** Whether this thread's stream ever opened: a first open loads history by itself, a later one has to catch up. */
  opened: boolean
}

const EMPTY: ThreadSnapshot = {
  title: undefined,
  messages: [],
  pending: [],
  nextCursor: null,
  status: 'connecting',
  lastFrameAt: null,
  toolStartedAt: {},
  loadingOlder: false,
  error: null,
  errorCode: null,
  tools: [],
  run: null,
  usage: NO_USAGE,
  context: null,
  live: NO_LIVE,
  runStartedAt: null,
  delegations: [],
  todos: NO_TODOS,
  stop: null,
}

/**
 * Thread state lives here, not in a component, because a run outlives the pane that started it: switching to another
 * conversation unmounts the chat but must not drop the stream or the lines already received.
 */
const threads = new Map<string, ThreadEntry>()
const titleListeners = new Set<(threadId: string, title: string | null) => void>()

let nextLocalId = 1

function entryOf(threadId: string): ThreadEntry {
  const existing = threads.get(threadId)
  if (existing !== undefined) return existing

  const created: ThreadEntry = {
    snapshot: EMPTY,
    listeners: new Set(),
    connection: undefined,
    retry: undefined,
    attempt: 0,
    reloading: false,
    opened: false,
  }
  threads.set(threadId, created)

  return created
}

function update(threadId: string, change: (snapshot: ThreadSnapshot) => ThreadSnapshot): void {
  const entry = entryOf(threadId)
  const next = change(entry.snapshot)
  if (next === entry.snapshot) return

  entry.snapshot = next
  for (const listener of entry.listeners) listener()
}

/** The current snapshot, identical by reference until something changes; `useSyncExternalStore` relies on that. */
export function snapshotOf(threadId: string | null): ThreadSnapshot {
  if (threadId === null) return EMPTY

  return entryOf(threadId).snapshot
}

export function subscribeToThread(threadId: string, listener: () => void): () => void {
  const entry = entryOf(threadId)
  entry.listeners.add(listener)

  return () => {
    entry.listeners.delete(listener)
  }
}

/** Titles belong to the sidebar rather than one pane, so every open stream reports them to the shell. */
export function subscribeToTitles(listener: (threadId: string, title: string | null) => void): () => void {
  titleListeners.add(listener)

  return () => {
    titleListeners.delete(listener)
  }
}

/**
 * Fold a window of lines into what is already on screen. Durable streams the newest entries while older pages are read
 * by hand, so both directions meet here: a line wins over an older copy of the same id (a partial answer grows into the
 * final one), and anything the window does not carry survives.
 */
export function mergeMessages(
  current: readonly ChatMessage[],
  incoming: readonly ChatMessage[],
): ChatMessage[] {
  const merged = new Map<number, ChatMessage>()
  for (const message of [...current, ...incoming]) merged.set(message.id, message)

  return [...merged.values()].sort((left, right) => left.id - right.id)
}

/** Tool calls outlive the stream window just like their chat lines; a newer result replaces the same call id. */
export function mergeTools(
  current: readonly ChatToolCall[],
  incoming: readonly ChatToolCall[],
): ChatToolCall[] {
  const merged = new Map<string, ChatToolCall>()
  for (const call of current) merged.set(call.id, call)
  for (const call of incoming) {
    const known = merged.get(call.id)
    // A frame whose window lost the calling entry knows only the result: keep the arguments and turn seen earlier.
    merged.set(
      call.id,
      known !== undefined && call.arguments === null
        ? { ...call, arguments: known.arguments, entryId: known.entryId }
        : call,
    )
  }

  return [...merged.values()].sort((left, right) => left.entryId - right.entryId)
}

/** Drops one optimistic line once the stream carries the entry the backend actually stored for it. */
function reconcilePending(pending: readonly PendingInput[], incoming: readonly ChatMessage[]): PendingInput[] {
  if (pending.length === 0) return [...pending]

  const unmatched = [...pending]
  for (const message of incoming) {
    if (message.role !== 'user') continue

    const index = unmatched.findIndex((item) => item.text === message.text)
    if (index !== -1) unmatched.splice(index, 1)
  }

  return unmatched.length === pending.length ? [...pending] : unmatched
}

/**
 * The newest page, replacing the window it covers. Older pages the reader loaded stay, lines the window carries win
 * over the copy on screen, and a line above the window came from a frame and is newer than the read, so it stays too.
 */
export function replaceNewestWindow(
  current: readonly ChatMessage[],
  incoming: readonly ChatMessage[],
): ChatMessage[] {
  if (incoming.length === 0) return [...current]

  const oldest = incoming[0]?.id ?? 0
  const window = new Set(incoming.map((message) => message.id))
  const kept = current.filter((message) => message.id < oldest || !window.has(message.id))

  return [...kept, ...incoming].sort((left, right) => left.id - right.id)
}

/** When each live slot started working: a slot that is done keeps no clock, and one that left the round is forgotten. */
function toolStarts(
  current: Readonly<Record<string, number>>,
  tools: readonly ChatLiveTool[],
  now: number,
): Readonly<Record<string, number>> {
  const next: Record<string, number> = {}
  for (const tool of tools) {
    if (tool.status === 'done') continue
    next[tool.id] = current[tool.id] ?? now
  }

  return next
}

/**
 * Wait before opening a dropped stream again: exponential in the attempts so far, capped, and shortened by up to a
 * quarter so a crowd of tabs does not come back in step. The jitter never lengthens a wait, so the cap stays a cap.
 */
function backoffMs(attempt: number): number {
  const capped = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt)

  return Math.round(capped * (1 - Math.random() * 0.25))
}

function markStatus(threadId: string, status: StreamStatus): void {
  update(threadId, (snapshot) => (snapshot.status === status ? snapshot : { ...snapshot, status }))
}

function closeStream(threadId: string): void {
  const entry = entryOf(threadId)
  const connection = entry.connection
  entry.connection = undefined
  connection?.source.close()
}

/**
 * Re-read the newest page, which arrives oldest line first. History, not the socket, is what the reader can trust after
 * a gap, so the window is replaced rather than folded in; older pages stay where they are and nothing is duplicated,
 * because ids are the merge key.
 */
async function reloadNewest(threadId: string): Promise<void> {
  const entry = entryOf(threadId)
  if (entry.reloading) return
  entry.reloading = true

  try {
    const page = await readMessages(threadId)
    const incoming = [...page.messages]
    update(threadId, (snapshot) => ({
      ...snapshot,
      messages: replaceNewestWindow(snapshot.messages, incoming),
      // A cursor the reader already paged past stays: a newer window does not move the page above it.
      nextCursor:
        (snapshot.messages[0]?.id ?? Number.POSITIVE_INFINITY) < (incoming[0]?.id ?? Number.POSITIVE_INFINITY)
          ? snapshot.nextCursor
          : page.nextCursor,
    }))
  } catch (failure) {
    update(threadId, (snapshot) => ({
      ...snapshot,
      error: failure instanceof Error ? failure.message : 'the transcript failed to load',
      errorCode: null,
    }))
  } finally {
    entry.reloading = false
  }
}

function scheduleReconnect(threadId: string, attempt: number): void {
  const entry = entryOf(threadId)
  entry.attempt = attempt + 1
  entry.retry = setTimeout(() => {
    entry.retry = undefined
    // Something else opened a stream in the meantime (a send, a page restored from the background): the timer is stale.
    if (entry.connection === undefined) connect(threadId, entry.attempt)
  }, backoffMs(attempt))
}

function connect(threadId: string, attempt: number): void {
  const entry = entryOf(threadId)
  if (entry.retry !== undefined) {
    clearTimeout(entry.retry)
    entry.retry = undefined
  }

  const catchingUp = entry.opened
  const source = new EventSource(streamPath(threadId))
  const connection: Connection = { source, attempt }
  entry.connection = connection
  const current = (): boolean => entry.connection === connection

  // A successful open is the one moment the transcript is known to be behind, so the newest page is read again. A first
  // open has no gap to close: `openThread` loads the newest page by itself.
  source.addEventListener('open', () => {
    if (!current()) return
    entry.opened = true
    entry.attempt = 0
    update(threadId, (snapshot) => ({ ...snapshot, status: 'live', lastFrameAt: Date.now() }))
    if (catchingUp) void reloadNewest(threadId)
  })

  // `update` is the event name `routes/threads.ts` writes. This listened for `messages`, which nothing sends, so
  // answers only ever appeared after a reload.
  source.addEventListener(STREAM_EVENT, (event) => {
    if (!current()) return
    const payload = JSON.parse((event as MessageEvent<string>).data) as ChatUpdate
    if (payload.title !== undefined) {
      for (const listener of titleListeners) listener(threadId, payload.title)
    }
    const now = Date.now()
    update(threadId, (snapshot) => {
      const live = payload.live ?? NO_LIVE
      const pending = reconcilePending(snapshot.pending, payload.messages)
      // The clock starts at the first sign of work and stops when the run and every line still on its way are gone, so
      // a run that is silent for minutes still reads as in progress. A line that already failed started no run, and
      // counting it would keep the clock ticking on an idle thread forever.
      const active = liveIsActive(live) || pending.some((item) => item.state === 'sending')

      return {
        ...snapshot,
        title: payload.title,
        messages: mergeMessages(snapshot.messages, payload.messages),
        pending,
        tools: mergeTools(snapshot.tools, payload.tools),
        run: payload.run,
        usage: payload.usage,
        context: payload.context ?? null,
        live,
        toolStartedAt: toolStarts(snapshot.toolStartedAt, live.tools, now),
        runStartedAt: active ? (snapshot.runStartedAt ?? Date.now()) : null,
        delegations: payload.delegations ?? [],
        todos: payload.todos ?? NO_TODOS,
        stop: payload.stop ?? null,
        status: 'live',
        lastFrameAt: now,
        error: null,
        errorCode: null,
      }
    })
  })

  // An idle stream sends this instead of a comment so the pane can tell silence from a dead socket.
  source.addEventListener(PING_EVENT, () => {
    if (!current()) return
    update(threadId, (snapshot) => ({ ...snapshot, lastFrameAt: Date.now() }))
  })

  source.addEventListener('error', () => {
    if (!current()) return
    // The browser only retries a dropped socket on its own: a non-200 answer (a backend restarting, a proxy in front of
    // it) ends the stream for good. Closing here makes both cases one, and the schedule below covers both.
    closeStream(threadId)
    markStatus(threadId, 'error')
    scheduleReconnect(threadId, connection.attempt)
  })
}

let listening = false

/** One set of wake-up listeners for the whole store: a hidden tab's socket can die without ever reporting an error. */
function listenForWakeups(): void {
  if (listening || typeof document === 'undefined') return
  listening = true

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeAll()
  })
  // A page restored from the back/forward cache kept its state and lost its socket, with no error event at all.
  window.addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) resumeAll()
  })
  window.addEventListener('online', () => {
    resumeAll()
  })
}

function resumeAll(): void {
  for (const threadId of threads.keys()) resume(threadId)
}

/**
 * Come back to a thread after the tab was hidden, frozen, restored or offline: reconnect when the stream is gone or has
 * said nothing for three pings, then re-read the newest page so the transcript is authoritative again.
 */
function resume(threadId: string): void {
  const entry = entryOf(threadId)
  const lastFrameAt = entry.snapshot.lastFrameAt
  const stale = lastFrameAt === null || Date.now() - lastFrameAt > STALE_STREAM_MS

  if (entry.connection === undefined) {
    connect(threadId, entry.attempt)
  } else if (stale) {
    closeStream(threadId)
    markStatus(threadId, 'error')
    connect(threadId, entry.attempt)
  }

  void reloadNewest(threadId)
}

/** Keep a stream open for this thread without reading anything: a send only has to make sure frames will come back. */
function ensureStream(threadId: string): void {
  const entry = entryOf(threadId)
  if (entry.connection !== undefined) return

  connect(threadId, entry.attempt)
}

/** Read the newest page and keep the stream open, once per thread. Safe to call on every selection. */
export function openThread(threadId: string): void {
  const entry = entryOf(threadId)
  listenForWakeups()
  ensureStream(threadId)

  if (entry.snapshot.messages.length > 0 || entry.reloading) return

  void reloadNewest(threadId)
}

/** One page further into the past, for the scroll position the pane is about to preserve. */
export function loadOlder(threadId: string): void {
  const { snapshot } = entryOf(threadId)
  const cursor = snapshot.nextCursor
  if (cursor === null || snapshot.loadingOlder) return

  update(threadId, (current) => ({ ...current, loadingOlder: true }))
  void readMessages(threadId, cursor).then(
    (page) => {
      update(threadId, (current) => ({
        ...current,
        messages: mergeMessages(current.messages, page.messages),
        nextCursor: page.nextCursor,
        loadingOlder: false,
      }))
    },
    (failure: unknown) => {
      update(threadId, (current) => ({
        ...current,
        loadingOlder: false,
        error: failure instanceof Error ? failure.message : 'older messages failed to load',
        errorCode: null,
      }))
    },
  )
}

/** How a line is sent: the only option so far is the one-turn budget override the refusal banner offers. */
export interface SendOptions {
  readonly budgetOverride?: boolean
}

function deliver(threadId: string, localId: number, text: string, options: SendOptions = {}): void {
  update(threadId, (snapshot) => ({
    ...snapshot,
    pending: snapshot.pending.map((item) =>
      item.localId === localId ? { ...item, state: 'sending' } : item,
    ),
    error: null,
    errorCode: null,
  }))

  void sendMessage(threadId, text, options).then(
    () => undefined,
    (failure: unknown) => {
      update(threadId, (snapshot) => {
        const pending = snapshot.pending.map((item): PendingInput =>
          item.localId === localId ? { ...item, state: 'failed' } : item,
        )

        return {
          ...snapshot,
          pending,
          // A failed line never became a run, so the clock stops unless something else is still working.
          runStartedAt: liveIsActive(snapshot.live) ? snapshot.runStartedAt : null,
          error: failure instanceof Error ? failure.message : 'the message failed to send',
          errorCode: failure instanceof HttpError ? (failure.code ?? null) : null,
        }
      })
    },
  )
}

/** Show the line at once and hand it over; the answer comes back through the stream, not this call. */
export function send(threadId: string, text: string, options: SendOptions = {}): void {
  const localId = nextLocalId
  nextLocalId += 1

  update(threadId, (snapshot) => ({
    ...snapshot,
    pending: [
      ...snapshot.pending,
      { localId, text, state: 'sending', afterId: snapshot.messages.at(-1)?.id ?? null },
    ],
    // A run is expected from here on: the clock starts now rather than at the first frame, which a silent tool may not
    // produce for minutes.
    runStartedAt: snapshot.runStartedAt ?? Date.now(),
    error: null,
    errorCode: null,
  }))
  ensureStream(threadId)
  deliver(threadId, localId, text, options)
}

/**
 * Send a line that failed again, reusing the same optimistic row so the pane does not grow duplicates. A retry after a
 * budget refusal passes `budgetOverride`, which is what makes the banner's "send this one anyway" a single turn.
 */
export function retry(threadId: string, localId: number, options: SendOptions = {}): void {
  const pending = entryOf(threadId).snapshot.pending.find((item) => item.localId === localId)
  if (pending === undefined || pending.state !== 'failed') return

  deliver(threadId, localId, pending.text, options)
}

/**
 * Continue the conversation without typing: the model answers what the stopped, interrupted or failed run left. The
 * banner's action; the stream is what shows the run started, and a refusal (it is still going) is reported like any
 * other failure.
 */
export function resumeRun(threadId: string): void {
  update(threadId, (snapshot) => ({ ...snapshot, error: null, errorCode: null }))
  ensureStream(threadId)
  void resumeThread(threadId).then(
    () => undefined,
    (failure: unknown) => {
      update(threadId, (snapshot) => ({
        ...snapshot,
        error: failure instanceof Error ? failure.message : 'the run could not be resumed',
        errorCode: failure instanceof HttpError ? (failure.code ?? null) : null,
      }))
    },
  )
}

/**
 * Ask the backend to stop the run in flight. The button that calls this does not wait for the answer: the stream is what
 * says the run ended, and a refusal is reported where every other failure is.
 */
export function stop(threadId: string): void {
  void stopThread(threadId).then(
    () => undefined,
    (failure: unknown) => {
      update(threadId, (snapshot) => ({
        ...snapshot,
        error: failure instanceof Error ? failure.message : 'the agent could not be stopped',
        errorCode: failure instanceof HttpError ? (failure.code ?? null) : null,
      }))
    },
  )
}

/** Test seam: drops every thread, its stream and its pending reconnect, so one test cannot see another's state. */
export function resetThreads(): void {
  for (const entry of threads.values()) {
    if (entry.retry !== undefined) clearTimeout(entry.retry)
    entry.connection?.source.close()
  }
  threads.clear()
  nextLocalId = 1
}

/** Refusals whose fix is in the workspace manager: no usable key, or a model the workspace does not allow. */
export const KEY_PROBLEMS: ReadonlySet<string> = new Set(['AGENT_NO_KEY', 'AGENT_MODEL_NOT_ALLOWED'])
