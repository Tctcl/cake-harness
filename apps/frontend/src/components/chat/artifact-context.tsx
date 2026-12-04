import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import type { Artifact } from '../../lib/artifact-api.ts'
import { listThreadArtifacts } from '../../lib/artifact-api.ts'
import type { ChatToolCall } from '../../lib/chat-api.ts'
import { ArtifactCard } from './artifact-card.tsx'
import { ToolCallRow } from './tool-trace.tsx'

/** Stable per render-free state: `[]` would be a new array each time, and the index below memoizes on it. */
const EMPTY: readonly Artifact[] = []

/** Every artifact of one conversation, keyed by the tool call that sent it. */
const ArtifactsContext = createContext<ReadonlyMap<string, Artifact>>(new Map())

/**
 * Loads the open conversation's artifacts once and hands them to the transcript.
 *
 * The join is the tool call id `artifact_send` recorded, not the tool's own result text: a card is drawn in place of the
 * call that produced it, and nothing has to parse what the model read.
 */
export function ArtifactProvider({
  threadId,
  /**
   * How many `artifact_send` calls the transcript knows about. A count that changed means a card is due, so the list is
   * read again instead of waiting for the conversation to be reopened.
   */
  sentCalls,
  children,
}: {
  threadId: string | null
  sentCalls: number
  children: ReactNode
}) {
  // Keyed by the conversation the list belongs to, so switching threads never draws the previous one's cards.
  const [loaded, setLoaded] = useState<{ readonly threadId: string; readonly artifacts: readonly Artifact[] }>({
    threadId: '',
    artifacts: [],
  })
  const artifacts = loaded.threadId === threadId ? loaded.artifacts : EMPTY

  useEffect(() => {
    if (threadId === null) return
    let cancelled = false
    void listThreadArtifacts(threadId).then(
      (next) => {
        if (!cancelled) setLoaded({ threadId, artifacts: next })
      },
      // An artifact list that failed is not worth an error over the transcript: the tool row still shows what happened.
      () => {
        if (!cancelled) setLoaded({ threadId, artifacts: [] })
      },
    )

    return () => {
      cancelled = true
    }
  }, [threadId, sentCalls])

  const byCall = useMemo(() => {
    const index = new Map<string, Artifact>()
    for (const artifact of artifacts) {
      if (artifact.callId !== null) index.set(artifact.callId, artifact)
    }

    return index
  }, [artifacts])

  return <ArtifactsContext.Provider value={byCall}>{children}</ArtifactsContext.Provider>
}

/** The artifact a call sent, or `undefined` for every other tool. */
export const useArtifactForCall = (callId: string): Artifact | undefined => useContext(ArtifactsContext).get(callId)

/** A tool call that sent an artifact becomes its card; every other call stays the row it always was. */
export function ArtifactOrToolCall({
  call,
  active,
  threadId,
  subagentNames,
}: {
  call: ChatToolCall
  active: boolean
  threadId: string
  subagentNames: ReadonlyMap<string, string>
}) {
  const artifact = useArtifactForCall(call.id)
  if (artifact === undefined) {
    return <ToolCallRow call={call} active={active} threadId={threadId} subagentNames={subagentNames} />
  }

  return <ArtifactCard artifact={artifact} />
}
