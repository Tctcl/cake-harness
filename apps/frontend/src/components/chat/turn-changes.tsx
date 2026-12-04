import { FileDiffIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { SnapshotDiffView, SnapshotFileDiff, ThreadSnapshot } from '../../lib/snapshots-api.ts'
import { getSnapshotDiff, revertSnapshotPart } from '../../lib/snapshots-api.ts'
import { OverlayWindow } from '../layout/overlay-window.tsx'
import { Button } from '../ui/button.tsx'

/** The files one turn touched, counting a path it created or removed as well as one it changed. */
const totalFiles = (counts: ThreadSnapshot['diff']): number => counts.changed + counts.added + counts.deleted

const fileWord = (count: number): string => `${String(count)} ${count === 1 ? 'file' : 'files'}`

/** `+12 −3`, the counts a reviewer looks at first. */
function Counts({ added, deleted }: { added: number; deleted: number }) {
  return (
    <span className="font-mono text-xs">
      <span className="text-added">+{added}</span> <span className="text-destructive">−{deleted}</span>
    </span>
  )
}

/** How a line of the patch reads: what the turn added, what it took away, and where a hunk starts. */
function lineClass(line: string): string {
  if (line.startsWith('@@')) return 'text-muted-foreground'
  if (line.startsWith('+')) return 'bg-added/10 text-added'
  if (line.startsWith('-')) return 'bg-destructive/10 text-destructive'

  return 'text-foreground/80'
}

/**
 * One file's change, with a revert for the whole file and one for each hunk of it. A revert overwrites work, so both ask
 * first: the button becomes the question, exactly as the snapshot panel's restore does.
 */
function FileSection({
  file,
  turn,
  truncated,
  busy,
  confirming,
  onConfirming,
  onRevert,
}: {
  file: SnapshotFileDiff
  turn: number
  truncated: boolean
  busy: boolean
  /** The revert waiting on a second click: a file, or one hunk of it. */
  confirming: string | null
  onConfirming: (key: string | null) => void
  onRevert: (path: string, hunk: number | null) => void
}) {
  const fileKey = `${file.path}#file`
  const ask = (key: string): void => {
    onConfirming(confirming === key ? null : key)
  }

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm break-all">{file.path}</span>
        {file.status === 'modified' ? null : (
          <span className="text-xs text-muted-foreground">{file.status}</span>
        )}
        <Counts added={file.added} deleted={file.deleted} />
        <span className="ml-auto flex items-center gap-1">
          {confirming === fileKey ? (
            <>
              <Button
                variant="destructive"
                size="xs"
                disabled={busy}
                onClick={() => {
                  onRevert(file.path, null)
                }}
              >
                Revert file
              </Button>
              <Button variant="ghost" size="xs" onClick={() => onConfirming(null)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              aria-label={`Revert ${file.path} to the state before turn ${String(turn)}`}
              onClick={() => ask(fileKey)}
            >
              Revert file
            </Button>
          )}
        </span>
      </div>

      {file.binary ? (
        <p className="text-xs text-muted-foreground">A binary file: named, counted, never diffed.</p>
      ) : null}
      {!file.binary && file.hunks.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {truncated
            ? 'The diff was too long to send in full, so this file is listed without it.'
            : 'Nothing to show: the change is in the path, not in its text.'}
        </p>
      ) : null}

      {file.hunks.map((hunk, index) => {
        const hunkKey = `${file.path}#hunk=${String(index)}`
        const label = `hunk ${String(index + 1)} of ${file.path}`

        return (
          <div key={hunkKey} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{hunk.header}</span>
              <span className="ml-auto flex items-center gap-1">
                {confirming === hunkKey ? (
                  <>
                    <Button
                      variant="destructive"
                      size="xs"
                      disabled={busy}
                      onClick={() => {
                        onRevert(file.path, index)
                      }}
                    >
                      Revert hunk {index + 1}
                    </Button>
                    <Button variant="ghost" size="xs" onClick={() => onConfirming(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    aria-label={`Revert ${label}`}
                    onClick={() => ask(hunkKey)}
                  >
                    Revert hunk {index + 1}
                  </Button>
                )}
              </span>
            </div>
            <pre className="overflow-x-auto rounded-sm border border-border/60 py-1 font-mono text-xs">
              <code>
                {hunk.lines.map((line, lineIndex) => (
                  <span key={`${hunkKey}:${String(lineIndex)}`} className={`block px-2 ${lineClass(line)}`}>
                    {line === '' ? ' ' : line}
                  </span>
                ))}
              </code>
            </pre>
          </div>
        )
      })}
    </section>
  )
}

/**
 * The diff of one turn, and the way back for a single file or a single hunk of one. It is a window rather than a panel
 * section because it is read once and closed, and because the chat underneath keeps its place while it is open.
 */
export function SnapshotDiffWindow({
  threadId,
  turn,
  onClose,
}: {
  threadId: string
  turn: number
  onClose: () => void
}) {
  const [diff, setDiff] = useState<SnapshotDiffView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void getSnapshotDiff(threadId, turn).then(
      (loaded) => {
        if (!cancelled) setDiff(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'the diff failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [threadId, turn])

  function revert(path: string, hunk: number | null) {
    setBusy(true)
    setError(null)
    setNotice(null)
    void revertSnapshotPart(threadId, turn, path, hunk).then(
      (result) => {
        const what = hunk === null ? path : `hunk ${String(hunk + 1)} of ${path}`
        setNotice(
          `Put ${what} back the way it was before turn ${String(turn)}.`
            + (result.undo === null ? '' : ` Turn ${String(result.undo)} holds the state that replaced it.`),
        )
        setConfirming(null)
      },
      (failure: unknown) => {
        setError(failure instanceof Error ? failure.message : 'the revert failed')
        setConfirming(null)
      },
    ).finally(() => {
      setBusy(false)
    })
  }

  return (
    <OverlayWindow label={`Changes in turn ${String(turn)}`} title={`Changes in turn ${String(turn)}`} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {notice === null ? null : <p className="text-sm text-muted-foreground">{notice}</p>}

        {diff === null ? (
          <p className="text-sm text-muted-foreground">{error === null ? 'Reading the snapshot…' : ''}</p>
        ) : diff.files.length === 0 ? (
          <p className="text-sm text-muted-foreground">This turn changed no files.</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {fileWord(diff.files.length)} changed in this turn.
              {diff.truncated ? ' The diff was too long to send in full, so some files are listed without one.' : ''}
            </p>
            {diff.files.map((file) => (
              <FileSection
                key={file.path}
                file={file}
                turn={turn}
                truncated={diff.truncated}
                busy={busy}
                confirming={confirming}
                onConfirming={setConfirming}
                onRevert={revert}
              />
            ))}
          </>
        )}
      </div>
    </OverlayWindow>
  )
}

/**
 * The chip under an assistant line whose turn changed files. It says how many and opens the diff; a turn that changed
 * nothing has no chip, because there is nothing behind it.
 */
export function TurnChanges({ threadId, snapshot }: { threadId: string; snapshot: ThreadSnapshot }) {
  const [open, setOpen] = useState(false)
  const files = totalFiles(snapshot.diff)
  if (files === 0) return null

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="w-fit gap-1 text-muted-foreground"
        aria-label={`Review the ${fileWord(files)} turn ${String(snapshot.turn)} changed`}
        onClick={() => setOpen(true)}
      >
        <FileDiffIcon aria-hidden />
        {fileWord(files)} changed
      </Button>
      {open ? (
        <SnapshotDiffWindow threadId={threadId} turn={snapshot.turn} onClose={() => setOpen(false)} />
      ) : null}
    </>
  )
}
