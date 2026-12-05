import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatDelegation, ChatLive, ChatMessage, ChatThread } from '../../lib/chat-api.ts'
import { openThread, resetThreads, STREAM_EVENT } from '../../lib/chat-store.ts'
import { DelegationsPanel } from './delegations-panel.tsx'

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
  projectId: '11111111-1111-4111-8111-111111111111',
  agentId: 'agent-1',
  areaId: null,
  environmentId: null,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
}

const NO_LIVE: ChatLive = { blocks: [], tools: [], turns: 0, compacting: 0, failure: null }
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }

/** A fixed clock, so a row's duration is a value a test can name instead of a race against the machine. */
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0)

const message = (id: number, text: string, overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: 'assistant',
  text,
  blocks: [{ type: 'text', text }],
  stopReason: 'stop',
  errorMessage: null,
  reason: null,
  ...overrides,
})

const delegation = (
  id: string,
  name: string,
  status: ChatDelegation['status'],
  overrides: Partial<ChatDelegation> = {},
): ChatDelegation => ({
  id,
  subagentId: `subagent-${id}`,
  subagentName: name,
  status,
  startedAt: T0 - 120_000,
  finishedAt: status === 'running' ? null : T0 - 15_000,
  worktreePath: null,
  worktreeBranch: null,
  todoItemId: null,
  todos: { items: [], done: 0, total: 0, failingChecks: 0 },
  live: NO_LIVE,
  messages: [],
  ...overrides,
})

const frame = (delegations: readonly ChatDelegation[]) => ({
  messages: [],
  tools: [],
  run: null,
  usage: NO_USAGE,
  live: NO_LIVE,
  delegations,
})

const subagent = (id: string, modelId: string) => ({
  id,
  name: id,
  description: '',
  allowAll: true,
  systemPromptAppend: '',
  instructions: '',
  modelId,
  thinkingLevel: 'low',
  allowedModels: [modelId],
  callableBy: [],
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(T0)
  vi.stubGlobal('EventSource', FakeStream)
  FakeStream.opened.length = 0
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let result: unknown = {}
    if (url.startsWith('/threads/thread-1/messages')) result = { messages: [], nextCursor: null }
    else if (url === '/agents/subagents?archived=true') {
      result = { subagents: [subagent('subagent-failed', 'model-3')] }
    } else if (url === '/agents/subagents') {
      result = { subagents: [subagent('subagent-running', 'model-1'), subagent('subagent-done', 'model-2')] }
    }

    return Promise.resolve({ ok: true, json: () => Promise.resolve(result) })
  }))
})

afterEach(() => {
  resetThreads()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Open the conversation's stream and push one frame through it, the way the backend does while a run works. */
const show = async (delegations: readonly ChatDelegation[]): Promise<void> => {
  openThread(thread.id)
  render(<DelegationsPanel thread={thread} />)
  await waitFor(() => expect(FakeStream.opened[0]).toBeDefined())
  FakeStream.opened[0]?.emit(frame(delegations))
}

describe('the sub agents panel', () => {
  it('shows one compact collapsed row per working child and folds the finished ones away', async () => {
    await show([
      delegation('done', 'Reviewer', 'done', { messages: [message(2, 'the child’s review')] }),
      delegation('running', 'Runner', 'running'),
      delegation('failed', 'Brittle', 'failed'),
    ])

    const running = await screen.findByRole('region', { name: 'Delegation to Runner' })
    // Collapsed: the row is the whole card, and neither the child's chat nor a finished child is on screen.
    expect(within(running).getByText('Runner')).toBeInTheDocument()
    expect(within(running).getByText('running', { selector: '[data-slot="badge"]' })).toBeInTheDocument()
    // Two minutes from the delegation's own start, not from when the panel opened.
    expect(within(running).getByText('2m 00s')).toBeInTheDocument()
    expect(await within(running).findByText('model-1')).toBeInTheDocument()
    expect(within(running).queryByText('the child’s review')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Delegation to Reviewer' })).toBeNull()

    const finished = screen.getByRole('button', { name: 'Finished (2)' })
    expect(finished).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Delegation to Brittle' })).toBeNull()
  })

  it('opens a child through its row button and closes it again', async () => {
    await show([
      delegation('running', 'Runner', 'running', {
        live: {
          blocks: [
            { type: 'thinking', text: 'live child reasoning', redacted: false },
            { type: 'text', text: 'live child answer' },
            { type: 'toolCall', callId: 'grep-1', name: 'grep', arguments: '{"pattern":"cake"}' },
          ],
          tools: [],
          turns: 1,
          compacting: 0,
          failure: null,
        },
      }),
    ])

    const row = await screen.findByRole('button', { name: /Runner/ })
    expect(row).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(row)

    expect(screen.getByText('live child answer')).toBeInTheDocument()
    expect(screen.getByText('grep')).toBeInTheDocument()
    expect(screen.getByText('{"pattern":"cake"}')).toBeInTheDocument()
    expect(screen.getByText('Default model: model-1')).toBeInTheDocument()

    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('live child answer')).toBeNull()
  })

  it('lists the finished children at the bottom with their final duration, and still opens them', async () => {
    await show([
      delegation('done', 'Reviewer', 'done', {
        messages: [message(2, 'the child’s review')],
        worktreePath: '/home/dev/workspace/.cake/worktrees/done',
        worktreeBranch: 'cake/done',
      }),
      delegation('running', 'Runner', 'running'),
      delegation('failed', 'Brittle', 'failed', {
        messages: [message(3, 'partial answer', { stopReason: 'error', errorMessage: 'child provider failed' })],
      }),
    ])

    const working = await screen.findByRole('region', { name: 'Delegation to Runner' })
    const section = screen.getByRole('region', { name: 'Finished sub agents' })
    // The working child sits above the folded section, which is the bottom of the sidebar.
    expect(working.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(within(section).getByRole('button', { name: 'Finished (2)' }))

    const reviewer = screen.getByRole('region', { name: 'Delegation to Reviewer' })
    const brittle = screen.getByRole('region', { name: 'Delegation to Brittle' })
    // Newest first inside the section too, and each row carries the duration it took.
    expect(within(section).getAllByRole('region').map((card) => card.getAttribute('aria-label'))).toEqual([
      'Delegation to Brittle',
      'Delegation to Reviewer',
    ])
    expect(within(reviewer).getByText('done', { selector: '[data-slot="badge"]' })).toBeInTheDocument()
    expect(within(reviewer).getByText('1m 45s')).toBeInTheDocument()
    expect(within(brittle).getByText('failed', { selector: '[data-slot="badge"]' })).toBeInTheDocument()
    expect(within(brittle).getByText('1m 45s')).toBeInTheDocument()

    fireEvent.click(within(reviewer).getByRole('button', { name: /Reviewer/ }))
    expect(within(reviewer).getByText('the child’s review')).toBeInTheDocument()
    expect(within(reviewer).getByText('cake/done')).toBeInTheDocument()

    fireEvent.click(within(brittle).getByRole('button', { name: /Brittle/ }))
    expect(within(brittle).getByRole('alert')).toHaveTextContent('child provider failed')
  })

  it('ticks a running child’s duration every second and freezes a finished one', async () => {
    await show([
      delegation('running', 'Runner', 'running', { startedAt: T0 }),
      delegation('done', 'Reviewer', 'done', {
        startedAt: T0 - 60_000,
        finishedAt: T0 - 30_000,
        messages: [message(2, 'the child’s review')],
      }),
    ])

    const running = await screen.findByRole('region', { name: 'Delegation to Runner' })
    expect(within(running).getByText('0s')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(within(running).getByText('2s')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000)
    })
    expect(within(running).getByText('1m 03s')).toBeInTheDocument()

    // A finished child's duration is its own, so it does not move with the clock.
    const section = screen.getByRole('region', { name: 'Finished sub agents' })
    fireEvent.click(within(section).getByRole('button', { name: 'Finished (1)' }))
    expect(screen.getByText('30s')).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(screen.getByText('30s')).toBeInTheDocument()
  })

  it('keeps a child open when it finishes and moves into the finished section', async () => {
    await show([
      delegation('running', 'Runner', 'running', {
        live: { ...NO_LIVE, blocks: [{ type: 'text', text: 'live child answer' }] },
      }),
    ])

    const row = await screen.findByRole('button', { name: /Runner/ })
    fireEvent.click(row)
    expect(screen.getByText('live child answer')).toBeInTheDocument()

    // The same delegation id comes back as done, with the last line the child committed.
    FakeStream.opened[0]?.emit(frame([
      delegation('running', 'Runner', 'done', {
        finishedAt: T0,
        messages: [message(4, 'the child’s last word')],
      }),
    ]))

    const section = await screen.findByRole('region', { name: 'Finished sub agents' })
    fireEvent.click(within(section).getByRole('button', { name: 'Finished (1)' }))
    const moved = screen.getByRole('region', { name: 'Delegation to Runner' })
    expect(within(moved).getByRole('button', { name: /Runner/ })).toHaveAttribute('aria-expanded', 'true')
    expect(within(moved).getByText('the child’s last word')).toBeInTheDocument()
    expect(within(moved).getByText('2m 00s')).toBeInTheDocument()
  })

  it('wraps a child’s long lines instead of widening the panel', async () => {
    const longUrl = `https://example.test/${'a'.repeat(400)}`
    await show([
      delegation('running', 'Runner', 'running', { messages: [message(2, `see ${longUrl}`)] }),
    ])

    const row = await screen.findByRole('button', { name: /Runner/ })
    fireEvent.click(row)

    const line = screen.getByText(longUrl, { exact: false }).closest('[data-slot="delegation-text"]')
    // `overflow-wrap: anywhere` is inherited from the block that holds the words; `min-w-0` is what lets that block, and
    // every flex ancestor of it, shrink inside the row instead of pushing the panel wider.
    expect(line).toHaveClass('min-w-0')
    expect(line).toHaveClass('break-words')
    expect(line).toHaveClass('[overflow-wrap:anywhere]')
    expect(line?.closest('section')).toHaveClass('min-w-0')
  })

  it('keeps a code block and a tool call’s arguments inside their own block', async () => {
    await show([
      delegation('running', 'Runner', 'running', {
        messages: [
          message(2, 'a fence', {
            blocks: [{ type: 'text', text: '```bash\nls\n```' }],
          }),
          message(3, 'a call', {
            blocks: [{ type: 'toolCall', callId: 'bash-1', name: 'bash', arguments: `{"command":"${'b'.repeat(300)}"}` }],
          }),
        ],
      }),
    ])

    fireEvent.click(await screen.findByRole('button', { name: /Runner/ }))

    // Streamdown renders the fence as a `pre`; the block it sits in gives it its own horizontal scroll.
    const fenced = document.body.querySelector('pre')
    expect(fenced).not.toBeNull()
    expect(fenced?.closest('[data-slot="delegation-text"]')).toHaveClass('[&_pre]:overflow-x-auto')

    const argument = screen.getByText(/"command"/)
    expect(argument).toHaveClass('min-w-0')
    expect(argument).toHaveClass('break-all')
    expect(screen.getByText('ls')).toBeInTheDocument()
  })
})

describe('the watch button in the sub agents panel', () => {
  it('offers the agent terminal on a child’s running bash call, and names its run', async () => {
    const onWatchRun = vi.fn()
    openThread(thread.id)
    render(<DelegationsPanel thread={thread} onWatchRun={onWatchRun} />)
    await waitFor(() => expect(FakeStream.opened[0]).toBeDefined())

    const live: ChatLive = {
      blocks: [{ type: 'toolCall', callId: 'bash-1', name: 'bash', arguments: '{"command":"pnpm test"}' }],
      tools: [{
        id: 'bash-1',
        name: 'bash',
        status: 'running',
        output: 'running tests',
        droppedBytes: 0,
        droppedLines: 0,
        diagnostics: [],
        question: null,
        approval: null,
      }],
      turns: 1,
      compacting: 0,
      failure: null,
    }
    FakeStream.opened[0]?.emit(frame([delegation('running', 'Runner', 'running', { live })]))

    const card = await screen.findByRole('region', { name: 'Delegation to Runner' })
    fireEvent.click(within(card).getByRole('button', { name: /Runner/ }))
    fireEvent.click(within(card).getByRole('button', { name: 'Watch this run in the agent terminal' }))

    expect(onWatchRun).toHaveBeenCalledWith('call-bash-1')
  })
})

describe('a child parked on a person', () => {
  it('reads as waiting rather than running while its call waits at the gate', async () => {
    await show([
      delegation('running', 'Runner', 'running', {
        live: {
          ...NO_LIVE,
          tools: [{
            id: 'call-1',
            name: 'bash',
            status: 'sleeping',
            output: null,
            droppedBytes: 0,
            droppedLines: 0,
            diagnostics: [],
            question: null,
            approval: { tool: 'bash', arguments: '{"command":"rm -rf build"}', reason: 'outside the workspace' },
          }],
        },
      }),
    ])

    const card = await screen.findByRole('region', { name: 'Delegation to Runner' })
    expect(within(card).getByText('waiting', { selector: '[data-slot="badge"]' })).toBeInTheDocument()
  })
})

describe('a sub agent’s approval in the panel', () => {
  it('is answered through the thread’s approval route once the child is opened', async () => {
    const posts: { url: string; body: unknown }[] = []
    const reads = vi.mocked(fetch).getMockImplementation()
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (init?.method !== 'POST') return reads?.(input, init)
      posts.push({ url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) })

      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ approved: true, decision: 'once' }) })
    }))
    await show([
      delegation('running', 'Runner', 'running', {
        live: {
          ...NO_LIVE,
          tools: [{
            id: 'call-1',
            name: 'bash',
            status: 'sleeping',
            output: null,
            droppedBytes: 0,
            droppedLines: 0,
            diagnostics: [],
            question: null,
            approval: { tool: 'bash', arguments: '{"command":"git push"}', reason: 'pushes to a remote' },
          }],
        },
      }),
    ])

    fireEvent.click(await screen.findByRole('button', { name: /Runner/ }))
    const card = screen.getByRole('region', { name: 'Delegation to Runner' })
    // The card is inside the child's own transcript, unlabelled: the panel already says whose call it is.
    const approval = within(card).getByRole('region', { name: 'Approval needed for bash' })
    fireEvent.click(within(approval).getByRole('button', { name: 'Approve once' }))

    await waitFor(() => expect(posts).toEqual([
      { url: '/threads/thread-1/approvals/call-1', body: { decision: 'once' } },
    ]))
  })
})
