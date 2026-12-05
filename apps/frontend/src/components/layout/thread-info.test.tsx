import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatDelegation, ChatLive, ChatThread } from '../../lib/chat-api.ts'
import { openThread, resetThreads, STREAM_EVENT } from '../../lib/chat-store.ts'
import { ThreadInfoSidebar } from './thread-info.tsx'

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

const delegation = (id: string, status: ChatDelegation['status']): ChatDelegation => ({
  id,
  subagentId: `subagent-${id}`,
  subagentName: id,
  status,
  startedAt: Date.UTC(2026, 0, 1),
  finishedAt: status === 'running' ? null : Date.UTC(2026, 0, 1, 0, 2),
  worktreePath: null,
  worktreeBranch: null,
  todoItemId: null,
  todos: { items: [], done: 0, total: 0, failingChecks: 0 },
  live: NO_LIVE,
  messages: [],
})

const frame = (overrides: Record<string, unknown> = {}) => ({
  messages: [],
  tools: [],
  run: { model: 'deepseek-v4.1-flash', provider: 'opencode-go', thinkingLevel: 'low' },
  // The ledger's running totals: everything the conversation has ever spent.
  usage: { input: 120_000, output: 4_000, cacheRead: 7_200_000, cacheWrite: 69_972, total: 7_389_972, cost: 3.5 },
  live: NO_LIVE,
  delegations: [],
  ...overrides,
})

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeStream)
  FakeStream.opened.length = 0
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let result: unknown = {}
    if (url.startsWith('/threads/thread-1/messages')) result = { messages: [], nextCursor: null }
    else if (url.endsWith('/agents')) {
      result = {
        agents: [
          {
            id: 'agent-1',
            name: 'Generalist',
            description: '',
            isDefault: true,
            allowAll: true,
            systemPromptAppend: '',
            instructions: '',
            modelId: null,
            thinkingLevel: 'low',
          },
        ],
      }
    } else if (url === '/provider-accounts') {
      result = {
        accounts: [
          {
            id: 'acct-1',
            provider: 'opencode-go',
            providerName: 'OpenCode Go',
            label: 'Work plan',
            authMethod: 'oauth',
            billing: 'subscription',
            status: 'ok',
            statusReason: null,
            config: {},
            expiresAt: null,
            createdAt: '2026-01-01T00:00:00.000Z',
            modelCount: 2,
            costClass: 'estimated',
            quota: null,
          },
        ],
      }
    } else if (url.endsWith('/grants')) result = { tools: [], skills: [] }
    else if (url.endsWith('/mcp')) result = { servers: [] }
    else if (url === '/threads/thread-1' && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { title: string | null }
      result = { ...thread, title: body.title }
    }

    return Promise.resolve({ ok: true, json: () => Promise.resolve(result) })
  }))
})

afterEach(() => {
  resetThreads()
  vi.unstubAllGlobals()
})

describe('ThreadInfoSidebar', () => {
  it('leaves the context and the spend to the Insights tab', async () => {
    openThread(thread.id)
    render(<ThreadInfoSidebar thread={thread} project={null} environmentId={null} onRenamed={() => {}} />)
    await waitFor(() => expect(FakeStream.opened[0]).toBeDefined())

    FakeStream.opened[0]?.emit(
      frame({
        // The latest model call: 6,000 prompt tokens of which 5,700 came from the cache, against a 64k window.
        context: { input: 300, cacheRead: 5_700, cacheWrite: 0, window: 64_000 },
      }),
    )

    // The surroundings stay here; the figures moved to the tab built for them, so nothing is said twice.
    expect(await screen.findByText('deepseek-v4.1-flash')).toBeInTheDocument()
    expect(screen.queryByText('Context')).not.toBeInTheDocument()
    expect(screen.queryByText('Total cost')).not.toBeInTheDocument()
    expect(screen.queryByText('6,000 / 64,000 tokens (9%)')).not.toBeInTheDocument()
  })

  it('names the provider account a run used, instead of its runtime id', async () => {
    openThread(thread.id)
    render(<ThreadInfoSidebar thread={thread} project={null} environmentId={null} onRenamed={() => {}} />)
    await waitFor(() => expect(FakeStream.opened[0]).toBeDefined())

    FakeStream.opened[0]?.emit(
      frame({ run: { model: 'deepseek-v4.1-flash', provider: 'opencode-go~acct-1', thinkingLevel: 'low' } }),
    )

    expect(await screen.findByText('Work plan')).toBeInTheDocument()
    expect(screen.queryByText('opencode-go~acct-1')).not.toBeInTheDocument()
  })

  it('counts the sub agents that are running', async () => {
    openThread(thread.id)
    render(<ThreadInfoSidebar thread={thread} project={null} environmentId={null} onRenamed={() => {}} />)
    await waitFor(() => expect(FakeStream.opened[0]).toBeDefined())

    FakeStream.opened[0]?.emit(
      frame({ delegations: [delegation('one', 'running'), delegation('two', 'done'), delegation('three', 'running')] }),
    )

    expect(await screen.findByText('2 of 3 running')).toBeInTheDocument()
  })

  it('says the model is unknown before the conversation has answered', async () => {
    openThread(thread.id)
    render(<ThreadInfoSidebar thread={thread} project={null} environmentId={null} onRenamed={() => {}} />)
    await waitFor(() => expect(FakeStream.opened[0]).toBeDefined())

    FakeStream.opened[0]?.emit(frame({ run: null, context: null }))

    expect(await screen.findByText('Not run yet')).toBeInTheDocument()
  })

  it('renames the conversation from the panel, since nothing sits above the chat to do it', async () => {
    const onRenamed = vi.fn()
    openThread(thread.id)
    render(<ThreadInfoSidebar thread={thread} project={null} environmentId={null} onRenamed={onRenamed} />)

    fireEvent.click(screen.getByRole('button', { name: 'Rename conversation' }))
    const input = screen.getByRole('textbox', { name: 'Conversation title' })
    fireEvent.change(input, { target: { value: 'Renamed thread' } })
    fireEvent.submit(input)

    await waitFor(() => expect(onRenamed).toHaveBeenCalledWith(expect.objectContaining({ title: 'Renamed thread' })))
  })

  /** The panel only offers snapshots where there is a work tree, so the environment has to be there for this one. */
  const withContainer = () => {
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      let body: unknown = {}
      if (url.endsWith('/snapshots')) {
        body = { snapshots: [{ sha: 'abc123', turn: 3, at: '2026-12-02T10:20:00+00:00', diff: { changed: 2, added: 0, deleted: 1 } }] }
      } else if (url.endsWith('/environments/environment-1')) {
        body = {
          id: 'environment-1',
          name: 'Node',
          kind: 'docker-container',
          folder: '/home/dev/workspace',
          image: 'ghcr.io/tctcl/cake-harness/workspace:1.0.0',
          tooling: [],
          // A stopped container samples nothing, so the card asks for no metrics in this test.
          containerId: null,
          sshPort: 22_000,
          status: 'stopped',
          projects: [],
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        }
      } else if (url.endsWith('/agents')) {
        body = {
          agents: [{
            id: 'agent-1',
            name: 'Generalist',
            description: '',
            isDefault: true,
            allowAll: true,
            systemPromptAppend: '',
            instructions: '',
            modelId: null,
            thinkingLevel: 'low',
          }],
        }
      } else if (url.endsWith('/grants')) body = { tools: [], skills: [] }
      else if (url.endsWith('/mcp')) body = { servers: [] }
      else if (url.endsWith('/ssh')) body = null
      else if (url.includes('/messages')) body = { messages: [], nextCursor: null }

      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
    }))
  }

  it('offers the turns the environment holds', async () => {
    withContainer()
    openThread(thread.id)
    render(<ThreadInfoSidebar thread={thread} project={null} environmentId="environment-1" onRenamed={() => {}} />)

    fireEvent.click(await screen.findByRole('button', { name: /snapshots/iu }))

    expect(await screen.findByText(/turn 3 · /u)).toBeInTheDocument()
    expect(screen.getByText('2 changed, 1 deleted')).toBeInTheDocument()
  })

  it('offers no snapshots for a conversation that runs nowhere', async () => {
    withContainer()
    openThread(thread.id)
    render(<ThreadInfoSidebar
      thread={thread}
      project={null}
      environmentId={null}
      onRenamed={() => {}}
    />)

    // Wait for the panel to settle: the agent and its environment are read before the sections render.
    await waitFor(() => expect(FakeStream.opened[0]).toBeDefined())
    expect(screen.queryByRole('button', { name: /snapshots/iu })).not.toBeInTheDocument()
  })
})
