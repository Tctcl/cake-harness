/**
 * Reading the shadow store back: what a turn's snapshot changed, which files were too large to store, and which
 * snapshots exist. Everything here is pure — the shell prints sections, these functions are what the reminder, the tool
 * and the route say about them.
 *
 * The one-line summary is the point of the whole feature: a 372 MB artefact appearing in a packaging step, or a
 * generator quietly reverting a board, has to be visible before the next question is asked.
 */

/** A file the store keeps out of a commit because storing it would cost more than it is worth. */
export interface LargeFile {
  readonly path: string
  /** Bytes, as `stat` reported them. */
  readonly bytes: number
}

/** What changed between two snapshots. */
export interface DiffCounts {
  /** Modified, renamed or retyped; `added` and `deleted` are counted apart because they read differently. */
  readonly changed: number
  readonly added: number
  readonly deleted: number
}

/** What the report script said: the newest snapshot, the change since the last reminder, and anything not stored. */
export interface SnapshotReport {
  /** The commit the reminder that carries this report should be remembered by; null before the first snapshot. */
  readonly head: string | null
  readonly diff: DiffCounts
  readonly largeFiles: readonly LargeFile[]
  /** One line, when the last snapshot could not be taken. */
  readonly failure: string | null
}

/** One stored snapshot, as `list` reads it. */
export interface SnapshotEntry {
  readonly sha: string
  /** The turn number within its conversation. */
  readonly turn: number
  /** ISO 8601, from git's own commit time. */
  readonly at: string
  readonly diff: DiffCounts
  /**
   * The answer entry the turn ended with, when the subject names one: the transcript line this turn's diff belongs under.
   * Null for a snapshot Cake took of its own accord, such as the undo point before a restore.
   */
  readonly answer: number | null
}

/** The outcome of writing one snapshot. */
export type SnapshotOutcome =
  | { readonly status: 'committed'; readonly turn: number }
  | { readonly status: 'unchanged' }
  /** The message the next reminder carries; the turn itself is unaffected. */
  | { readonly status: 'failed'; readonly reason: string }

/** The outcome of a restore. */
export type RestoreOutcome =
  | { readonly status: 'restored'; readonly files: number; readonly sha: string }
  | { readonly status: 'missing' }
  | { readonly status: 'failed'; readonly reason: string }

const section = (stdout: string, name: string): string => {
  const start = stdout.indexOf(`cake-${name}:`)
  if (start === -1) return ''
  const body = stdout.slice(start + `cake-${name}:`.length)
  const end = /\ncake-(?:head|numstat|status|large|failure|end)/.exec(body)
  const text = end === null ? body : body.slice(0, end.index)

  return text.replace(/^\n/, '').replace(/\n$/, '')
}

/**
 * Count a diff from git's two views of it: `--numstat` knows how many lines moved, `--name-status` knows whether a path
 * was added, deleted or modified. The status is the one that says "deleted" at a glance, so it decides the parts.
 */
export const summariseDiff = (numstat: string, status: string): DiffCounts => {
  let changed = 0
  let added = 0
  let deleted = 0

  for (const line of status.split('\n')) {
    const [code] = line.split('\t')
    if (code === undefined || code === '') continue
    if (code.startsWith('A')) added += 1
    else if (code.startsWith('D')) deleted += 1
    else changed += 1
  }
  // A store written before this parser existed has no status section; the numstat lines are still exact.
  if (status.trim() === '') {
    return { changed: numstat.split('\n').filter((line) => line.trim() !== '').length, added: 0, deleted: 0 }
  }

  return { changed, added, deleted }
}

/** `path<TAB>bytes` lines, as the snapshot script writes them. */
export const parseLargeFiles = (text: string): readonly LargeFile[] =>
  text
    .split('\n')
    .flatMap((line) => {
      const [path, size] = line.split('\t')
      if (path === undefined || path === '') return []
      const bytes = Number.parseInt(size ?? '', 10)
      if (!Number.isFinite(bytes)) return []

      return [{ path, bytes }]
    })

/** The report script's output, or nothing when it could not be read at all. */
export const parseSnapshotReport = (stdout: string): SnapshotReport => {
  const head = /cake-head: ([0-9a-f]{4,64})/.exec(stdout)?.[1] ?? null
  const failure = section(stdout, 'failure').trim()

  return {
    head,
    diff: summariseDiff(section(stdout, 'numstat'), section(stdout, 'status')),
    largeFiles: parseLargeFiles(section(stdout, 'large')),
    failure: failure === '' ? null : failure,
  }
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const
const UNIT_STEP = 1024

/** A size a person reads without converting: `372 MB`, `1.4 GB`, `18 KB`. */
export const formatBytes = (bytes: number): string => {
  let value = Math.max(0, bytes)
  let unit = 0
  while (value >= UNIT_STEP && unit < UNITS.length - 1) {
    value /= UNIT_STEP
    unit += 1
  }
  const rounded = value >= 10 || unit === 0 ? Math.round(value) : Math.round(value * 10) / 10

  return `${String(rounded)} ${UNITS[unit] ?? 'B'}`
}

/** What was too large to store, kept apart so the two places that say it word it their own way. */
const largeFileParts = (files: readonly LargeFile[]): { readonly total: string; readonly list: string } | undefined => {
  if (files.length === 0) return undefined
  const total = files.reduce((sum, file) => sum + file.bytes, 0)
  const named = files.slice(0, 3).map((file) => file.path)
  const rest = files.length - named.length

  return {
    total: formatBytes(total),
    list: rest === 0 ? named.join(', ') : `${named.join(', ')} and ${String(rest)} more`,
  }
}

const plural = (count: number, noun: string): string => `${String(count)} ${noun}${count === 1 ? '' : 's'}`

/**
 * The reminder's one line about the workspace, or `undefined` when there is nothing to say. A failed snapshot is one
 * line too: silence would leave the agent trusting a store that is not being written.
 */
export const snapshotSummary = (report: SnapshotReport): string | undefined => {
  if (report.failure !== null) return `The last workspace snapshot failed: ${report.failure}`

  const counts: string[] = []
  if (report.diff.changed > 0) counts.push(`${plural(report.diff.changed, 'file')} changed`)
  if (report.diff.deleted > 0) counts.push(`${String(report.diff.deleted)} deleted`)
  if (report.diff.added > 0) counts.push(`${String(report.diff.added)} added`)
  const large = largeFileParts(report.largeFiles)
  if (counts.length === 0) {
    return large === undefined ? undefined : `Not snapshotted: ${large.list} (${large.total})`
  }

  return `Since your last turn: ${counts.join(', ')}`
    + `${large === undefined ? '' : ` (${large.total} not snapshotted: ${large.list})`}`
}

const snapshotTurnOf = (subject: string): number => {
  const match = /^turn (\d+) ·/.exec(subject)

  return match?.[1] === undefined ? 0 : Number.parseInt(match[1], 10)
}

/** The answer entry a snapshot subject names, or null for one taken without an answer to hang it under. */
const snapshotAnswerOf = (subject: string): number | null => {
  const match = / · answer (\d+)$/.exec(subject)

  return match?.[1] === undefined ? null : Number.parseInt(match[1], 10)
}

/** The snapshots one conversation has in the store, newest first, with `cake-list: end` dropped. */
export const parseSnapshotList = (stdout: string): readonly SnapshotEntry[] => {
  const entries: { sha: string; at: string; subject: string; status: string[] }[] = []

  for (const line of stdout.split('\n')) {
    if (line.startsWith('cake-commit\t')) {
      const [, sha = '', at = '', subject = ''] = line.split('\t')
      entries.push({ sha, at, subject, status: [] })
      continue
    }
    const current = entries.at(-1)
    if (current === undefined || line.trim() === '' || line.startsWith('cake-list:')) continue
    current.status.push(line)
  }

  return entries.map((entry) => ({
    sha: entry.sha,
    at: entry.at,
    turn: snapshotTurnOf(entry.subject),
    answer: snapshotAnswerOf(entry.subject),
    diff: summariseDiff('', entry.status.join('\n')),
  }))
}

/** The outcome of the snapshot script. */
export const parseSnapshotOutcome = (stdout: string): SnapshotOutcome => {
  const committed = /cake-snapshot: committed (\d+)/.exec(stdout)
  if (committed?.[1] !== undefined) return { status: 'committed', turn: Number.parseInt(committed[1], 10) }
  const failed = /cake-snapshot: failed (.*)/.exec(stdout)
  if (failed?.[1] !== undefined) return { status: 'failed', reason: failed[1].trim() }

  return { status: 'unchanged' }
}

/** The outcome of the restore script. */
export const parseRestoreOutcome = (stdout: string): RestoreOutcome => {
  const restored = /cake-restore: restored (\d+) ([0-9a-f]+)/.exec(stdout)
  if (restored?.[1] !== undefined && restored[2] !== undefined) {
    return { status: 'restored', files: Number.parseInt(restored[1], 10), sha: restored[2] }
  }
  if (stdout.includes('cake-restore: missing')) return { status: 'missing' }
  const failed = /cake-restore: failed (.*)/.exec(stdout)

  return { status: 'failed', reason: failed?.[1]?.trim() ?? 'the restore did not report a result' }
}

/** One snapshot as a line of the tool's answer and of the side panel. */
export const snapshotLine = (entry: SnapshotEntry): string => {
  const counts: string[] = []
  if (entry.diff.changed > 0) counts.push(`${plural(entry.diff.changed, 'file')} changed`)
  if (entry.diff.added > 0) counts.push(`${String(entry.diff.added)} added`)
  if (entry.diff.deleted > 0) counts.push(`${String(entry.diff.deleted)} deleted`)

  return countedLine(`turn ${String(entry.turn)} · ${entry.at}`, counts)
}

const countedLine = (label: string, counts: readonly string[]): string =>
  counts.length === 0 ? `${label} · nothing changed` : `${label} · ${counts.join(', ')}`
