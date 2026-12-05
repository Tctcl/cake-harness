import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatAgent, ChatThread } from '../../lib/chat-api.ts'
import { RunControls } from './run-controls.tsx'

/**
 * The mode switch under the composer: it says which mode the conversation is in, warns while YOLO is on, and changes
 * the conversation through its own route — the one `routes/threads.test.ts` proves answers.
 */

const thread = (overrides: Partial<ChatThread> = {}): ChatThread => ({
  id: 'thread-1',
  title: null,
  titleSource: 'auto',
  agentId: 'agent-1',
  projectId: null,
  areaId: null,
  environmentId: null,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
  ...overrides,
})

const agent: ChatAgent = {
  id: 'agent-1',
  projectId: null,
  name: 'Build',
  description: '',
  isDefault: true,
  allowAll: true,
  systemPromptAppend: '',
  instructions: '',
  modelId: null,
  thinkingLevel: 'low',
  approvalPolicy: { tools: {}, commands: [], outsideWorkspace: undefined },
}

interface Call {
  readonly url: string
  readonly method: string
  readonly body: unknown
}

const stubFetch = (mode: 'ask' | 'yolo' = 'yolo', autoApproved = 0): Call[] => {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    })

    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ...thread({ permissionMode: mode }), autoApproved }),
    })
  }))

  return calls
}

afterEach(() => vi.unstubAllGlobals())

/** Radix opens its menu on the keyboard, which is also the path a keyboard user takes. */
const openMenu = (trigger: HTMLElement): void => {
  fireEvent.keyDown(trigger, { key: 'Enter' })
}

const renderControls = async (current: ChatThread, calls: Call[]) => {
  const seen: ChatThread[] = []
  render(
    <RunControls
      value={{
        thread: current,
        agent,
        agents: [agent],
        choices: { models: [] },
      }}
      onChange={(next) => {
        seen.push(next.thread)
      }}
      onError={() => {}}
    />,
  )
  void calls

  return seen
}

describe('the permission mode switch', () => {
  it('names the mode the conversation is in, and asks nothing else', async () => {
    const calls = stubFetch()
    await renderControls(thread(), calls)

    expect(screen.getByRole('button', { name: 'Approvals: Ask — tool calls that need approval ask' }))
      .toBeInTheDocument()
    expect(screen.getByText('Ask')).toBeInTheDocument()
  })

  it('warns in the composer while YOLO is on', async () => {
    const calls = stubFetch()
    await renderControls(thread({ permissionMode: 'yolo' }), calls)

    const trigger = screen.getByRole('button', {
      name: 'Approvals: YOLO — tool calls run without asking',
    })
    expect(trigger).toHaveTextContent('YOLO')
    // The warning colour is the point: a YOLO conversation is not one to mistake for a normal one.
    expect(trigger.className).toContain('amber')
  })

  it('switches the conversation through its own route, and says what ran unasked', async () => {
    const calls = stubFetch('yolo', 2)
    const seen = await renderControls(thread(), calls)

    openMenu(screen.getByRole('button', { name: 'Approvals: Ask — tool calls that need approval ask' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /YOLO/ }))

    await waitFor(() => expect(calls).toEqual([
      { url: '/threads/thread-1/permission-mode', method: 'PATCH', body: { mode: 'yolo' } },
    ]))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 waiting calls ran unasked.'))
    // Optimistic first, then what the route answered.
    expect(seen.map((next) => next.permissionMode)).toEqual(['yolo', 'yolo'])
  })

  it('says nothing about waiting calls when there were none, and writes nothing for the current mode', async () => {
    const calls = stubFetch('yolo', 0)
    await renderControls(thread({ permissionMode: 'yolo' }), calls)

    openMenu(screen.getByRole('button', { name: 'Approvals: YOLO — tool calls run without asking' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /YOLO/ }))

    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(calls).toEqual([])
  })
})
