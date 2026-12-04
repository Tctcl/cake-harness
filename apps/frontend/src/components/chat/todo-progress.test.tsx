import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatThread, ChatTodoList } from '../../lib/chat-api.ts'
import { openThread, resetThreads, STREAM_EVENT } from '../../lib/chat-store.ts'
import { TodoProgress } from './todo-progress.tsx'

class FakeStream {
  static readonly opened: FakeStream[] = []
  readonly listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>()

  constructor(_url: string) {
    FakeStream.opened.push(this)
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  close(): void {}

  emit(data: unknown): void {
    for (const listener of this.listeners.get(STREAM_EVENT) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent<string>)
    }
  }
}

const threadId = 'thread-1'
const thread: ChatThread = {
  id: threadId,
  title: 'Parent',
  titleSource: 'user',
  workspaceId: 'workspace-1',
  agentId: 'agent-1',
  projectId: null,
  areaId: null,
  environmentId: null,
  overrides: { credentialId: null, modelId: null, thinkingLevel: null },
}

const NO_LIVE = { blocks: [], tools: [], turns: 0, compacting: 0, failure: null }
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }

const frame = (todos: ChatTodoList) => ({
  title: thread.title,
  messages: [],
  tools: [],
  run: null,
  usage: NO_USAGE,
  live: NO_LIVE,
  delegations: [],
  todos,
})

const list = (overrides: Partial<ChatTodoList> = {}): ChatTodoList => ({
  items: [{
    id: 2,
    position: 0,
    title: 'Fix ERC wiring',
    detail: '',
    status: 'in_progress',
    checks: [],
    results: {},
    verifiedAt: null,
  }],
  done: 3,
  total: 7,
  failingChecks: 1,
  ...overrides,
})

const open = (todos: ChatTodoList): FakeStream => {
  vi.stubGlobal('EventSource', FakeStream)
  FakeStream.opened.length = 0
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ messages: [], nextCursor: null }),
  })))
  openThread(threadId)
  const stream = FakeStream.opened[0]
  if (stream === undefined) throw new Error('the line opened no stream')
  stream.emit(frame(todos))

  return stream
}

describe('TodoProgress', () => {
  afterEach(() => {
    resetThreads()
    vi.unstubAllGlobals()
  })

  it('summarises the list and opens the Todos tab when clicked', async () => {
    open(list())
    const onOpen = vi.fn()
    render(<TodoProgress threadId={threadId} onOpen={onOpen} />)

    const line = await screen.findByRole('button', { name: '3/7 done · 1 failing check · Fix ERC wiring' })
    fireEvent.click(line)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('renders nothing for a conversation that never uses todos', () => {
    open(list({ items: [], done: 0, total: 0, failingChecks: 0 }))
    const { container } = render(<TodoProgress threadId={threadId} onOpen={() => undefined} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing before a conversation is open', () => {
    vi.stubGlobal('EventSource', FakeStream)
    const { container } = render(<TodoProgress threadId={null} onOpen={() => undefined} />)

    expect(container).toBeEmptyDOMElement()
  })
})
