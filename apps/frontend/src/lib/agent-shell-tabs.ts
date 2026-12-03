import { useEffect, useRef } from 'react'

import type { ChatLiveTool } from './chat-api.ts'
import { runIdOfCall } from './agent-runs-api.ts'
import { useNarrowScreen } from './use-narrow-screen.ts'

/**
 * The agent shell tab opening itself.
 *
 * A command that finishes in a second is not worth a tab nobody asked for, so the tab only appears when a run is still
 * going after a few seconds: then something is worth watching, and the chat alone would not show it. Once per
 * conversation: closing the tab is an answer, and reopening it on the next call would ignore that. After that the tab
 * only follows the agent if it is already open.
 *
 * A narrow screen never opens it: there the panel covers the conversation rather than sitting beside it, so a tab
 * nobody asked for would hide the chat for as long as the command runs. The Watch button is the way in there.
 */

/** How long a run has to still be running before its output is worth a tab. */
export const AUTO_OPEN_MS = 3000

/** The conversations that already had their tab opened for them, for as long as this page is loaded. */
const autoOpened = new Set<string>()

/** Forgets which conversations opened a tab, which is what a test needs; the app never asks for this. */
export const forgetAgentShellAutoOpen = (): void => {
  autoOpened.clear()
}

/** The run ids of the bash calls this conversation has in flight: the newest first is the one to follow. */
export const runningBashRuns = (tools: readonly ChatLiveTool[]): string[] =>
  tools.filter((tool) => tool.name === 'bash' && tool.status === 'running').map((tool) => runIdOfCall(tool.id))

export interface AgentShellAutoOpenOptions {
  readonly threadId: string | null
  /** The newest running bash call's run id, or null when nothing is running. */
  readonly runId: string | null
  /** Whether the agent shell tab is already open for this conversation. */
  readonly open: boolean
  readonly onOpen: (runId: string) => void
  readonly delayMs?: number
}

/**
 * Opens (or, when it is already open, follows) the agent shell tab for the run in flight. A run that ends before the
 * delay never opens anything, because the timer is cleared when the run stops being the one in flight.
 */
export const useAgentShellAutoOpen = (options: AgentShellAutoOpenOptions): void => {
  const { threadId, runId, open, onOpen, delayMs = AUTO_OPEN_MS } = options
  const narrow = useNarrowScreen()
  const latest = useRef(onOpen)
  const followed = useRef<string | null>(null)

  useEffect(() => {
    latest.current = onOpen
  }, [onOpen])

  useEffect(() => {
    if (threadId === null || runId === null) return

    if (open) {
      // The tab is there: following the agent costs nothing and is what a viewer of a shell expects.
      if (followed.current === runId) return
      followed.current = runId
      latest.current(runId)

      return
    }
    // Opening is the only thing a narrow screen forbids: the panel would cover the chat instead of joining it.
    if (narrow) return
    if (autoOpened.has(threadId)) return

    const timer = setTimeout(() => {
      autoOpened.add(threadId)
      latest.current(runId)
    }, delayMs)

    return () => {
      clearTimeout(timer)
    }
  }, [threadId, runId, open, narrow, delayMs])
}
