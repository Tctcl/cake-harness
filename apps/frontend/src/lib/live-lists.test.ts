import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectLiveLists } from './live-lists.ts'

/**
 * The one thing the browser's `EventSource` does that this module depends on: named frames arrive through
 * `addEventListener`, and `close` stops the socket. Every instance is kept so a case can fire a frame or a failure at the
 * stream that is actually open, including the one a reconnect opened.
 */
class FakeStream {
  static readonly opened: FakeStream[] = []

  readonly listeners = new Map<string, Set<() => void>>()
  readonly url: string
  closed = false

  constructor(url: string) {
    this.url = url
    FakeStream.opened.push(this)
  }

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) ?? new Set<() => void>()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  close(): void {
    this.closed = true
    // A real `EventSource` sends nothing more once it is closed, not even to a listener that is still attached.
    this.listeners.clear()
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  static get current(): FakeStream {
    const stream = FakeStream.opened.at(-1)
    if (stream === undefined) throw new Error('no stream was opened')

    return stream
  }
}

const handlers = () => ({ threads: vi.fn(), workspaces: vi.fn() })

beforeEach(() => {
  FakeStream.opened.length = 0
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', FakeStream)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('connectLiveLists', () => {
  it('opens one stream and refetches nothing until something says the list is old', () => {
    const lists = handlers()
    const close = connectLiveLists(lists)
    vi.advanceTimersByTime(1000)

    expect(FakeStream.opened).toHaveLength(1)
    expect(FakeStream.current.url).toBe('/events')
    expect(lists.threads).not.toHaveBeenCalled()
    expect(lists.workspaces).not.toHaveBeenCalled()

    close()
  })

  it('refetches the list an event names, once, after the debounce', () => {
    const lists = handlers()
    const close = connectLiveLists(lists)

    FakeStream.current.emit('threads')
    expect(lists.threads).not.toHaveBeenCalled()

    vi.advanceTimersByTime(250)
    expect(lists.threads).toHaveBeenCalledTimes(1)
    expect(lists.workspaces).not.toHaveBeenCalled()

    close()
  })

  it('turns a burst of events into one refetch per list', () => {
    const lists = handlers()
    const close = connectLiveLists(lists)

    FakeStream.current.emit('threads')
    vi.advanceTimersByTime(100)
    FakeStream.current.emit('threads')
    FakeStream.current.emit('workspaces')
    vi.advanceTimersByTime(100)
    FakeStream.current.emit('threads')
    vi.advanceTimersByTime(250)

    expect(lists.threads).toHaveBeenCalledTimes(1)
    expect(lists.workspaces).toHaveBeenCalledTimes(1)

    close()
  })

  it('refetches both lists when the tab becomes visible again', () => {
    const lists = handlers()
    const close = connectLiveLists(lists)

    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(250)

    expect(lists.threads).toHaveBeenCalledTimes(1)
    expect(lists.workspaces).toHaveBeenCalledTimes(1)

    close()
  })

  it('refetches both lists when the network comes back', () => {
    const lists = handlers()
    const close = connectLiveLists(lists)

    window.dispatchEvent(new Event('online'))
    vi.advanceTimersByTime(250)

    expect(lists.threads).toHaveBeenCalledTimes(1)
    expect(lists.workspaces).toHaveBeenCalledTimes(1)

    close()
  })

  it('opens the stream again, with a backoff, after it fails', () => {
    const lists = handlers()
    const close = connectLiveLists(lists)

    // The first open is not a gap: the shell has just read both lists itself.
    FakeStream.current.emit('open')
    vi.advanceTimersByTime(250)
    expect(lists.threads).not.toHaveBeenCalled()

    // A non-200 answer, or a dropped socket: the browser would only retry the second on its own, and without a backoff.
    FakeStream.current.emit('error')
    expect(FakeStream.opened).toHaveLength(1)
    expect(FakeStream.opened[0]?.closed).toBe(true)

    vi.advanceTimersByTime(1000)
    expect(FakeStream.opened).toHaveLength(2)

    // A stream that opens again was away for a while, so both lists are read again.
    FakeStream.current.emit('open')
    vi.advanceTimersByTime(250)
    expect(lists.threads).toHaveBeenCalledTimes(1)
    expect(lists.workspaces).toHaveBeenCalledTimes(1)

    close()
  })

  it('stops everything once it is closed', () => {
    const lists = handlers()
    const close = connectLiveLists(lists)
    const stream = FakeStream.current

    close()
    stream.emit('threads')
    FakeStream.current.emit('error')
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(60_000)

    expect(stream.closed).toBe(true)
    expect(FakeStream.opened).toHaveLength(1)
    expect(lists.threads).not.toHaveBeenCalled()
    expect(lists.workspaces).not.toHaveBeenCalled()
  })
})
