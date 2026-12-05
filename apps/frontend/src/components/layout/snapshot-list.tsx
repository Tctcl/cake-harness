import { useEffect, useState } from 'react'

import type { ThreadSnapshot } from '../../lib/snapshots-api.ts'
import { listSnapshots, restoreSnapshot } from '../../lib/snapshots-api.ts'
import { Button } from '../ui/button.tsx'

/** How many turns the panel shows. The list is a memory aid, not the store: `list` in the tool goes further. */
const SHOWN = 5

const countLine = (snapshot: ThreadSnapshot): string => {
  const parts: string[] = []
  if (snapshot.diff.changed > 0) parts.push(`${String(snapshot.diff.changed)} changed`)
  if (snapshot.diff.added > 0) parts.push(`${String(snapshot.diff.added)} added`)
  if (snapshot.diff.deleted > 0) parts.push(`${String(snapshot.diff.deleted)} deleted`)

  return parts.length === 0 ? 'nothing changed' : parts.join(', ')
}

/** `2 Dec, 10:20` — the store's own commit time, short enough to sit beside a turn number. */
const whenLine = (at: string): string => {
  const when = new Date(at)
  if (Number.isNaN(when.getTime())) return at

  return when.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/**
 * The turns the store holds, and the way back to one of them. A restore overwrites the work tree, so it asks first: one
 * click turns the row into a question rather than restoring straight away.
 */
export function SnapshotList({ threadId }: { threadId: string }) {
  // The thread the loaded list belongs to is kept with it, so switching conversations reads as loading rather than as
  // the previous conversation's turns.
  const [loaded, setLoaded] = useState<{ threadId: string; snapshots: readonly ThreadSnapshot[] } | null>(null)
  const snapshots = loaded?.threadId === threadId ? loaded.snapshots : null
  const [confirming, setConfirming] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    void listSnapshots(threadId).then(
      (snapshots) => {
        if (!cancelled) setLoaded({ threadId, snapshots })
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'snapshots failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [threadId])

  function restore(turn: number) {
    setBusy(true)
    setError(null)
    void restoreSnapshot(threadId, turn).then(
      async (result) => {
        const reloaded = await listSnapshots(threadId).catch(() => null)
        if (reloaded !== null) setLoaded({ threadId, snapshots: reloaded })
        setNotice(
          `Restored ${String(result.files)} ${result.files === 1 ? 'path' : 'paths'} from turn ${String(turn)}.`
            + (result.undo === null ? '' : ` Turn ${String(result.undo)} holds the state before it.`),
        )
      },
      (failure: unknown) => {
        setError(failure instanceof Error ? failure.message : 'the restore failed')
      },
    ).finally(() => {
      setBusy(false)
      setConfirming(null)
    })
  }

  if (snapshots === null) {
    return <p className="text-xs text-muted-foreground">{error ?? 'Loading snapshots…'}</p>
  }

  return (
    <div className="flex flex-col gap-2">
      {snapshots.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No snapshots yet. Cake stores one after each turn that changes the environment's files.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {snapshots.slice(0, SHOWN).map((snapshot) => (
            <li key={snapshot.sha} className="flex flex-col gap-1">
              <span className="text-sm">
                turn {snapshot.turn} · {whenLine(snapshot.at)}
              </span>
              <span className="text-xs text-muted-foreground">{countLine(snapshot)}</span>
              {confirming === snapshot.turn ? (
                <span className="flex items-center gap-2">
                  <Button
                    variant="destructive"
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      restore(snapshot.turn)
                    }}
                  >
                    Restore turn {snapshot.turn}
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setConfirming(null)}>
                    Cancel
                  </Button>
                </span>
              ) : (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  aria-label={`Restore turn ${String(snapshot.turn)}`}
                  onClick={() => {
                    setNotice(null)
                    setConfirming(snapshot.turn)
                  }}
                >
                  Restore
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {notice === null ? null : <p className="text-xs text-muted-foreground">{notice}</p>}
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
