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
