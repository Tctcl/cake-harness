/**
 * A fixed window per client address for the public share routes, kept in this process: one instance serves an install, so
 * there is no second counter to keep in step, and a restart forgetting the count costs a scanner nothing it could not get
 * by waiting.
 *
 * A share page is a static read with no account behind it, so the limit is generous — it exists to stop a script walking
 * tokens or hammering one artifact, not to police a person reloading a page.
 */
export const SHARE_REQUESTS_PER_WINDOW = 60
export const SHARE_WINDOW_MS = 60 * 1000

interface Window {
  readonly startedAt: number
  requests: number
}

export class ShareRateLimit {
  readonly #windows = new Map<string, Window>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Counts one request from `client`; answers the milliseconds to wait, or 0 when it may proceed now. */
  take(client: string): number {
    const at = this.#now()
    const window = this.#current(client, at)
    if (window === undefined) {
      this.#windows.set(client, { startedAt: at, requests: 1 })
      this.#forgetExpired(at)

      return 0
    }
    if (window.requests >= SHARE_REQUESTS_PER_WINDOW) {
      return window.startedAt + SHARE_WINDOW_MS - at
    }
    window.requests += 1

    return 0
  }

  #current(client: string, at: number): Window | undefined {
    const window = this.#windows.get(client)
    if (window === undefined) return undefined
    if (at - window.startedAt < SHARE_WINDOW_MS) return window

    this.#windows.delete(client)

    return undefined
  }

  /** Swept when a new address appears, so the map holds at most one window's worth of addresses. */
  #forgetExpired(at: number): void {
    for (const [client, window] of this.#windows) {
      if (at - window.startedAt >= SHARE_WINDOW_MS) this.#windows.delete(client)
    }
  }
}
