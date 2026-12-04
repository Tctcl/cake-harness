/**
 * The lists every client keeps fresh.
 *
 * A client loads the conversation list and the workspace list once. Another client — another tab, the phone — creating,
 * renaming, archiving or moving something never reaches the first one, so the two disagree until a reload. The backend
 * publishes an invalidation on `GET /events` for each such write (`apps/backend/src/events/bus.ts`), and this module turns
 * those into another read of the lists the shell already has a loader for. The event carries no data on purpose: the list
 * is the answer, and a copy of it would be a second version to keep in step.
 */

/** How long a burst of invalidations waits before it becomes one refetch per list. */
const DEBOUNCE_MS = 250

/** The first wait before a dropped stream is opened again, doubled per attempt up to the cap. */
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30_000

/** The two lists an invalidation can name; the backend's event types are named after them. */
export type LiveList = 'threads' | 'workspaces'

/** What to do when one of them is out of date. Both are the shell's existing loaders. */
export interface LiveListHandlers {
  readonly threads: () => void
  readonly workspaces: () => void
}

/**
 * Keep the lists live until the returned function is called.
 *
 * Three things make a stale list refetch: an event, the tab becoming visible again, and the network coming back. The last
 * two are not decoration — a phone that slept through the change holds a socket that died without ever reporting an error,
 * so nothing would arrive to say the list is old. A stream that reopens after a gap refetches too: whatever happened while
 * it was down was never announced.
 */
export const connectLiveLists = (handlers: LiveListHandlers): (() => void) => {
  // Nothing to keep live without a stream: a browser too old for `EventSource`, or a test environment that has none.
  if (typeof EventSource === 'undefined') return () => undefined

  const pending = new Set<LiveList>()
  let flush: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let source: EventSource | undefined
  let attempt = 0
  let opened = false
  let closed = false

  const refetch = (): void => {
    flush = undefined
    const topics = [...pending]
    pending.clear()
    // One call per list however many events named it, which is what makes a storm of them one read.
    for (const topic of topics) handlers[topic]()
  }

  const queue = (...topics: LiveList[]): void => {
    for (const topic of topics) pending.add(topic)
    if (flush === undefined) flush = setTimeout(refetch, DEBOUNCE_MS)
  }

  const reconnect = (): void => {
    if (closed) return
    const capped = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt)
    // Shortened by up to a quarter so a crowd of tabs does not come back in step; it never lengthens a wait.
    const wait = Math.round(capped * (1 - Math.random() * 0.25))
    attempt += 1
    retry = setTimeout(() => {
      retry = undefined
      open()
    }, wait)
  }

  const open = (): void => {
    if (closed || source !== undefined) return

    const stream = new EventSource('/events')
    source = stream

    stream.addEventListener('open', () => {
      attempt = 0
      // A re-open followed a gap: the events of that gap are gone, so the lists are read again.
      if (opened) queue('threads', 'workspaces')
      opened = true
    })
    stream.addEventListener('threads', () => queue('threads'))
    stream.addEventListener('workspaces', () => queue('workspaces'))
    stream.addEventListener('error', () => {
      // The browser retries only a socket that dropped, and it retries without a backoff. Closing here makes a non-200
      // answer (a backend restarting, a proxy in front of it) the same case, and the timer decides when to try again.
      stream.close()
      if (source === stream) source = undefined
      reconnect()
    })
  }

  const wake = (): void => {
    queue('threads', 'workspaces')
    // A tab that was asleep through the backoff should not serve the rest of it: its own list is what is stale.
    if (source === undefined) {
      if (retry !== undefined) clearTimeout(retry)
      retry = undefined
      attempt = 0
      open()
    }
  }

  const onVisible = (): void => {
    if (document.visibilityState === 'visible') wake()
  }

  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('online', wake)
  open()

  return () => {
    closed = true
    if (flush !== undefined) clearTimeout(flush)
    if (retry !== undefined) clearTimeout(retry)
    source?.close()
    source = undefined
    pending.clear()
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', wake)
  }
}
