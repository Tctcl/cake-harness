import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatLiveTool } from './chat-api.ts'
import { AUTO_OPEN_MS, forgetAgentShellAutoOpen, runningBashRuns, useAgentShellAutoOpen } from './agent-shell-tabs.ts'

const tool = (id: string, status: ChatLiveTool['status'], name = 'bash'): ChatLiveTool => ({
  id,
  name,
  status,
  output: null,
  droppedBytes: 0,
  droppedLines: 0,
  diagnostics: [],
  question: null,
  approval: null,
})

beforeEach(() => {
  vi.useFakeTimers()
  forgetAgentShellAutoOpen()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('runningBashRuns', () => {
  it('names the run of every bash call still running, and nothing else', () => {
    expect(
      runningBashRuns([
        tool('call-1', 'running'),
        tool('call-2', 'done'),
        tool('call-3', 'running', 'web_fetch'),
        tool('call-4', 'running'),
      ]),
    ).toEqual(['call-call-1', 'call-call-4'])
  })
})

describe('the agent shell tab opening itself', () => {
  const run = (options: {
    readonly threadId?: string
    readonly runId?: string | null
    readonly open?: boolean
    readonly onOpen?: (runId: string) => void
  }) =>
    renderHook(
      (props: { readonly threadId: string; readonly runId: string | null; readonly open: boolean }) =>
        useAgentShellAutoOpen({
          threadId: props.threadId,
          runId: props.runId,
          open: props.open,
          onOpen: options.onOpen ?? (() => {}),
        }),
      {
        initialProps: {
          threadId: options.threadId ?? 'thread-1',
          runId: options.runId === undefined ? 'call-1' : options.runId,
          open: options.open ?? false,
        },
      },
    )

  it('opens nothing while the run has been going for less than three seconds', () => {
    const opened: string[] = []
    run({ onOpen: (runId) => opened.push(runId) })

    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS - 1)
    })

    expect(opened).toEqual([])
  })

  it('opens the tab once a run is still running after three seconds', () => {
    const opened: string[] = []
    run({ onOpen: (runId) => opened.push(runId) })

    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS)
    })

    expect(opened).toEqual(['call-1'])
  })

  it('never opens a second time for the same conversation, even for a later run', () => {
    const opened: string[] = []
    const hook = run({ onOpen: (runId) => opened.push(runId) })
    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS)
    })

    // The run finished and the user closed the tab; a later call must not reopen it.
    hook.rerender({ threadId: 'thread-1', runId: null, open: false })
    hook.rerender({ threadId: 'thread-1', runId: 'call-2', open: false })
    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS * 2)
    })

    expect(opened).toEqual(['call-1'])
  })

  it('opens for a second conversation, which has not had its turn yet', () => {
    const opened: string[] = []
    const hook = run({ onOpen: (runId) => opened.push(runId) })
    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS)
    })

    hook.rerender({ threadId: 'thread-2', runId: 'call-9', open: false })
    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS)
    })

    expect(opened).toEqual(['call-1', 'call-9'])
  })

  it('opens nothing when the run ends before the delay', () => {
    const opened: string[] = []
    const hook = run({ onOpen: (runId) => opened.push(runId) })

    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS - 500)
    })
    hook.rerender({ threadId: 'thread-1', runId: null, open: false })
    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS * 2)
    })

    expect(opened).toEqual([])
  })

  it('follows a new run at once when the tab is already open', () => {
    const opened: string[] = []
    const hook = run({ open: true, onOpen: (runId) => opened.push(runId) })

    expect(opened).toEqual(['call-1'])
    hook.rerender({ threadId: 'thread-1', runId: 'call-2', open: true })
    expect(opened).toEqual(['call-1', 'call-2'])

    // The same run on the next frame is not a second activation.
    hook.rerender({ threadId: 'thread-1', runId: 'call-2', open: true })
    expect(opened).toEqual(['call-1', 'call-2'])
  })
})

describe('the agent shell tab on a narrow screen', () => {
  /** What the media query the layout reads answers: only `matches` matters to `useNarrowScreen`. */
  const narrowScreen = (matches: boolean): void => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))
  }

  const run = (options: { readonly open?: boolean; readonly onOpen?: (runId: string) => void }) =>
    renderHook(
      (props: { readonly open: boolean }) =>
        useAgentShellAutoOpen({
          threadId: 'thread-1',
          runId: 'call-1',
          open: props.open,
          onOpen: options.onOpen ?? (() => {}),
        }),
      { initialProps: { open: options.open ?? false } },
    )

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('never opens itself, because the panel would cover the conversation it took over', () => {
    narrowScreen(true)
    const opened: string[] = []
    run({ onOpen: (runId) => opened.push(runId) })

    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS * 4)
    })

    expect(opened).toEqual([])
  })

  it('still follows the agent once the Watch button has opened the tab', () => {
    narrowScreen(true)
    const opened: string[] = []
    run({ open: true, onOpen: (runId) => opened.push(runId) })

    // The tab is open because someone asked for it: following a run is not opening one.
    expect(opened).toEqual(['call-1'])
  })

  it('opens itself again on a wide screen, which is where a tab beside the chat fits', () => {
    narrowScreen(false)
    const opened: string[] = []
    run({ onOpen: (runId) => opened.push(runId) })

    act(() => {
      vi.advanceTimersByTime(AUTO_OPEN_MS)
    })

    expect(opened).toEqual(['call-1'])
  })
})
