import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatMessage } from '../../lib/chat-api.ts'
import { ChatPane } from './chat-pane.tsx'
import { STREAM_EVENT, resetThreads } from '../../lib/chat-store.ts'

vi.mock('../../lib/chat-api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/chat-api.ts')>()

  return {
    ...actual,
    readThread: async () => ({
      id: '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
      title: 'First',
      projectId: '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e',
      areaId: null,
      environmentId: null,
      agentId: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f',
      permissionMode: 'ask',
      overrides: { modelId: null, thinkingLevel: null },
    }),
    listAgents: async () => [
      {
        id: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f',
        projectId: '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e',
        name: 'General',
        description: '',
        isDefault: true,
        allowAll: true,
        systemPromptAppend: '',
        instructions: '',
        modelId: null,
        thinkingLevel: 'low',
      },
      {
        id: '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80',
        projectId: '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e',
        name: 'Reviewer',
        description: 'Reviews one focused change',
        isDefault: false,
        allowAll: false,
        systemPromptAppend: '',
        instructions: '',
        modelId: 'deepseek:kimi-k3',
        thinkingLevel: 'low',
      },
    ],
  }
})

vi.mock('../../lib/subagent-api.ts', () => ({
  listSubagents: async () => [],
}))

/** The budget banner reads the project's month; without a cap it draws nothing, which the transcript cases want. */
vi.mock('../../lib/usage-api.ts', () => ({
  readProjectUsage: async () => ({
    projectId: '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e',
    since: '2026-05-01T00:00:00.000Z',
    totals: {
      calls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      billedTokens: 0,
      costUsd: 0,
      pricedCalls: 0,
    },
    models: [],
    agents: [],
    budget: null,
    assessment: { level: 'none', kind: null, limit: null, used: 0, share: null },
  }),
  setProjectBudget: async () => {
    throw new Error('the transcript does not set a budget')
  },
}))

vi.mock('../../lib/provider-api.ts', () => ({
  // The one merged list: a model's key is what an agent names, and every account that offers it is behind the route.
  listProviderModels: async () => [
    {
      key: 'deepseek:deepseek-v4.1-flash',
      id: 'deepseek:deepseek-v4.1-flash',
      vendor: 'deepseek',
      name: 'DeepSeek Flash',
      active: true,
      contextWindow: 1000,
      maxOutput: 100,
      costClass: 'exact',
      offerings: [],
      route: { tiers: [], isDefault: true },
    },
    {
      key: 'deepseek:kimi-k3',
      id: 'deepseek:kimi-k3',
      vendor: 'deepseek',
      name: 'Kimi K3',
      active: true,
      contextWindow: 1000,
      maxOutput: 100,
      costClass: 'exact',
      offerings: [],
      route: { tiers: [], isDefault: true },
    },
  ],
}))

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
const REVIEWER_ID = '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80'
const OVERRIDES = { modelId: null, thinkingLevel: null }

/** The stream the pane opens: the store only needs a listener table and an explicit frame emitter. */
class FakeStream {
  static readonly opened: FakeStream[] = []
  readonly listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>()

  constructor(_url: string) {
    FakeStream.opened.push(this)
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  close(): void {}

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent<string>)
    }
  }
}

const reply = (body: unknown, ok = true) =>
  Promise.resolve({ ok, json: () => Promise.resolve(body) })

const stream = () => FakeStream.opened[0]

const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }

const chatMessage = (
  id: number,
  role: ChatMessage['role'],
  text: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role,
  text,
  blocks: text === '' ? [] : [{ type: 'text', text }],
  stopReason: role === 'assistant' ? 'stop' : null,
  errorMessage: null,
  reason: null,
  ...overrides,
})

const threadResponse = (thinkingLevel: 'high' | null) => ({
  id: THREAD_ID,
  title: 'First',
  projectId: '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e',
  agentId: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f',
  overrides: { ...OVERRIDES, thinkingLevel },
})

/** The composer's menus are the app's dropdown: a click on the trigger, then on the item. Keyboard-opened here. */
const openMenu = (trigger: HTMLElement): void => {
  fireEvent.keyDown(trigger, { key: 'Enter' })
}

/** A stream frame is the whole visible state, not just the lines: tools, model and spend travel with it. */
const frame = (messages: ChatMessage[], tools: unknown[] = []) => ({
  messages,
  tools,
  run: null,
  usage: NO_USAGE,
})

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeStream)
  FakeStream.opened.length = 0
})

afterEach(() => {
  resetThreads()
  vi.unstubAllGlobals()
})

describe('ChatPane', () => {
  it('prints what each answer cost under it, from the frame the answer arrived in', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => {
      expect(FakeStream.opened).toHaveLength(1)
    })

    stream()?.emit(STREAM_EVENT, frame([
      chatMessage(4, 'assistant', 'a costly answer', {
        spend: { input: 1_200, output: 340, billedTokens: 1_540, costUsd: 0.004 },
      }),
      chatMessage(5, 'user', 'and a cheap question'),
    ]))

    expect(await screen.findByText('1.2k in · 340 out · $0.004')).toBeInTheDocument()
    // One line, on the answer: the person's own message is not a spend.
    expect(screen.getAllByLabelText('Tokens and cost of this turn')).toHaveLength(1)
  })

  it('shows a permission mode change as a divider, amber while calls run unasked', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => {
      expect(FakeStream.opened).toHaveLength(1)
    })

    stream()?.emit(STREAM_EVENT, frame([
      chatMessage(4, 'permission', 'Auto-approve on — every tool call that needs approval now runs without asking'),
      chatMessage(5, 'permission', 'Auto-approve off — a tool call that needs approval asks again'),
    ]))

    const on = await screen.findByText('Auto-approve on — every tool call that needs approval now runs without asking')
    // The line a reader scans for when asking "why did that command run without a card?" is not a quiet one.
    expect(on.parentElement?.className).toContain('amber')
    const off = screen.getByText('Auto-approve off — a tool call that needs approval asks again')
    expect(off.parentElement?.className).not.toContain('amber')
  })

  it('opens the thread, shows its newest page and follows the stream', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        reply({
          messages: [chatMessage(4, 'assistant', 'earlier answer')],
          nextCursor: null,
        }),
      ),
    )

    render(<ChatPane threadId={THREAD_ID} />)

    expect(await screen.findByText('earlier answer')).toBeInTheDocument()

    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(4, 'assistant', 'earlier answer'),
        chatMessage(5, 'user', 'a question'),
      ]),
    )

    expect(await screen.findByText('a question')).toBeInTheDocument()
  })

  it('says what a turn changed under the answer that made it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        // Two turns are stored; only the one whose answer is on screen gets a chip.
        if (url.endsWith('/snapshots')) {
          return reply({
            snapshots: [
              {
                sha: 'abc123',
                turn: 2,
                at: '2026-12-02T10:21:00+00:00',
                answer: 4,
                diff: { changed: 2, added: 1, deleted: 0 },
              },
              {
                sha: 'def456',
                turn: 1,
                at: '2026-12-02T10:20:00+00:00',
                answer: 99,
                diff: { changed: 1, added: 0, deleted: 0 },
              },
            ],
          })
        }

        return reply({
          messages: [chatMessage(4, 'assistant', 'earlier answer'), chatMessage(5, 'user', 'a question')],
          nextCursor: null,
        })
      }),
    )

    render(<ChatPane threadId={THREAD_ID} />)

    expect(await screen.findByText('earlier answer')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Review the 3 files turn 2 changed/ })).toHaveTextContent(
      '3 files changed',
    )
    expect(screen.getAllByRole('button', { name: /Review the .* turn / })).toHaveLength(1)
  })

  it('says the transcript may be out of date while the stream is down', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())
    stream()?.emit('error', {})

    expect(await screen.findByRole('status')).toHaveTextContent('Reconnecting')
  })

  it('shows how long a tool that is still running has been running', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(STREAM_EVENT, {
      ...frame([]),
      live: {
        blocks: [],
        tools: [
          {
            id: 'call_1',
            name: 'bash',
            status: 'running',
            output: 'npm install',
            droppedBytes: 0,
            droppedLines: 0,
            diagnostics: [],
            question: null,
        approval: null,
          },
        ],
        turns: 1,
        compacting: 0,
        failure: null,
      },
    })

    expect(await screen.findByText('bash')).toBeInTheDocument()
    expect(screen.getByText('0s')).toBeInTheDocument()
  })

  it('says how long a connected stream has been silent once it passes three pings', async () => {
    // Only the clock is faked: the pane's own tick is a real interval, so it re-renders while the test waits.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())
    stream()?.emit('open', {})

    vi.setSystemTime(Date.now() + 60_000)

    expect(await screen.findByRole('status', {}, { timeout: 3000 })).toHaveTextContent('No update for')
    vi.useRealTimers()
  })

  it('shows the run tool calls under the reply', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => reply({ messages: [chatMessage(4, 'assistant', 'done')], nextCursor: null })),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    await screen.findByText('done')

    stream()?.emit(
      STREAM_EVENT,
      frame(
        [chatMessage(4, 'assistant', 'done')],
        [
          {
            id: 'call_1',
            entryId: 99,
            name: 'read',
            arguments: '{"path":"README.md"}',
            status: 'ok',
            result: '# Cake',
            durationMs: 12,
          },
        ],
      ),
    )

    expect(await screen.findByText('read')).toBeInTheDocument()
    expect(screen.getByText('12 ms')).toBeInTheDocument()
  })

  it('renders committed thinking, its tool row and text in order inside the assistant turn', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(
      STREAM_EVENT,
      frame(
        [
          chatMessage(4, 'assistant', 'committed final text', {
            blocks: [
              { type: 'thinking', text: 'committed reasoning', redacted: false },
              { type: 'toolCall', callId: 'call_1', name: 'read', arguments: '{"path":"README.md"}' },
              { type: 'text', text: 'committed final text' },
            ],
          }),
          chatMessage(5, 'assistant', 'later answer'),
        ],
        [
          {
            id: 'call_1',
            entryId: 4,
            name: 'read',
            arguments: '{"path":"README.md"}',
            status: 'ok',
            result: '# Cake',
            durationMs: 12,
          },
        ],
      ),
    )

    const thinking = await screen.findByRole('button', { name: 'Thought for a few seconds' })
    expect(screen.queryByText('committed reasoning')).not.toBeInTheDocument()
    fireEvent.click(thinking)
    expect(await screen.findByText('committed reasoning')).toBeInTheDocument()

    const transcript = screen.getByLabelText('Transcript').textContent ?? ''
    expect(transcript.indexOf('committed reasoning')).toBeLessThan(transcript.indexOf('read'))
    expect(transcript.indexOf('read')).toBeLessThan(transcript.indexOf('committed final text'))
    expect(transcript.indexOf('committed final text')).toBeLessThan(transcript.indexOf('later answer'))
  })

  it('shows a switch as a divider rather than a message from either side', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await screen.findByRole('button', { name: 'Agent: General' })

    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(5, 'user', 'a question'),
        chatMessage(6, 'switch', 'Reviewer'),
        chatMessage(7, 'assistant', 'a review'),
      ]),
    )

    expect(await screen.findByText('Switched to Reviewer')).toBeInTheDocument()
    // The divider is its own line: no bubble, and nothing the transcript shows as typed or answered.
    expect(screen.queryByText('Reviewer')).not.toBeInTheDocument()
  })

  it('shows a decision at a tool gate as its own divider, in the transcript the decision was made in', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await screen.findByRole('button', { name: 'Agent: General' })

    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(5, 'user', 'push the branch'),
        {
          ...chatMessage(6, 'approval', 'Denied bash · that remote is a mirror'),
          approval: { tool: 'bash', decision: 'deny', reason: 'that remote is a mirror' },
        },
        chatMessage(7, 'assistant', 'I will not push there'),
      ]),
    )

    expect(await screen.findByText('Denied bash · that remote is a mirror')).toBeInTheDocument()
    const transcript = screen.getByLabelText('Transcript')
    // The audit line sits where it happened: after the ask, before the answer that worked around it.
    expect(transcript.textContent?.indexOf('push the branch')).toBeLessThan(
      transcript.textContent?.indexOf('Denied bash') ?? -1,
    )
    expect(transcript.textContent?.indexOf('Denied bash')).toBeLessThan(
      transcript.textContent?.indexOf('I will not push there') ?? -1,
    )
  })

  it('shows a finished job as a card, not as words the person typed', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(5, 'user', 'run the tests'),
        chatMessage(6, 'job', 'Background job 7 finished: bash: pnpm test\n\nall green', {
          job: { id: 7, tool: 'bash', label: 'bash: pnpm test', failed: false },
        }),
      ]),
    )

    const summary = await screen.findByText('Background job 7 finished · bash: pnpm test')
    expect(summary).toBeInTheDocument()
    // The output is the card's own text, and the line is not a user bubble with it inside.
    expect(summary.closest('details')?.textContent).toContain('all green')
    expect(screen.queryByText('run the tests')).toBeInTheDocument()
  })

  it('says which overrides a switch had to clear', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? reply({
              ...threadResponse(null),
              agentId: REVIEWER_ID,
              overrides: { ...OVERRIDES, modelId: null },
              clearedOverrides: ['modelId'],
            })
          : reply({ messages: [], nextCursor: null }),
      ),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    openMenu(await screen.findByRole('button', { name: 'Agent: General' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Reviewer/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This conversation’s model setting no longer applies here, so it was cleared.',
    )
  })

  it('shows a compaction as a collapsed context row rather than a user bubble', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(4, 'compaction', 'the exact **summary**', { reason: 'threshold' }),
      ]),
    )

    const trigger = await screen.findByText('Context compacted (threshold)')
    const details = trigger.closest('details')
    expect(details).not.toBeNull()
    expect(details).not.toHaveAttribute('open')
    expect(details?.querySelector('[data-slot="bubble"]')).toBeNull()
  })

  it('renders recorded system context collapsed and expands the exact prompt text', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(8, 'context', '', {
          sections: [{ key: 'cake-system', text: 'The exact Cake base prompt.' }],
          toolsAdded: ['read', 'web_fetch'],
          toolsRemoved: [],
        }),
      ]),
    )

    expect(await screen.findByText('Context sent')).toBeInTheDocument()
    const promptLabel = screen.getByText('System prompt')
    const promptDetails = promptLabel.closest('details')
    expect(promptDetails).not.toHaveAttribute('open')
    fireEvent.click(promptLabel)
    expect(await screen.findByText('The exact Cake base prompt.')).toBeInTheDocument()

    expect(screen.getByText('Tools offered: read, web_fetch')).toBeInTheDocument()
  })

  it('shows the reminder under the user line, collapsed, and keeps the bubble to what was typed', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    const reminder = 'Tools: read (Read the contents of a file.)\n\nSub agents: Reviewer (id)'
    stream()?.emit(
      STREAM_EVENT,
      frame([chatMessage(4, 'user', 'What does this repository do?', { reminder })]),
    )

    const bubble = await screen.findByText('What does this repository do?')
    // The bubble is what the person typed, not the message the model received.
    expect(bubble.closest('[data-slot="bubble-content"]')?.textContent).toBe('What does this repository do?')
    expect(bubble.textContent).not.toContain('Tools:')

    const row = screen.getByText('Reminder').closest('details')
    expect(row).not.toBeNull()
    expect(row).not.toHaveAttribute('open')
    // Not part of the bubble, and directly after the line it belongs to.
    expect(row?.closest('[data-slot="bubble-content"]')).toBeNull()
    expect(bubble.compareDocumentPosition(row as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(screen.getByText('Reminder'))
    expect(row?.querySelector('pre')?.textContent).toBe(reminder)
  })

  it('shows the context a request carried before the line that triggered it, in the order the model reads them', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    // Durable stores the request's system entry after the user's line, in the same commit.
    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(4, 'user', 'Hello there'),
        chatMessage(5, 'context', '', {
          sections: [{ key: 'cake-system', text: 'Base prompt.' }],
          toolsAdded: [],
          toolsRemoved: [],
        }),
        chatMessage(6, 'assistant', 'Hi!'),
      ]),
    )

    const context = await screen.findByText('Context sent')
    const question = screen.getByText('Hello there')
    const answer = screen.getByText('Hi!')
    expect(context.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(question.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows a committed assistant error above its answer', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(
      STREAM_EVENT,
      frame([
        chatMessage(4, 'assistant', 'partial answer', {
          stopReason: 'error',
          errorMessage: 'provider disconnected',
        }),
      ]),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('provider disconnected')
    expect(screen.getByText('partial answer')).toBeInTheDocument()
  })

  it('marks an unresolved committed tool call when no run is active', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(
      STREAM_EVENT,
      frame(
        [
          chatMessage(4, 'assistant', '', {
            blocks: [
              { type: 'toolCall', callId: 'call_1', name: 'read', arguments: '{"path":"README.md"}' },
            ],
          }),
        ],
        [
          {
            id: 'call_1',
            entryId: 4,
            name: 'read',
            arguments: '{"path":"README.md"}',
            status: 'running',
            result: null,
            durationMs: null,
          },
        ],
      ),
    )

    expect(await screen.findByText('No result recorded')).toBeInTheDocument()
    expect(screen.queryByText('Running…')).not.toBeInTheDocument()
  })

  it('shows reasoning, the partial answer and a running call while the run is in flight', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => {
      expect(stream()).toBeDefined()
    })

    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: {
        blocks: [
          { type: 'thinking', text: 'weighing the two layouts', redacted: false },
          { type: 'text', text: 'the answer so far' },
          { type: 'toolCall', callId: 'call_9', name: 'grep', arguments: '{"pattern":"shimmer"}' },
          { type: 'text', text: 'text after the call' },
        ],
        tools: [
          {
            id: 'call_9',
            name: 'grep',
            status: 'running',
            output: 'styles hit: .shimmer',
            droppedBytes: 0,
            droppedLines: 0,
            diagnostics: [],
            question: null,
        approval: null,
          },
        ],
        turns: 1,
        compacting: 0,
        failure: null,
      },
    })

    expect(await screen.findByText('weighing the two layouts')).toBeInTheDocument()
    expect(await screen.findByText('the answer so far')).toBeInTheDocument()
    expect(screen.getByText('styles hit: .shimmer')).toBeInTheDocument()
    const transcript = screen.getByLabelText('Transcript').textContent ?? ''
    expect(transcript.indexOf('styles hit: .shimmer')).toBeLessThan(transcript.indexOf('text after the call'))
  })

  it('shows a sent line immediately and replaces it with the stored entry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? reply({ submissionId: 'sub_1' })
          : reply({ messages: [], nextCursor: null }),
      ),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(screen.getByLabelText('Message')).toBeEnabled())

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello there' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(await screen.findByText('Sending')).toBeInTheDocument()
    expect(screen.getByText('hello there')).toBeInTheDocument()

    stream()?.emit(STREAM_EVENT, frame([chatMessage(11, 'user', 'hello there')]))

    await waitFor(() => expect(screen.queryByText('Sending')).not.toBeInTheDocument())
    expect(screen.getByText('hello there')).toBeInTheDocument()
  })

  it('marks a failed send and sends it again on retry', async () => {
    let posts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return reply({ messages: [], nextCursor: null })

        posts += 1
        return posts === 1
          ? reply({ error: { message: 'the agent is unavailable' } }, false)
          : reply({ submissionId: 'sub_2' })
      }),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(screen.getByLabelText('Message')).toBeEnabled())

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'again' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(await screen.findByText('Not sent')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(screen.queryByText('Not sent')).not.toBeInTheDocument())
    expect(posts).toBe(2)
  })

  it('keeps a failed line where it was sent rather than at the bottom', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? reply({ error: { message: 'the agent is unavailable' } }, false)
          : reply({ messages: [], nextCursor: null }),
      ),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    const sent = [
      chatMessage(4, 'assistant', 'the first answer'),
      chatMessage(5, 'user', 'a question'),
    ]
    stream()?.emit(STREAM_EVENT, frame(sent))
    await screen.findByText('a question')

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'the failed follow-up' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(await screen.findByText('Not sent')).toBeInTheDocument()

    stream()?.emit(STREAM_EVENT, frame([...sent, chatMessage(6, 'assistant', 'a later answer')]))
    await screen.findByText('a later answer')

    const transcript = screen.getByLabelText('Transcript').textContent ?? ''
    expect(transcript.indexOf('the failed follow-up')).toBeGreaterThan(transcript.indexOf('a question'))
    expect(transcript.indexOf('the failed follow-up')).toBeLessThan(transcript.indexOf('a later answer'))
  })

  it('does not show the working indicator for a line that never reached a run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? reply({ error: { message: 'the agent is unavailable' } }, false)
          : reply({ messages: [], nextCursor: null }),
      ),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'still here' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

    expect(await screen.findByText('Not sent')).toBeInTheDocument()
    expect(screen.queryByText('Thinking…')).not.toBeInTheDocument()

    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: { blocks: [], tools: [], turns: 0, compacting: 0, failure: null },
    })

    expect(screen.queryByText('Thinking…')).not.toBeInTheDocument()
  })

  it('shows the working indicator while the live state says a run is in flight', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: { blocks: [], tools: [], turns: 1, compacting: 0, failure: null },
    })

    expect(await screen.findByText('Thinking…')).toBeInTheDocument()
  })

  it('offers a stop button only while a run is in flight, and posts to the stop route', async () => {
    const backend = vi.fn((_path: string, _init?: RequestInit) => reply({ messages: [], nextCursor: null }))
    vi.stubGlobal('fetch', backend)

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())
    // An idle conversation has nothing to interrupt.
    expect(screen.queryByRole('button', { name: 'Stop the agent' })).not.toBeInTheDocument()

    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: { blocks: [], tools: [], turns: 1, compacting: 0, failure: null },
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Stop the agent' }))

    await waitFor(() =>
      expect(backend).toHaveBeenCalledWith(
        `/threads/${THREAD_ID}/stop`,
        expect.objectContaining({ method: 'POST' }),
      ),
    )

    // The stream says the run ended, which is what takes the button away again.
    stream()?.emit(STREAM_EVENT, frame([]))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop the agent' })).not.toBeInTheDocument())
  })

  it('shows a clock while a run is in flight, even when the tool publishes nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    // A run whose only commit so far is the tool slot: a silent command, which is exactly when the chat looked dead.
    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: {
        blocks: [],
        tools: [
          {
            id: 'call_sleep',
            name: 'bash',
            status: 'running',
            output: null,
            droppedBytes: 0,
            droppedLines: 0,
            diagnostics: [],
            question: null,
        approval: null,
          },
        ],
        turns: 1,
        compacting: 0,
        failure: null,
      },
    })

    expect(await screen.findByText(/Working for/)).toBeInTheDocument()
  })

  it('stops the clock when the stream that was feeding it goes down', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())

    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: { blocks: [], tools: [], turns: 1, compacting: 0, failure: null },
    })
    expect(await screen.findByText(/Working for/)).toBeInTheDocument()

    // The frame that said the run is in flight may be minutes old once the socket is gone, so the clock stops with it.
    stream()?.emit('error', {})

    await waitFor(() => expect(screen.queryByText(/Working for/)).not.toBeInTheDocument())
  })

  it('renders the question at its tool position, answers an option, and waits instead of thinking', async () => {
    const fetcher = vi.fn((_path: string, init?: RequestInit) =>
      init?.method === 'POST' ? reply({ answered: true }) : reply({ messages: [], nextCursor: null }),
    )
    vi.stubGlobal('fetch', fetcher)

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())
    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: {
        blocks: [
          { type: 'text', text: 'Before' },
          { type: 'toolCall', callId: 'question-1', name: 'ask_user', arguments: '{}' },
          { type: 'text', text: 'After' },
        ],
        tools: [
          {
            id: 'question-1',
            name: 'ask_user',
            status: 'sleeping',
            output: null,
            droppedBytes: 0,
            droppedLines: 0,
            diagnostics: [],
            question: { text: 'Which channel?', options: ['Stable', 'Preview'], allowFreeText: false },
          },
        ],
        turns: 1,
        compacting: 0,
        failure: null,
      },
    })

    expect(await screen.findByText('Which channel?')).toBeInTheDocument()
    expect(screen.getByText('Waiting for your answer')).toBeInTheDocument()
    expect(screen.queryByText('Thinking…')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toBeEnabled()
    const transcript = screen.getByLabelText('Transcript').textContent ?? ''
    expect(transcript.indexOf('Before')).toBeLessThan(transcript.indexOf('Which channel?'))
    expect(transcript.indexOf('Which channel?')).toBeLessThan(transcript.indexOf('After'))

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))

    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        `/threads/${THREAD_ID}/questions/question-1/answer`,
        expect.objectContaining({ body: JSON.stringify({ answer: 'Preview' }) }),
      ),
    )
    expect(await screen.findByText('Answer sent')).toBeInTheDocument()
  })

  it('submits free text to the answer route and shows a send error inline', async () => {
    const fetcher = vi.fn((_path: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? reply({ error: { code: 'QUESTION_ALREADY_ANSWERED', message: 'This question has already been answered.' } }, false)
        : reply({ messages: [], nextCursor: null }),
    )
    vi.stubGlobal('fetch', fetcher)

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => expect(stream()).toBeDefined())
    stream()?.emit(STREAM_EVENT, {
      messages: [],
      tools: [],
      run: null,
      usage: NO_USAGE,
      live: {
        blocks: [{ type: 'toolCall', callId: 'question-2', name: 'ask_user', arguments: '{}' }],
        tools: [
          {
            id: 'question-2',
            name: 'ask_user',
            status: 'sleeping',
            output: null,
            droppedBytes: 0,
            droppedLines: 0,
            diagnostics: [],
            question: { text: 'What should change?', options: [], allowFreeText: true },
          },
        ],
        turns: 1,
        compacting: 0,
        failure: null,
      },
    })

    expect(await screen.findByText('What should change?')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), {
      target: { value: 'Keep the current behavior' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('This question has already been answered.')
    expect(fetcher).toHaveBeenCalledWith(
      `/threads/${THREAD_ID}/questions/question-2/answer`,
      expect.objectContaining({ body: JSON.stringify({ answer: 'Keep the current behavior' }) }),
    )
  })

  it('says why a message was refused for want of a key, and offers the fix', async () => {
    const refusal = new Response(
      JSON.stringify({ error: { code: 'AGENT_NO_KEY', message: 'No OpenCode Go key reaches this agent.' } }),
      { status: 409, headers: { 'content-type': 'application/json' } },
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'POST' ? Promise.resolve(refusal) : reply({ messages: [], nextCursor: null }),
      ),
    )
    const onSetUpKeys = vi.fn()

    render(<ChatPane threadId={THREAD_ID} onSetUpKeys={onSetUpKeys} />)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))

    expect(await screen.findByText(/No OpenCode Go key reaches this agent/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Set up a key' }))
    expect(onSetUpKeys).toHaveBeenCalledOnce()
  })

  it('shows the agent, the model and the thinking level in the composer', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)

    expect(await screen.findByRole('button', { name: 'Agent: General' })).toHaveTextContent('General')
    // One compact control for the model and the thinking level it runs with.
    expect(screen.getByRole('button', { name: 'Model and thinking: DeepSeek Flash, low' })).toHaveTextContent(
      'DeepSeek Flash·low',
    )
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('switches the conversation to another agent from the composer', async () => {
    const backend = vi.fn((_path: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? reply({ ...threadResponse(null), agentId: REVIEWER_ID, clearedOverrides: [] })
        : reply({ messages: [], nextCursor: null }),
    )
    vi.stubGlobal('fetch', backend)

    render(<ChatPane threadId={THREAD_ID} />)
    const picker = await screen.findByRole('button', { name: 'Agent: General' })
    openMenu(picker)
    // The menu names each agent with the description that says what it is for.
    expect(await screen.findByText('Reviews one focused change')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Reviewer/ }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Agent: Reviewer' })).toBeInTheDocument())
    const patch = backend.mock.calls.find((call) => call[1]?.method === 'PATCH')
    expect(patch?.[0]).toBe(`/threads/${THREAD_ID}/agent`)
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ agentId: REVIEWER_ID })
    // The new agent's own default replaces the one the previous agent ran with.
    expect(screen.getByRole('button', { name: /Model and thinking/ })).toHaveTextContent('Kimi K3·low')
  })

  it('closes the composer menus with Escape', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    const picker = await screen.findByRole('button', { name: 'Agent: General' })
    expect(picker).toHaveAttribute('aria-haspopup', 'menu')
    openMenu(picker)
    expect(await screen.findByRole('menuitemradio', { name: /Reviewer/ })).toBeInTheDocument()

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('menuitemradio', { name: /Reviewer/ })).not.toBeInTheDocument())
  })

  it('sets the model and the thinking level from the model menu', async () => {
    const backend = vi.fn((_path: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? reply({ ...threadResponse(null), overrides: { ...OVERRIDES, ...JSON.parse(String(init.body)) } })
        : reply({ messages: [], nextCursor: null }),
    )
    vi.stubGlobal('fetch', backend)

    render(<ChatPane threadId={THREAD_ID} />)
    openMenu(await screen.findByRole('button', { name: /Model and thinking/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Kimi K3' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Model and thinking: Kimi K3, low' })).toBeInTheDocument(),
    )

    openMenu(screen.getByRole('button', { name: /Model and thinking/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Thinking' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'high' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Model and thinking: Kimi K3, high' })).toBeInTheDocument(),
    )

    // No key menu: which account pays is a property of the model, so the conversation names a model and nothing else.
    expect(screen.queryByRole('menuitem', { name: 'Key' })).toBeNull()
    expect(backend.mock.calls.filter((call) => call[1]?.method === 'PATCH').map((call) => JSON.parse(String(call[1]?.body)))).toEqual([
      { modelId: 'deepseek:kimi-k3' },
      { thinkingLevel: 'high' },
    ])
  })

  it('hands a setting back to the agent default with null', async () => {
    const backend = vi.fn((_path: string, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return reply({ messages: [], nextCursor: null })
      const body = JSON.parse(String(init.body)) as Record<string, unknown>

      return reply({
        ...threadResponse(null),
        overrides: {
          modelId: body['modelId'] === undefined ? 'deepseek:kimi-k3' : body['modelId'],
          thinkingLevel: body['thinkingLevel'] === undefined ? 'high' : body['thinkingLevel'],
        },
      })
    })
    vi.stubGlobal('fetch', backend)

    render(<ChatPane threadId={THREAD_ID} />)
    openMenu(await screen.findByRole('button', { name: /Model and thinking/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Agent default (deepseek:deepseek-v4.1-flash)' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Model and thinking/ })).toHaveTextContent('DeepSeek Flash'),
    )
    const patch = backend.mock.calls.find((call) => call[1]?.method === 'PATCH')
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ modelId: null })
  })

  it('shows a run settings refusal and puts the label back', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? reply({ error: { code: 'AGENT_MODEL_NOT_ALLOWED', message: 'That setting is not allowed here.' } }, false)
          : reply({ messages: [], nextCursor: null }),
      ),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    openMenu(await screen.findByRole('button', { name: /Model and thinking/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Kimi K3' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('That setting is not allowed here.')
    expect(screen.getByRole('button', { name: 'Model and thinking: DeepSeek Flash, low' })).toBeEnabled()
  })

  it('puts the agent back when the switch is refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? reply({ error: { code: 'AGENT_ARCHIVED', message: 'That agent is no longer available.' } }, false)
          : reply({ messages: [], nextCursor: null }),
      ),
    )

    render(<ChatPane threadId={THREAD_ID} />)
    openMenu(await screen.findByRole('button', { name: 'Agent: General' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Reviewer/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('That agent is no longer available.')
    expect(screen.getByRole('button', { name: 'Agent: General' })).toBeInTheDocument()
  })

  it('keeps the todo list out of the chat: the panel is the one place it is read', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ messages: [], nextCursor: null })))

    render(<ChatPane threadId={THREAD_ID} />)
    await waitFor(() => {
      expect(FakeStream.opened).toHaveLength(1)
    })

    stream()?.emit(STREAM_EVENT, {
      ...frame([chatMessage(4, 'assistant', 'the list is over there')]),
      todos: {
        items: [{
          id: 2,
          position: 0,
          title: 'Fix ERC wiring',
          detail: '',
          status: 'in_progress',
          checks: [],
          results: {},
          verifiedAt: null,
          assignee: {
            delegationId: 'delegation-1',
            subagentId: 'subagent-1',
            name: 'Build',
            status: 'running',
            startedAt: 1_000,
            finishedAt: null,
            summary: null,
          },
          startedAt: 1_000,
          finishedAt: null,
          outcome: '',
        }],
        done: 0,
        total: 1,
        failingChecks: 0,
      },
    })

    expect(await screen.findByText('the list is over there')).toBeInTheDocument()
    // What the strip above the composer used to say, and the way into the tab it offered.
    expect(screen.queryByText(/0\/1 done/)).not.toBeInTheDocument()
    expect(screen.queryByTitle('Open the Todos tab')).not.toBeInTheDocument()
  })

  it('asks for no conversation when no thread is selected', () => {
    render(<ChatPane threadId={null} />)

    expect(screen.getByText('No conversation open')).toBeInTheDocument()
  })
})
