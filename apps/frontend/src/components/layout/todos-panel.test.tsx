import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatDelegation, ChatThread, ChatTodoItem, ChatTodoList } from '../../lib/chat-api.ts'
import { openThread, resetThreads, STREAM_EVENT } from '../../lib/chat-store.ts'
import { PanelIntentContext } from './panel-intent.tsx'
import type { PanelIntent } from './panel-intent.tsx'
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

/** The clock the panel starts from: the assignee started four minutes before the test rendered. */
const STARTED_AT = Date.now() - 240_000
const CHECKED_AT = Date.now() - 12_000

const assignedItem: ChatTodoItem = {
  id: 2,
  position: 0,
  title: 'Fix ERC wiring',
  detail: 'Route the gate drivers to the half bridge.',
  status: 'in_progress',
  checks: [
    {
      kind: 'command',
      name: 'erc',
      command: 'kicad-cli pcb drc',
      expect: { kind: 'exit', code: 0 },
      timeoutSeconds: 60,
    },
    {
      kind: 'command',
      name: 'unit',
      command: 'pnpm test',
      expect: { kind: 'contains', text: 'passed' },
      timeoutSeconds: 120,
    },
  ],
  results: {
    erc: { passed: false, exitCode: 3, at: CHECKED_AT, durationMs: 12_000, output: null },
    unit: { passed: true, exitCode: 0, at: CHECKED_AT, durationMs: 3_000, output: null },
  },
  verifiedAt: null,
  assignee: {
    delegationId: 'delegation-1',
    subagentId: 'subagent-1',
    name: 'Build',
    status: 'running',
    startedAt: STARTED_AT,
    finishedAt: null,
    summary: null,
  },
  startedAt: STARTED_AT,
  finishedAt: null,
  outcome: '',
}

const doneItem: ChatTodoItem = {
  id: 3,
  position: 1,
  title: 'BOM',
  detail: '',
  status: 'done',
  checks: [],
  results: {},
  verifiedAt: Date.now() - 60_000,
  assignee: null,
  startedAt: Date.now() - 900_000,
  finishedAt: Date.now() - 60_000,
  outcome: 'Everyone agreed on the alternates.',
}

const childList: ChatTodoList = {
  items: [{
    id: 1,
    position: 0,
    title: 'Route the gate drivers',
    detail: '',
    status: 'in_progress',
    checks: [],
    results: {},
    verifiedAt: null,
    assignee: null,
    startedAt: null,
    finishedAt: null,
    outcome: '',
  }],
  done: 0,
  total: 1,
  failingChecks: 0,
}

const delegation: ChatDelegation = {
  id: 'delegation-1',
  subagentId: 'subagent-1',
  subagentName: 'Build',
  status: 'running',
  startedAt: STARTED_AT,
  finishedAt: null,
  worktreePath: null,
  worktreeBranch: null,
  todoItemId: 2,
  todos: childList,
  live: NO_LIVE,
  messages: [],
}

const list = (items: readonly ChatTodoItem[], done = 1, failingChecks = 1): ChatTodoList => ({
  items,
  done,
  total: items.length,
  failingChecks,
})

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

  const open = (
    todos: ChatTodoList,
    delegations: readonly ChatDelegation[] = [],
    intent: PanelIntent | null = null,
  ): FakeStream => {
    vi.stubGlobal('EventSource', FakeStream)
    FakeStream.opened.length = 0
    // The panel fetches one item when its row is opened, and the route answers with the checks' output.
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const result = url.startsWith('/threads/thread-1/messages')
        ? { messages: [], nextCursor: null }
        : {
            ...assignedItem,
            results: {
              erc: { ...assignedItem.results['erc'], output: '3 unconnected pads' },
              unit: { ...assignedItem.results['unit'], output: '12 passed' },
            },
          }

      return Promise.resolve({ ok: true, json: () => Promise.resolve(result) })
    }))
    openThread(thread.id)
    render(
      <PanelIntentContext.Provider value={intent}>
        <TodosPanel thread={thread} />
      </PanelIntentContext.Provider>,
    )
    const stream = FakeStream.opened[0]
    if (stream === undefined) throw new Error('the panel opened no stream')
    stream.emit(frame(todos, delegations))

    return stream
  }

  it('renders a linked sub agent’s own items as nested points under the parent item', async () => {
    open(list([assignedItem]), [delegation])

    const parent = await screen.findByRole('region', { name: 'Todo Fix ERC wiring' })
    expect(within(parent).getByText(/erc · failed · exit 3/)).toBeInTheDocument()
    const child = within(parent).getByRole('region', { name: 'Sub agent Build' })
    expect(within(child).getByText('Build · running · 0/1 done')).toBeInTheDocument()
    expect(within(child).getByText('Route the gate drivers')).toBeInTheDocument()
  })

  it('names the assignee, its live status and how long it has been working', async () => {
    open(list([assignedItem]))

    const parent = await screen.findByRole('region', { name: 'Todo Fix ERC wiring' })
    expect(within(parent).getByText(/running · \d+m \d\ds/)).toBeInTheDocument()
    // The summary line of the row says who owns it, so a collapsed item still answers the question.
    expect(within(parent).getByText(/in progress · Build/)).toBeInTheDocument()
  })

  it('opens the sub agent’s panel from the assignee', async () => {
    const openPanel = vi.fn()
    open(list([assignedItem]), [delegation], { openPanel, openFile: vi.fn() })

    const button = await screen.findByRole('button', { name: 'Open sub agent Build in the Sub agents panel' })
    fireEvent.click(button)
    expect(openPanel).toHaveBeenCalledWith('subagents')
  })

  it('shows the item’s timestamps, its outcome and every check’s own output', async () => {
    open(list([assignedItem, doneItem]))

    const assigned = await screen.findByRole('region', { name: 'Todo Fix ERC wiring' })
    expect(within(assigned).getByText(/^Started /)).toBeInTheDocument()
    expect(within(assigned).queryByText(/^Finished /)).not.toBeInTheDocument()

    const done = screen.getByRole('region', { name: 'Todo BOM' })
    expect(within(done).getByText(/^Finished /)).toBeInTheDocument()
    expect(within(done).getByText('Outcome: Everyone agreed on the alternates.')).toBeInTheDocument()

    // The output arrives with the item the row fetches when it is opened, for a passing check as much as a failing one.
    expect(await within(assigned).findByText('3 unconnected pads')).toBeInTheDocument()
    expect(within(assigned).getByText('12 passed')).toBeInTheDocument()
  })

  it('says the list is empty without creating anything', async () => {
    open(EMPTY)

    expect(await screen.findByText('No tasks yet. The agent keeps its list here while it works.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /^Todo / })).not.toBeInTheDocument()
  })
})
