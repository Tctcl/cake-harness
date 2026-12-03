import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatLive, ChatLiveTool } from '../../lib/chat-api.ts'
import { LiveRun } from './live-run.tsx'

const tool = (overrides: Partial<ChatLiveTool> = {}): ChatLiveTool => ({
  id: 'bash-1',
  name: 'bash',
  status: 'running',
  output: null,
  droppedBytes: 0,
  droppedLines: 0,
  diagnostics: [],
  question: null,
  approval: null,
  ...overrides,
})

const liveOf = (tools: readonly ChatLiveTool[]): ChatLive => ({
  blocks: tools.map((each) => ({ type: 'toolCall', callId: each.id, name: each.name, arguments: '{}' })),
  tools,
  turns: 1,
  compacting: 0,
  failure: null,
})

const WATCH = 'Watch this run in the agent terminal'

describe('the watch button on a live bash call', () => {
  it('is there while the command runs, and opens that run', () => {
    const onWatchRun = vi.fn()
    render(<LiveRun live={liveOf([tool()])} streaming threadId="thread-1" onWatchRun={onWatchRun} />)

    fireEvent.click(screen.getByRole('button', { name: WATCH }))

    // The run is named after the tool call, which is what the backend publishes it as.
    expect(onWatchRun).toHaveBeenCalledWith('call-bash-1')
  })

  it('is gone once the call is done', () => {
    render(<LiveRun live={liveOf([tool({ status: 'done' })])} streaming={false} threadId="thread-1" onWatchRun={() => {}} />)

    expect(screen.queryByRole('button', { name: WATCH })).toBeNull()
  })

  it('is not on a tool that has no terminal behind it', () => {
    render(
      <LiveRun
        live={liveOf([tool({ id: 'grep-1', name: 'grep' })])}
        streaming
        threadId="thread-1"
        onWatchRun={() => {}}
      />,
    )

    expect(screen.queryByRole('button', { name: WATCH })).toBeNull()
  })

  it('is absent where there is no agent terminal to open', () => {
    render(<LiveRun live={liveOf([tool()])} streaming threadId="thread-1" />)

    expect(screen.queryByRole('button', { name: WATCH })).toBeNull()
  })

  it('still opens the run on a narrow screen, where the tab never opens itself', () => {
    // The media query the layout reads, answered as a phone would: the auto-open hook leaves the tab closed there.
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))
    const onWatchRun = vi.fn()
    render(<LiveRun live={liveOf([tool()])} streaming threadId="thread-1" onWatchRun={onWatchRun} />)

    fireEvent.click(screen.getByRole('button', { name: WATCH }))

    expect(onWatchRun).toHaveBeenCalledWith('call-bash-1')
  })
})

describe('a call waiting at its approval gate', () => {
  it('shows the approval card in place of the tool row, and the card is where the answer goes', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ approved: true, decision: 'once' }),
    })))
    render(
      <LiveRun
        live={liveOf([
          tool({
            status: 'sleeping',
            approval: { tool: 'bash', arguments: '{"command":"rm -rf build"}', reason: 'deletes a tree recursively' },
          }),
        ])}
        streaming
        threadId="thread-1"
      />,
    )

    expect(screen.getByRole('region', { name: 'Approval needed for bash' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: WATCH })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Approve once' }))
    expect(fetch).toHaveBeenCalledWith(
      '/threads/thread-1/approvals/bash-1',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('is an ordinary tool row again once the call runs', () => {
    render(
      <LiveRun
        live={liveOf([tool({ approval: { tool: 'bash', arguments: '{}', reason: 'pushes to a remote' } })])}
        streaming
        threadId="thread-1"
      />,
    )

    expect(screen.queryByRole('region', { name: 'Approval needed for bash' })).toBeNull()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})
