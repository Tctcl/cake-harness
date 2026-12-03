/**
 * Reading a turn's diff out of the shadow store.
 *
 * A snapshot is a commit whose parent is the workspace as it was before that turn, so `git diff <parent> <commit>` is
 * what the turn changed. Everything here is pure: the shell prints a diff, these functions turn it into the files and
 * hunks the diff view draws and the revert applies. The one thing that must not be guessed is the patch a revert
 * applies, so `hunkPatch` rebuilds it from the header git printed for that file and exactly one hunk.
 */

/** Which way a path changed in one turn. `--no-renames` turns a rename into an add and a delete. */
export type FileStatus = 'added' | 'deleted' | 'modified'

/** One hunk of a file's diff, as git printed it: the `@@` line and the lines under it. */
export interface DiffHunk {
  readonly header: string
  /** Context, added and removed lines with the marker git gave them, so the view colours what git said, not a guess. */
  readonly lines: readonly string[]
}

/** One path a turn changed, with what a revert of it or of one of its hunks needs. */
export interface FileDiff {
  readonly path: string
  readonly status: FileStatus
  readonly added: number
  readonly deleted: number
  /** A binary file is named and counted, never diffed: there is no text to show and no hunk to revert. */
  readonly binary: boolean
  /** The patch lines before the first hunk (`diff --git`, `index`, `---`, `+++`); a hunk alone is not a patch. */
  readonly header: readonly string[]
  readonly hunks: readonly DiffHunk[]
}

/** One turn as the diff view shows it. */
export interface SnapshotDiffView {
  readonly turn: number
  readonly sha: string
  /** What the turn is compared against: the snapshot before it, or git's empty tree for the first one. */
  readonly base: string | null
  /** The store's diff was longer than the cap, so its tail is missing and some named files carry no hunks. */
  readonly truncated: boolean
  readonly files: readonly FileDiff[]
}

/** What one turn's diff script printed. */
export interface DiffOutput {
  readonly sha: string | null
  readonly base: string | null
  /** Bytes of the whole diff, as the script measured it before the cap was applied. */
  readonly bytes: number
  readonly diff: string
  /** The store holds nothing for this workspace yet. */
  readonly none: boolean
  /** This conversation has no such turn. */
  readonly missing: boolean
}

/** The outcome of reverting a file or one hunk of it. */
export type RevertOutcome =
  | { readonly status: 'reverted' }
  | { readonly status: 'missing' }
  | { readonly status: 'failed'; readonly reason: string }

const EMPTY = ''

/** The backslash escapes git puts around a path it has to quote; `\t` and `\n` are the two it actually uses. */
const unescapePath = (char: string): string => {
  if (char === 't') return '\t'
  if (char === 'n') return '\n'
  if (char === 'r') return '\r'

  return char
}

/** A path git printed in quotes, because it holds a space, a quote, a backslash or a control character. */
export const unquotePath = (raw: string): string => raw.length > 1 && raw.startsWith('"') && raw.endsWith('"')
  ? raw.slice(1, -1).replace(/\\(.)/g, (_escaped: string, char: string) => unescapePath(char))
  : raw

const QUOTED_HALVES = /^("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/

/**
 * The path a `diff --git` line names. With `--no-renames` both halves are the same path — `a/<path>` and `b/<path>` —
 * which is what makes the arithmetic exact: the line is that path twice plus five bytes, so its length says where the
 * second half starts even when the path holds spaces. A path with a quote or a control character arrives quoted.
 */
export const pathOfDiffLine = (line: string): string | undefined => {
  const rest = line.slice('diff --git '.length)
  const quoted = QUOTED_HALVES.exec(rest)
  if (quoted?.[2] !== undefined) return unquotePath(quoted[2]).replace(/^b\//, '')

  const pathLength = (rest.length - 5) / 2
  if (!Number.isInteger(pathLength) || pathLength <= 0) return undefined
  const left = rest.slice(0, 2 + pathLength)
  const right = rest.slice(3 + pathLength)

  return right === `b/${left.slice(2)}` ? left.slice(2) : undefined
}

/** A file while it is being read; the hunks grow, so their lines are a list this function owns. */
interface PendingFile {
  path: string | undefined
  status: FileStatus
  binary: boolean
  added: number
  deleted: number
  readonly header: string[]
  readonly hunks: { header: string; lines: string[] }[]
}

/**
 * A unified diff as git printed it, file by file. A body that was cut at the cap is still read to its last complete
 * line: the file it belongs to keeps the hunks it did show, and the view says the diff was clipped.
 */
export const parseUnifiedDiff = (text: string): readonly FileDiff[] => {
  const files: PendingFile[] = []
  const lines = text.split('\n')
  // The newline that ends the last line does not start one.
  if (lines.at(-1) === '') lines.pop()

  let file: PendingFile | undefined
  let insideHunk = false

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      file = {
        path: pathOfDiffLine(line),
        status: 'modified',
        binary: false,
        added: 0,
        deleted: 0,
        header: [line],
        hunks: [],
      }
      files.push(file)
      insideHunk = false
      continue
    }
    if (file === undefined) continue

    if (line.startsWith('@@')) {
      file.hunks.push({ header: line, lines: [] })
      insideHunk = true
      continue
    }

    const hunk = file.hunks.at(-1)
    if (insideHunk && hunk !== undefined) {
      const marker = line.charAt(0)
      if (marker === '+') file.added += 1
      else if (marker === '-') file.deleted += 1
      // A hunk's lines are kept as they arrived, `\ No newline at end of file` included: `git apply` needs them.
      hunk.lines.push(line)
      continue
    }

    file.header.push(line)
    if (line.startsWith('new file mode') || line === '--- /dev/null') file.status = 'added'
    else if (line.startsWith('deleted file mode') || line === '+++ /dev/null') file.status = 'deleted'
    else if (line.startsWith('Binary files') || line === 'GIT binary patch') file.binary = true
    else if (line.startsWith('+++ ')) {
      const target = unquotePath(line.slice(4))
      file.path = file.path ?? (target.startsWith('b/') ? target.slice(2) : target)
    }
  }

  return files.flatMap((pending): readonly FileDiff[] => pending.path === undefined
    ? []
    : [{
        path: pending.path,
        status: pending.status,
        added: pending.added,
        deleted: pending.deleted,
        binary: pending.binary,
        header: pending.header,
        hunks: pending.hunks,
      }])
}

/**
 * The patch that reverts one hunk of one file: the file's own header, which `git apply` needs to know what it patches,
 * and that hunk alone. `undefined` when the file has no such hunk, which is what a binary file or a clipped diff answers.
 */
export const hunkPatch = (file: FileDiff, index: number): string | undefined => {
  const hunk = file.hunks[index]
  if (hunk === undefined || file.header.length === 0) return undefined

  return `${[...file.header, hunk.header, ...hunk.lines].join('\n')}\n`
}

/** The `cake-...:` sections a script printed, split by their marker lines. */
const sections = (stdout: string): ReadonlyMap<string, string> => {
  const found = new Map<string, string[]>()
  let current: string[] | undefined

  for (const line of stdout.split('\n')) {
    const marker = /^cake-([a-z]+):(.*)$/.exec(line)
    if (marker?.[1] !== undefined) {
      current = []
      found.set(marker[1], current)
      const inline = (marker[2] ?? '').trim()
      if (inline !== '') current.push(inline)
      continue
    }
    current?.push(line)
  }

  return new Map([...found].map(([name, lines]) => [name, lines.join('\n').replace(/^\n|\n$/g, '')]))
}

/** The first line of a section, trimmed; the empty string when it has none. */
const head = (found: ReadonlyMap<string, string>, name: string): string =>
  (found.get(name) ?? EMPTY).split('\n')[0]?.trim() ?? EMPTY

/** What one turn's diff script printed, as the store and the route read it. */
export const parseDiffOutput = (stdout: string): DiffOutput => {
  const found = sections(stdout)
  const sha = head(found, 'sha')
  const base = head(found, 'base')
  const bytes = Number.parseInt(head(found, 'bytes'), 10)
  const none = stdout.includes('cake-diff: none')

  return {
    sha: sha === EMPTY ? null : sha,
    base: base === EMPTY ? null : base,
    bytes: Number.isFinite(bytes) ? bytes : 0,
    diff: found.get('diff') ?? EMPTY,
    none,
    // Nothing stored is not a missing turn: the first one has every turn missing, and the store has none yet.
    missing: !none && (stdout.includes('cake-diff: missing') || sha === EMPTY),
  }
}

/** The outcome of a revert script. */
export const parseRevertOutcome = (stdout: string): RevertOutcome => {
  if (stdout.includes('cake-revert: reverted')) return { status: 'reverted' }
  if (stdout.includes('cake-revert: missing')) return { status: 'missing' }
  const failed = /cake-revert: failed (.*)/.exec(stdout)

  return { status: 'failed', reason: failed?.[1]?.trim() || 'the revert did not report a result' }
}
