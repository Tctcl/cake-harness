import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatDelegation, ChatThread, ChatTodoList } from '../../lib/chat-api.ts'
import { openThread, resetThreads, STREAM_EVENT } from '../../lib/chat-store.ts'
import { TodosPanel } from './todos-panel.tsx'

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

const thread: ChatThread = {
  id: 'thread-1',
  title: 'Parent',
  titleSource: 'user',
  projectId: 'workspace-1',
  agentId: 'agent-1',
  areaId: null,
  environmentId: null,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
}

const NO_LIVE = { blocks: [], tools: [], turns: 0, compacting: 0, failure: null }
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }

const EMPTY: ChatTodoList = { items: [], done: 0, total: 0, failingChecks: 0 }

const parentList: ChatTodoList = {
  items: [
    {
      id: 2,
      position: 0,
      title: 'Fix ERC wiring',
      detail: '',
      status: 'in_progress',
      checks: [{
        kind: 'command',
        name: 'erc',
        command: 'kicad-cli pcb drc',
        expect: { kind: 'exit', code: 0 },
        timeoutSeconds: 60,
      }],
      results: { erc: { passed: false, exitCode: 3, at: Date.now() - 12_000, durationMs: 12_000, output: null } },
      verifiedAt: null,
    },
  ],
  done: 0,
  total: 1,
  failingChecks: 1,
}

const childList: ChatTodoList = {
  items: [
    {
      id: 1,
      position: 0,
      title: 'Route the gate drivers',
      detail: '',
      status: 'in_progress',
      checks: [],
      results: {},
      verifiedAt: null,
    },
  ],
  done: 0,
  total: 1,
  failingChecks: 0,
}

const delegation: ChatDelegation = {
  id: 'delegation-1',
  subagentId: 'subagent-1',
  subagentName: 'Build',
  status: 'running',
  startedAt: Date.UTC(2026, 0, 1),
  finishedAt: null,
  worktreePath: null,
  worktreeBranch: null,
  todoItemId: 2,
  todos: childList,
  live: NO_LIVE,
  messages: [],
}

const frame = (todos: ChatTodoList, delegations: readonly ChatDelegation[] = []) => ({
  title: thread.title,
  messages: [],
  tools: [],
  run: null,
  usage: NO_USAGE,
  live: NO_LIVE,
  delegations,
  todos,
})

describe('TodosPanel', () => {
  afterEach(() => {
    resetThreads()
    vi.unstubAllGlobals()
  })

  const open = (todos: ChatTodoList, delegations: readonly ChatDelegation[] = []): FakeStream => {
    vi.stubGlobal('EventSource', FakeStream)
    FakeStream.opened.length = 0
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const result = url.startsWith('/threads/thread-1/messages')
        ? { messages: [], nextCursor: null }
        : { ...parentList.items[0], results: { erc: { ...parentList.items[0]?.results['erc'], output: '3 unconnected pads' } } }

      return Promise.resolve({ ok: true, json: () => Promise.resolve(result) })
    }))
    openThread(thread.id)
    render(<TodosPanel thread={thread} />)
    const stream = FakeStream.opened[0]
    if (stream === undefined) throw new Error('the panel opened no stream')
    stream.emit(frame(todos, delegations))

    return stream
  }

  it('renders a linked sub agent’s own items as nested points under the parent item', async () => {
    open(parentList, [delegation])

    const parent = await screen.findByRole('region', { name: 'Todo Fix ERC wiring' })
    expect(within(parent).getByText(/erc · failed · exit 3/)).toBeInTheDocument()
    const child = within(parent).getByRole('region', { name: 'Sub agent Build' })
    expect(within(child).getByText('Build · running · 0/1 done')).toBeInTheDocument()
    expect(within(child).getByText('Route the gate drivers')).toBeInTheDocument()
  })

  it('says the list is empty without creating anything', async () => {
    open(EMPTY)

    expect(await screen.findByText('No tasks yet. The agent keeps its list here while it works.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /^Todo / })).not.toBeInTheDocument()
  })
})
