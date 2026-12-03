/**
 * The per-turn snapshots of a conversation's workspace. The backend keeps one commit per turn in a shadow git store
 * inside the container; this is only what the Info panel draws and the one action it offers.
 */

import { request } from './http.ts'

/** What one turn changed, as git counted it. */
export interface SnapshotDiff {
  readonly changed: number
  readonly added: number
  readonly deleted: number
}

export interface ThreadSnapshot {
  readonly sha: string
  /** The turn within its conversation, which is what a restore names. */
  readonly turn: number
  /** When the snapshot was taken, as git recorded it (ISO 8601 with an offset). */
  readonly at: string
  readonly diff: SnapshotDiff
  /**
   * The answer entry (a transcript line id) the turn ended with, so its changes can be shown under that line. Null for a
   * snapshot Cake took of its own accord, such as the undo point before a restore.
   */
  readonly answer: number | null
}

/** How a path changed in one turn. */
export type SnapshotFileStatus = 'added' | 'deleted' | 'modified'

/** One hunk of a file's diff, as git printed it. */
export interface SnapshotHunk {
  readonly header: string
  /** Context, added and removed lines with the marker git gave them. */
  readonly lines: readonly string[]
}

/** One path a turn changed. `hunks` is empty for a binary file and for one whose body the size cap clipped. */
export interface SnapshotFileDiff {
  readonly path: string
  readonly status: SnapshotFileStatus
  readonly added: number
  readonly deleted: number
  readonly binary: boolean
  readonly hunks: readonly SnapshotHunk[]
}

/** One turn's whole change, as the diff window draws it. */
export interface SnapshotDiffView {
  readonly turn: number
  readonly sha: string
  /** The commit the turn is compared against; the diff is how the work tree looked before it. */
  readonly base: string | null
  /** The store's diff was longer than its cap, so the tail is missing and some files carry no hunks. */
  readonly truncated: boolean
  readonly files: readonly SnapshotFileDiff[]
}

/** What a revert put back, and the turn that holds the state it replaced. */
export interface SnapshotRevert {
  readonly path: string
  /** The hunk put back, by its order in the file's diff; null when the whole path went back. */
  readonly hunk: number | null
  /** The turn the pre-revert state was stored as; `null` when it was identical to the last snapshot. */
  readonly undo: number | null
}

export interface SnapshotRestore {
  readonly files: number
  readonly sha: string
  /** The turn the pre-restore state was stored as; `null` when it was identical to the last snapshot. */
  readonly undo: number | null
}

/** The conversation's snapshots, newest first. Empty rather than an error when it runs in no container. */
export const listSnapshots = async (threadId: string): Promise<readonly ThreadSnapshot[]> =>
  (await request<{ snapshots: readonly ThreadSnapshot[] }>(`/threads/${threadId}/snapshots`)).snapshots

/** Put one turn back into the workspace, whole tree. The backend snapshots the current state first. */
export const restoreSnapshot = (threadId: string, turn: number): Promise<SnapshotRestore> =>
  request<SnapshotRestore>(`/threads/${threadId}/snapshots/${String(turn)}/restore`, {
    method: 'POST',
    // The route validates a body, so an empty one is sent rather than none: restoring the whole tree names no paths.
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })

/** What one turn changed, file by file and hunk by hunk. */
export const getSnapshotDiff = (threadId: string, turn: number): Promise<SnapshotDiffView> =>
  request<SnapshotDiffView>(`/threads/${threadId}/snapshots/${String(turn)}/diff`)

/**
 * Put one path back the way the snapshot before `turn` had it, or one hunk of it only. The backend snapshots the current
 * state first, so this is undoable by restoring the turn it answers with.
 */
export const revertSnapshotPart = (
  threadId: string,
  turn: number,
  path: string,
  hunk: number | null = null,
): Promise<SnapshotRevert> =>
  request<SnapshotRevert>(`/threads/${threadId}/snapshots/${String(turn)}/revert`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(hunk === null ? { path } : { path, hunk }),
  })
