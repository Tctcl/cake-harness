/**
 * Which turn changed the files behind a line of the transcript.
 *
 * The store numbers turns by commit, and a run can commit several assistant entries, so only the answer entry a snapshot
 * recorded says which line its changes belong under. This reads the conversation's snapshots once per new line and hands
 * the transcript a map from that entry id to the snapshot, so a turn's chip can be drawn without a request of its own.
 */

import { useCallback, useEffect, useState } from 'react'

import type { ThreadSnapshot } from './snapshots-api.ts'
import { listSnapshots } from './snapshots-api.ts'
import { useThreadSnapshot } from './use-thread-snapshot.ts'

/** The changes of one turn, by the transcript line the answer was written to. */
export type TurnChangeMap = ReadonlyMap<number, ThreadSnapshot>

const NONE: TurnChangeMap = new Map()

const byAnswer = (snapshots: readonly ThreadSnapshot[]): TurnChangeMap => {
  const changes = new Map<number, ThreadSnapshot>()
  for (const snapshot of snapshots) {
    // A snapshot with no answer is Cake's own undo point, not a turn the person sees.
    if (snapshot.answer !== null && !changes.has(snapshot.answer)) changes.set(snapshot.answer, snapshot)
  }

  return changes
}

/**
 * The turns of one conversation that left a snapshot, keyed by the answer they belong to.
 *
 * It re-reads when the transcript grows: a snapshot is committed after the answer, so a line can arrive before the turn
 * it changed files in does. Failures are silent here — the chip is an extra, and the conversation without one is the
 * same conversation.
 */
export function useTurnChanges(threadId: string | null | undefined): TurnChangeMap {
  // A pane with no conversation yet passes nothing at all; that is the same answer as `null`, not a third state.
  const id = threadId ?? null
  const state = useThreadSnapshot(id)
  // The newest stored line is enough: it moves exactly when the transcript grew, which is when a new turn may exist.
  const newest = state.messages.at(-1)?.id ?? 0
  const [loaded, setLoaded] = useState<{ threadId: string; changes: TurnChangeMap } | null>(null)
  // Read by the effect, which is bound once per thread and line: the store tells us when there is something new to read.
  const read = useCallback(async (id: string): Promise<TurnChangeMap> => byAnswer(await listSnapshots(id)), [])

  useEffect(() => {
    if (id === null) return

    let cancelled = false
    void read(id).then(
      (changes) => {
        if (!cancelled) setLoaded({ threadId: id, changes })
      },
      () => {
        // A conversation that runs in no container answers an empty list; one whose store cannot be read answers the
        // same thing here, because a chip is not worth an error banner.
        if (!cancelled) setLoaded({ threadId: id, changes: NONE })
      },
    )

    return () => {
      cancelled = true
    }
  }, [id, newest, read])

  // Nothing loaded and no thread are both `undefined` in the comparison below, so they are refused before it.
  if (loaded === null || id === null) return NONE

  return loaded.threadId === id ? loaded.changes : NONE
}
