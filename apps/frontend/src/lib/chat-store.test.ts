import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatMessage } from './chat-api.ts'
import {
  loadOlder,
  mergeMessages,
  mergeTools,
  openThread,
  PING_EVENT,
  replaceNewestWindow,
  resetThreads,
  retry,
  send,
  snapshotOf,
  STREAM_EVENT,
  subscribeToTitles,
} from './chat-store.ts'

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'

/** The smallest `EventSource` the store uses: a URL, a listener table, and an explicit frame emitter. */
class FakeStream {
  static readonly opened: FakeStream[] = []
  readonly listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>()
  readonly url: string
  closed = false

  constructor(url: string) {
    this.url = url
    FakeStream.opened.push(this)
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  close(): void {
    this.closed = true
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent<string>)
    }
  }
}

const reply = (body: unknown, ok = true) =>
  Promise.resolve({ ok, json: () => Promise.resolve(body) })

const chatMessage = (id: number, role: ChatMessage['role'], text: string): ChatMessage => ({
  id,
  role,
  text,
  blocks: text === '' ? [] : [{ type: 'text', text }],
  stopReason: null,
  errorMessage: null,
  reason: null,
})

const page = (messages: ChatMessage[], nextCursor: string | null = null) => ({ messages, nextCursor })

function stubBackend(pages: Record<string, { messages: ChatMessage[]; nextCursor: string | null }>) {
  return vi.fn((path: string) => {
    const cursor = new URL(path, 'http://localhost').searchParams.get('cursor')
    const body = pages[cursor ?? 'first']
    if (body === undefined) return reply({ messages: [], nextCursor: null })

    return reply(body)
  })
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeStream)
  FakeStream.opened.length = 0
})

afterEach(() => {
  resetThreads()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('mergeMessages', () => {
  it('keeps older pages and lets the streamed window replace its own ids', () => {
    const older = chatMessage(1, 'user', 'first')
    const partial = chatMessage(9, 'assistant', 'an')
    const grown = chatMessage(9, 'assistant', 'an answer')

    const withOlder = mergeMessages([older], [partial])
    expect(withOlder.map((message) => message.id)).toEqual([1, 9])

    const regrown = mergeMessages(withOlder, [grown])
    expect(regrown).toEqual([older, grown])
  })

  it('ignores an empty window so a quiet stream does not clear the pane', () => {
    const messages = [chatMessage(3, 'user', 'kept')]

    expect(mergeMessages(messages, [])).toEqual(messages)
  })
})

describe('mergeTools', () => {  it('keeps calls outside the stream window and settles an existing call by id', () => {
    const running = {
      id: 'call-1',
      entryId: 8,
      name: 'read',
      arguments: '{"path":"README.md"}',
      status: 'running' as const,
      result: null,
      durationMs: null,
      truncated: false,
      fullByteLength: 0,
    }
    const settled = { ...running, status: 'ok' as const, result: '# Cake', durationMs: 12 }
    const other = { ...running, id: 'call-2', entryId: 4, name: 'grep' }

    expect(mergeTools([running], [settled, other])).toEqual([other, settled])
    expect(mergeTools([running, other], [])).toEqual([other, running])
  })
})

describe('replaceNewestWindow', () => {
  it('replaces the window it covers, keeps older pages and keeps a newer line a frame delivered', () => {
    const older = chatMessage(1, 'user', 'paged in by hand')
    const stale = chatMessage(9, 'assistant', 'half an ans')
    const fresh = chatMessage(9, 'assistant', 'the whole answer')
    const fromFrame = chatMessage(12, 'user', 'arrived after the read')

    expect(replaceNewestWindow([older, stale, fromFrame], [fresh])).toEqual([older, fresh, fromFrame])
  })

  it('keeps everything when the page came back empty', () => {
    const messages = [chatMessage(3, 'user', 'kept')]

    expect(replaceNewestWindow(messages, [])).toEqual(messages)
  })
})

describe('chat store', () => {
  it('opens one stream per thread and keeps it across selections', () => {
    vi.stubGlobal('fetch', stubBackend({ first: page([]) }))

    openThread(THREAD_ID)
    openThread(THREAD_ID)

    expect(FakeStream.opened).toHaveLength(1)
  })

  it('reopens a dropped stream, says the transcript is stale meanwhile, and reads the newest page again', async () => {
    vi.useFakeTimers()
    let reads = 0
    const fetchStub = vi.fn(() => {
      reads += 1

      return reply(page([chatMessage(8 + reads, 'assistant', `answer ${String(reads)}`)]))
    })
    vi.stubGlobal('fetch', fetchStub)

    openThread(THREAD_ID)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toBe(1)

    const dropped = FakeStream.opened[0]
    dropped?.emit('open', {})
    dropped?.emit('error', {})

    expect(dropped?.closed).toBe(true)
    expect(snapshotOf(THREAD_ID).status).toBe('error')

    // The backoff is a second at most at this point, and the pane is told history is what it should re-read.
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeStream.opened).toHaveLength(2)

    FakeStream.opened[1]?.emit('open', {})
    await vi.advanceTimersByTimeAsync(0)

    expect(reads).toBe(2)
    expect(snapshotOf(THREAD_ID).status).toBe('live')
    expect(snapshotOf(THREAD_ID).messages.map((message) => message.text)).toEqual(['answer 1', 'answer 2'])
  })

  it('does not duplicate or drop older pages when a reconnect replaces the newest window', async () => {
    vi.useFakeTimers()
    const fetchStub = stubBackend({
      first: page([chatMessage(8, 'assistant', 'newest'), chatMessage(9, 'user', 'later')], 'above'),
      above: page([chatMessage(4, 'assistant', 'older')], 'start'),
    })
    vi.stubGlobal('fetch', fetchStub)

    openThread(THREAD_ID)
    await vi.advanceTimersByTimeAsync(0)
    loadOlder(THREAD_ID)
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshotOf(THREAD_ID).messages).toHaveLength(3)

    const dropped = FakeStream.opened[0]
    dropped?.emit('open', {})
    dropped?.emit('error', {})
    await vi.advanceTimersByTimeAsync(1000)
    FakeStream.opened[1]?.emit('open', {})
    await vi.advanceTimersByTimeAsync(0)

    expect(snapshotOf(THREAD_ID).messages.map((message) => message.id)).toEqual([4, 8, 9])
    // The page above the window was already read, so the cursor that reaches further back stays.
    expect(snapshotOf(THREAD_ID).nextCursor).toBe('start')
  })

  it('reopens the stream and re-reads the transcript when the tab becomes visible again', async () => {
    vi.useFakeTimers()
    const fetchStub = stubBackend({ first: page([chatMessage(8, 'assistant', 'answer')]) })
    vi.stubGlobal('fetch', fetchStub)

    openThread(THREAD_ID)
    await vi.advanceTimersByTimeAsync(0)
    FakeStream.opened[0]?.emit('open', {})

    FakeStream.opened[0]?.emit('error', {})
    expect(snapshotOf(THREAD_ID).status).toBe('error')

    // jsdom reports a visible document; the point is that a wake-up does not wait for the backoff timer to fire.
    document.dispatchEvent(new Event('visibilitychange'))

    expect(FakeStream.opened).toHaveLength(2)
    expect(fetchStub).toHaveBeenCalledTimes(2)
  })

  it('counts a ping as a sign of life from a quiet stream', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', stubBackend({ first: page([]) }))

    openThread(THREAD_ID)
    await vi.advanceTimersByTimeAsync(0)
    const stream = FakeStream.opened[0]
    stream?.emit('open', {})
    const before = snapshotOf(THREAD_ID).lastFrameAt

    await vi.advanceTimersByTimeAsync(16_000)
    stream?.emit(PING_EVENT, { time: Date.now() })

    expect(snapshotOf(THREAD_ID).lastFrameAt).toBeGreaterThan(before ?? 0)
  })

  it('loads the newest page, then the page above it', async () => {
    const fetchStub = stubBackend({
      first: page([chatMessage(8, 'user', 'newest')], 'above'),
      above: page([chatMessage(4, 'user', 'older')], 'start'),
    })
    vi.stubGlobal('fetch', fetchStub)

    openThread(THREAD_ID)
    await vi.waitFor(() => expect(snapshotOf(THREAD_ID).messages).toHaveLength(1))

    loadOlder(THREAD_ID)
    await vi.waitFor(() => expect(snapshotOf(THREAD_ID).messages).toHaveLength(2))

    expect(snapshotOf(THREAD_ID).messages.map((message) => message.text)).toEqual([
      'older',
      'newest',
    ])
    expect(snapshotOf(THREAD_ID).nextCursor).toBe('start')
  })

  it('shows a sent line at once and drops it when the stream carries the real entry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'POST' ? reply({ submissionId: 'sub_1' }) : reply(page([])),
      ),
    )

    openThread(THREAD_ID)
    send(THREAD_ID, 'hello')
    expect(snapshotOf(THREAD_ID).pending).toHaveLength(1)

    const stream = FakeStream.opened[0]
    stream?.emit(STREAM_EVENT, {
      messages: [chatMessage(12, 'user', 'hello')],
      tools: [],
    })

    expect(snapshotOf(THREAD_ID).pending).toHaveLength(0)
    expect(snapshotOf(THREAD_ID).messages).toEqual([chatMessage(12, 'user', 'hello')])
  })

  it('publishes an automatic title announced by the stream', () => {
    vi.stubGlobal('fetch', stubBackend({ first: page([]) }))
    const listener = vi.fn()
    const unsubscribe = subscribeToTitles(listener)
    openThread(THREAD_ID)

    FakeStream.opened[0]?.emit(STREAM_EVENT, { title: 'Generated title', messages: [], tools: [] })

    expect(snapshotOf(THREAD_ID).title).toBe('Generated title')
    expect(listener).toHaveBeenCalledWith(THREAD_ID, 'Generated title')
    unsubscribe()
  })

  it('carries the frame’s reason for stopping into the snapshot, and drops it when the run moves', () => {
    vi.stubGlobal('fetch', stubBackend({ first: page([]) }))
    openThread(THREAD_ID)
    const stream = FakeStream.opened[0]
    const stop = { kind: 'restarted', resumed: false, detail: 'the thread was archived' } as const

    stream?.emit(STREAM_EVENT, { messages: [], tools: [], stop })
    expect(snapshotOf(THREAD_ID).stop).toEqual(stop)

    // A run in flight carries no reason, so the banner stops competing with the live view.
    stream?.emit(STREAM_EVENT, { messages: [], tools: [], stop: null })
    expect(snapshotOf(THREAD_ID).stop).toBeNull()
  })

  it('keeps a streamed tool when a later window no longer contains it', () => {
    vi.stubGlobal('fetch', stubBackend({ first: page([]) }))
    openThread(THREAD_ID)
    const stream = FakeStream.opened[0]
    const call = {
      id: 'call-1',
      entryId: 8,
      name: 'read',
      arguments: '{"path":"README.md"}',
      status: 'ok',
      result: '# Cake',
      durationMs: 12,
    }

    stream?.emit(STREAM_EVENT, { messages: [], tools: [call] })
    stream?.emit(STREAM_EVENT, { messages: [], tools: [] })

    expect(snapshotOf(THREAD_ID).tools).toEqual([call])
  })

  it('marks a failed send and re-sends the same line on retry', async () => {
    let attempts = 0
    const fetchStub = vi.fn((_path: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return reply(page([]))

      attempts += 1
      return attempts === 1
        ? reply({ error: { message: 'the agent is unavailable' } }, false)
        : reply({ submissionId: 'sub_2' })
    })
    vi.stubGlobal('fetch', fetchStub)

    openThread(THREAD_ID)
    send(THREAD_ID, 'hello again')
    await vi.waitFor(() => expect(snapshotOf(THREAD_ID).pending[0]?.state).toBe('failed'))

    const localId = snapshotOf(THREAD_ID).pending[0]?.localId ?? 0
    retry(THREAD_ID, localId)

    await vi.waitFor(() => expect(snapshotOf(THREAD_ID).pending[0]?.state).toBe('sending'))
    expect(attempts).toBe(2)
    expect(snapshotOf(THREAD_ID).error).toBeNull()
  })
})

describe('the run clock', () => {
  const frame = (live: unknown) => ({
    messages: [],
    tools: [],
    run: null,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
    live,
  })

  const silentRun = { blocks: [], tools: [], turns: 1, compacting: 0, failure: null }
  const idle = { blocks: [], tools: [], turns: 0, compacting: 0, failure: null }

  it('starts when a line is sent, before any frame arrives, and keeps ticking while the run is silent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'POST' ? reply({ submissionId: 'submission' }) : reply(page([])),
      ),
    )
    openThread(THREAD_ID)
    send(THREAD_ID, 'run the tests')
    expect(snapshotOf(THREAD_ID).runStartedAt).not.toBeNull()

    // A silent tool commits nothing, so this is the only frame for a while; it reports a run with no output.
    FakeStream.opened[0]?.emit(STREAM_EVENT, frame(silentRun))
    const started = snapshotOf(THREAD_ID).runStartedAt
    expect(started).not.toBeNull()

    FakeStream.opened[0]?.emit(STREAM_EVENT, frame(silentRun))
    expect(snapshotOf(THREAD_ID).runStartedAt).toBe(started)
  })

  it('stops when the run ends and nothing is left sending', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply(page([]))))
    openThread(THREAD_ID)
    FakeStream.opened[0]?.emit(STREAM_EVENT, frame(silentRun))
    expect(snapshotOf(THREAD_ID).runStartedAt).not.toBeNull()

    FakeStream.opened[0]?.emit(STREAM_EVENT, frame(idle))

    expect(snapshotOf(THREAD_ID).runStartedAt).toBeNull()
  })

  it('does not start over when the only thing left is a line that failed to send', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? reply({ error: { message: 'the agent is unavailable' } }, false)
          : reply(page([])),
      ),
    )
    openThread(THREAD_ID)
    send(THREAD_ID, 'run the tests')
    await vi.waitFor(() => expect(snapshotOf(THREAD_ID).pending[0]?.state).toBe('failed'))

    // A frame for a run that is not there: the failed line never became one, so the clock must not re-arm itself.
    FakeStream.opened[0]?.emit(STREAM_EVENT, frame(idle))

    expect(snapshotOf(THREAD_ID).runStartedAt).toBeNull()
  })
})
