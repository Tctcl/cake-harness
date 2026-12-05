import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatDelegation, ChatLiveTool } from '../../lib/chat-api.ts'
import { PendingApprovals, childApprovalsOf } from './pending-approvals.tsx'

/**
 * A sub agent's approval card is drawn in its own transcript, inside the sidebar. The owner reading the chat saw the
 * banner "the agent is waiting for your approval" and no card anywhere, so the card is offered here as well, labelled
 * with the sub agent's name and answered through the thread's own route.
 */

const liveTool = (overrides: Partial<ChatLiveTool> & Pick<ChatLiveTool, 'id' | 'name'>): ChatLiveTool => ({
  status: 'sleeping',
  output: null,
  droppedBytes: 0,
  droppedLines: 0,
  diagnostics: [],
  question: null,
  approval: null,
  ...overrides,
})

const delegation = (overrides: Partial<ChatDelegation> & Pick<ChatDelegation, 'id' | 'subagentName'>): ChatDelegation => ({
  subagentId: 'subagent-1',
  startedAt: 0,
  finishedAt: null,
  status: 'running',
  worktreePath: null,
  worktreeBranch: null,
  todoItemId: null,
  todos: { items: [], done: 0, total: 0, failingChecks: 0 },
  live: { blocks: [], tools: [], turns: 1, compacting: 0, failure: null },
  messages: [],
  ...overrides,
})

const CARD = {
  tool: 'bash',
  arguments: '{"command":"git push origin main"}',
  reason: 'pushes to a remote',
}

interface Call {
  readonly url: string
  readonly method: string
  readonly body: unknown
}

const stubFetch = (): Call[] => {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    })

    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ approved: true, decision: 'once' }) })
  }))

  return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('childApprovalsOf', () => {
  it('takes the calls of a child conversation that hold a card, and only those', () => {
    const waiting = delegation({
      id: 'delegation-1',
      subagentName: 'Reviewer',
      live: {
        blocks: [],
        turns: 1,
        compacting: 0,
        failure: null,
        tools: [
          liveTool({ id: 'call-1', name: 'read', status: 'done' }),
          // A call parked on a child task, or running, holds no card: it is not a question.
          liveTool({ id: 'call-2', name: 'delegate', status: 'waiting' }),
          liveTool({ id: 'call-3', name: 'bash', status: 'sleeping', approval: CARD }),
        ],
      },
    })

    expect(childApprovalsOf([waiting])).toEqual([
      { callId: 'call-3', subagentName: 'Reviewer', card: CARD },
    ])
  })

  it('says nothing for a tree with nothing pending', () => {
    expect(childApprovalsOf([delegation({ id: 'delegation-1', subagentName: 'Reviewer' })])).toEqual([])
    expect(childApprovalsOf([])).toEqual([])
  })
})

describe('the pending approvals of a conversation', () => {
  it('draws a sub agent card in the main chat, labelled with its name', () => {
    render(
      <PendingApprovals
        threadId="thread-1"
        delegations={[
          delegation({
            id: 'delegation-1',
            subagentName: 'Reviewer',
            live: {
              blocks: [],
              turns: 1,
              compacting: 0,
              failure: null,
              tools: [liveTool({ id: 'call-3', name: 'bash', approval: CARD })],
            },
          }),
        ]}
      />,
    )

    expect(screen.getByRole('region', { name: 'Approval needed from Reviewer for bash' })).toBeInTheDocument()
    expect(screen.getByText('Reviewer is waiting for your approval of bash')).toBeInTheDocument()
    expect(screen.getByText('Stopped because it pushes to a remote.')).toBeInTheDocument()
    expect(screen.getByText('{"command":"git push origin main"}')).toBeInTheDocument()
  })

  it('answers it through the thread’s own approval route, which searches its sub agents', async () => {
    const calls = stubFetch()
    render(
      <PendingApprovals
        threadId="thread-1"
        delegations={[
          delegation({
            id: 'delegation-1',
            subagentName: 'Reviewer',
            live: {
              blocks: [],
              turns: 1,
              compacting: 0,
              failure: null,
              tools: [liveTool({ id: 'call-3', name: 'bash', approval: CARD })],
            },
          }),
        ]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Approve once' }))

    await waitFor(() => expect(screen.getByText('Approved. The call is running.')).toBeInTheDocument())
    expect(calls).toEqual([
      { url: '/threads/thread-1/approvals/call-3', method: 'POST', body: { decision: 'once' } },
    ])
  })

  it('draws nothing when no child is blocked on a person', () => {
    const { container } = render(
      <PendingApprovals
        threadId="thread-1"
        delegations={[
          delegation({
            id: 'delegation-1',
            subagentName: 'Reviewer',
            live: {
              blocks: [],
              turns: 1,
              compacting: 0,
              failure: null,
              tools: [liveTool({ id: 'call-3', name: 'bash', status: 'running' })],
            },
          }),
        ]}
      />,
    )

    expect(container).toBeEmptyDOMElement()
  })
})
