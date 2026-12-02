/**
 * Rate limit for one stream's frames.
 *
 * Durable commits tool output about every hundred milliseconds, and a frame carries the whole visible window, so sending
 * one per commit means a browser parses and re-renders several hundred kilobytes a second while a chatty command runs.
 * A reader needs to see the run move, not every commit: at most one frame per interval, always the newest state, and no
 * frame at all when the state it would carry is the one already sent.
 */
export interface FrameLimiter<T> {
  /** Offer the newest state. It is sent now, or once the interval allows, whichever is later. */
  push(update: T): void
  /** Drop a frame still waiting for its interval; nothing more is sent. */
  stop(): void
}

export interface FrameLimiterOptions<T> {
  /** Shortest time between two frames, in milliseconds. */
  readonly intervalMs: number
  readonly send: (update: T) => void
  /** How the limiter tells one state from the last one it sent. */
  readonly key: (update: T) => string
  readonly now?: () => number
  readonly setTimer?: (callback: () => void, delayMs: number) => unknown
  readonly clearTimer?: (timer: unknown) => void
}

/**
 * The comparison key for a frame that numbers itself: a frame carries a fresh `sequence` and `emittedAt` on every emit,
 * so keying on the whole object makes every state look new and the "nothing changed" check dead. Those two say when the
 * frame was built, not what it carries, so they are pinned to a constant before serialising.
 */
export const stableFrameKey = <T extends { readonly sequence: number; readonly emittedAt: number }>(
  frame: T,
): string => JSON.stringify({ ...frame, sequence: 0, emittedAt: 0 })

/**
 * A limiter for one watcher. The first state is sent at once — a reader opening a thread must not wait an interval for
 * the transcript — and every later one waits for the window to open.
 */
export const createFrameLimiter = <T>(options: FrameLimiterOptions<T>): FrameLimiter<T> => {
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs))
  const clearTimer = options.clearTimer ?? ((timer) => { clearTimeout(timer as ReturnType<typeof setTimeout>) })
  let waiting: { update: T } | undefined
  let timer: unknown
  let lastSentAt: number | undefined
  let lastKey: string | undefined
  let stopped = false

  const send = (update: T): void => {
    const key = options.key(update)
    // The window's newest state can equal the one already sent: an idle conversation re-emits the same transcript.
    if (key === lastKey) {
      waiting = undefined
      return
    }

    lastKey = key
    lastSentAt = now()
    waiting = undefined
    options.send(update)
  }

  const arm = (delayMs: number): void => {
    timer = setTimer(() => {
      timer = undefined
      const held = waiting
      waiting = undefined
      if (stopped || held === undefined) return
      send(held.update)
    }, delayMs)
  }

  return {
    push(update) {
      if (stopped) return
      const openIn = lastSentAt === undefined ? 0 : options.intervalMs - (now() - lastSentAt)
      if (openIn <= 0 && timer === undefined) {
        send(update)

        return
      }

      // Keep only the newest state: an intermediate commit is history, and the transcript carries the rest.
      waiting = { update }
      if (timer === undefined) arm(Math.max(openIn, 1))
    },
    stop() {
      stopped = true
      waiting = undefined
      if (timer !== undefined) {
        clearTimer(timer)
        timer = undefined
      }
    },
  }
}
