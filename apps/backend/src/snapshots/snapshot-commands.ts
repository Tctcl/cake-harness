/**
 * The commands Cake runs in a workspace container to store and restore snapshots.
 *
 * A snapshot is a commit in a **shadow repository** outside the work tree, so a repository the user keeps in the
 * workspace is never touched, and the history survives a container recreate because it lives under `/home/dev` (a
 * named volume). Everything here is a pure builder: the shell is the only place that knows the paths, and the parsers
 * in `snapshot-report.ts` are the only place that reads them back.
 */

/** Where the shadow repository lives: the container's persistent home, never the work tree. */
export const SNAPSHOT_GIT_DIR = '/home/dev/.cake/snapshots'

/** The tree a snapshot stores: the workspace root, as every tool sees it. */
export const SNAPSHOT_WORK_TREE = '/home/dev/workspace'

/**
 * A file larger than this is reported as not snapshotted instead of stored. A 372 MB artefact is exactly what a
 * one-line summary has to make visible, and it is also what would make every commit slow and the volume grow without
 * bound.
 */
export const SNAPSHOT_LARGE_FILE_BYTES = 50 * 1024 * 1024

/** How long one snapshot may take before the turn gives up on it. `exec` takes seconds. */
export const SNAPSHOT_TIMEOUT_SECONDS = 60

/** The report a turn reads before its reminder: one cheap diff, bounded far tighter than a snapshot. */
export const SNAPSHOT_REPORT_TIMEOUT_SECONDS = 10

/** How many snapshots `list`, the route and the side panel show. */
export const SNAPSHOT_LIST_LIMIT = 20

/**
 * What the store never holds: a repository the user keeps in the workspace (that one is theirs, and it carries its own
 * history), Cake's own bookkeeping, and the directories every checkout can rebuild. The list is deliberately short: a
 * cache nobody named costs storage in every snapshot, and a wrong entry hides work, so it names the expensive and
 * obviously disposable ones only.
 */
export const SNAPSHOT_EXCLUDES: readonly string[] = [
  '.git',
  '.cake',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.cache',
  '.turbo',
  '.next',
  '.nuxt',
  '.parcel-cache',
  '.gradle',
]

/** One shell word, quoted for `sh`: a path with a space or an apostrophe must survive unchanged. */
export const quoted = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * Git reads the exclude file as shell globs, so a path holding `*`, `?`, `[` or a backslash has to be escaped: a
 * pattern that is not literal would either hide files the snapshot must keep or fail to hide the one it must not. The
 * sed program is `s|[][*?\\]|\\\\&|g` — a class of those four characters, replaced by a backslash and what matched.
 */
const ESCAPE_GLOB = 's|[][*?\\\\]|\\\\\\\\&|g'

/**
 * The settings every command shares. The identity is pinned rather than read from the container's gitconfig: the
 * shadow repository belongs to Cake, not to the person, and a snapshot must not fail because a name is unset.
 */
export const SNAPSHOT_PREAMBLE = [
  `export GIT_DIR=${quoted(SNAPSHOT_GIT_DIR)}`,
  `export GIT_WORK_TREE=${quoted(SNAPSHOT_WORK_TREE)}`,
  'export GIT_TERMINAL_PROMPT=0',
  'export GIT_AUTHOR_NAME=Cake GIT_AUTHOR_EMAIL=snapshots@cake.local',
  'export GIT_COMMITTER_NAME=Cake GIT_COMMITTER_EMAIL=snapshots@cake.local',
  'cake="$GIT_DIR/cake"',
].join('\n')

/** Initialise the store on first use: git's own init, and nothing in the work tree. */
const INIT = [
  'if [ ! -f "$GIT_DIR/HEAD" ]; then',
  '  mkdir -p "$GIT_DIR" || { echo "cake-snapshot: failed the snapshot directory could not be created"; exit 0; }',
  '  if ! git init -q; then echo "cake-snapshot: failed git could not initialise the snapshot store"; exit 0; fi',
  // git init with GIT_DIR set names the directory a repository; a bare one would refuse to read a work tree.
  '  git config core.bare false',
  '  git config core.autocrlf false',
  'fi',
  'mkdir -p "$GIT_DIR/info" "$cake" 2>/dev/null',
].join('\n')

/**
 * One traversal that finds what must not be stored. It prunes the directories the store never holds and prints the
 * remaining files above the threshold as `path<TAB>bytes`, which is both the report and the list the excludes
 * are written from. One `find` rather than a `stat` per staged file: a workspace with a `node_modules` has enough files
 * that a process per file would not finish inside the timeout.
 */
export const largeFileScanArgs = (): readonly string[] => [
  'find',
  '.',
  '(',
  ...SNAPSHOT_EXCLUDES.flatMap((name, index) => (index === 0 ? ['-name', name] : ['-o', '-name', name])),
  ')',
  '-prune',
  '-o',
  '-type',
  'f',
  // `c` is bytes, and `+N` means larger than N: the threshold is exclusive, as the report says.
  '-size',
  `+${String(SNAPSHOT_LARGE_FILE_BYTES)}c`,
  '-printf',
  '%P\t%s\n',
]

const largeFileScan = (): string => largeFileScanArgs().map((word) => quoted(word)).join(' ')

/** The whole exclude file: the directory names, then the paths this snapshot found too large to store. */
const writeExcludes = (): string => [
  `printf '%s\\n' ${SNAPSHOT_EXCLUDES.map((name) => quoted(`**/${name}`)).join(' ')} > "$GIT_DIR/info/exclude"`,
  // `cut -f 1` takes the path back out of `path<TAB>bytes`; nothing is appended when no file was too large.
  'if [ -s "$cake/large-files" ]; then',
  `  cut -f 1 "$cake/large-files" | sed -e ${quoted(`s|^|/|`)} -e ${quoted(ESCAPE_GLOB)} >> "$GIT_DIR/info/exclude"`,
  'fi',
].join('\n')

/**
 * The subject of a snapshot commit: `turn 4 · 12 · 2026-12-02T10:20:00.000Z`, and `· answer 45` when the answer the turn
 * ended with is known. That entry id is what puts the turn's diff under the right line of the transcript: turn numbers
 * count commits, so an unchanged turn has none, and only the answer names the line a person sees. A snapshot Cake takes
 * of its own accord — the undo point before a restore — has no answer and says so by leaving it out.
 */
export const snapshotSubject = (
  turn: number,
  conversationId: number,
  at: number,
  answer: number | null = null,
): string => `turn ${String(turn)} · ${String(conversationId)} · ${new Date(at).toISOString()}`
  + (answer === null ? '' : ` · answer ${String(answer)}`)

/** The part of every subject of one conversation that identifies it, so a store can be searched for it. */
export const snapshotConversationMark = (conversationId: number): string => ` · ${String(conversationId)} · `

export interface SnapshotInput {
  /** The durable conversation id, so one workspace's store keeps several conversations apart. */
  readonly conversationId: number
  /** When the turn ended, as epoch milliseconds. */
  readonly at: number
  /** The answer entry the turn ended with, so the turn's diff can be shown under that line; absent for an undo point. */
  readonly answer?: number | null | undefined
}

/**
 * Store one turn as a commit, if anything changed. Nothing about this can fail the turn: every error is reported on
 * stdout and in `$GIT_DIR/cake/failure`, which the next reminder reads as one line.
 */
export const snapshotCommand = (input: SnapshotInput): string => {
  // Double quotes, because the turn is counted in the container once the change is known; the rest is a number and an
  // ISO timestamp, neither of which needs quoting for the shell.
  const answer = typeof input.answer === 'number' && Number.isFinite(input.answer)
    ? ` · answer ${String(input.answer)}`
    : ''
  const subject = `"turn $turn · ${String(input.conversationId)} · ${new Date(input.at).toISOString()}${answer}"`
  const conversation = quoted(snapshotConversationMark(input.conversationId))

  return [
    SNAPSHOT_PREAMBLE,
    INIT,
    'fail() {',
    '  printf \'%s\\n\' "$1" > "$cake/failure" 2>/dev/null',
    '  echo "cake-snapshot: failed $1"',
    '  exit 0',
    '}',
    'if [ ! -d "$GIT_WORK_TREE" ]; then fail "the workspace directory is missing"; fi',
    // Everything below is relative to the workspace root: a child conversation may start in a worktree.
    'cd "$GIT_WORK_TREE" || fail "the workspace directory is unreadable"',
    // What is too large to store is decided before anything is staged, so a 372 MB artefact never reaches the object
    // database. `path<TAB>bytes` is the same file the report reads.
    largeFileScan() + ' > "$cake/large-files" 2>/dev/null',
    writeExcludes(),
    'git add -A -- . >/dev/null 2>&1 || {',
    // Two conversations of one workspace can end a turn at the same moment, and a snapshot killed mid-write leaves the
    // lock behind. One older than two minutes cannot belong to a live snapshot, because these are bounded at 60 s, so it
    // is cleared and the add tried again; the turn is unaffected either way.
    '  [ -n "$(find "$GIT_DIR/index.lock" -mmin +2 2>/dev/null)" ] && rm -f "$GIT_DIR/index.lock"',
    '  git add -A -- . >/dev/null 2>&1 || fail "git add failed"',
    '}',
    // A path an earlier turn stored and this one found too large stops being tracked, and a path an exclude pattern
    // could not describe literally is dropped here rather than trusted: the store must not hold it either way.
    'if [ -s "$cake/large-files" ]; then',
    '  cut -f 1 "$cake/large-files" | tr \'\\n\' \'\\0\' | xargs -0 -r git rm --cached -q --ignore-unmatch -- 2>/dev/null',
    'fi',
    'if git diff --cached --quiet 2>/dev/null; then',
    '  : > "$cake/failure"',
    '  echo "cake-snapshot: unchanged"',
    '  exit 0',
    'fi',
    `turn=$(( $(git log --format=%s 2>/dev/null | grep -c ${conversation} || true) + 1 ))`,
    `git commit -q -m ${subject} >/dev/null 2>&1 || fail "git commit failed"`,
    ': > "$cake/failure"',
    'echo "cake-snapshot: committed $turn $(git rev-parse --short HEAD)"',
  ].join('\n')
}

/**
 * The report a turn reads before its reminder: what changed between the snapshot the last reminder named and the newest
 * one, the files too large to store, and whether the last snapshot failed. Nothing is written, so a steer that carries
 * no reminder cannot consume the change the next turn has to see.
 */
export const reportCommand = (base: string | null): string => [
  SNAPSHOT_PREAMBLE,
  'if [ ! -f "$GIT_DIR/HEAD" ]; then',
  '  echo "cake-report: none"',
  '  exit 0',
  'fi',
  'head=$(git rev-parse --verify -q HEAD 2>/dev/null || true)',
  'echo "cake-head: ${head}"',
  base === null ? ':' : `base=${quoted(base)}`,
  base === null
    ? ':'
    : 'if [ -n "$head" ] && [ "$head" != "$base" ] && git rev-parse --verify -q "$base" >/dev/null 2>&1; then',
  base === null ? ':' : '  echo "cake-numstat:"',
  base === null ? ':' : '  git diff --numstat "$base" "$head" 2>/dev/null',
  base === null ? ':' : '  echo "cake-status:"',
  base === null ? ':' : '  git diff --name-status "$base" "$head" 2>/dev/null',
  base === null ? ':' : 'fi',
  'echo "cake-large:"',
  'if [ -f "$cake/large-files" ]; then cat "$cake/large-files"; fi',
  'echo "cake-failure:"',
  'if [ -f "$cake/failure" ]; then head -n 1 "$cake/failure"; fi',
  'echo "cake-end"',
].join('\n')

/** The conversation's snapshots, newest first, each with its own change counts. */
export const listCommand = (conversationId: number, limit: number = SNAPSHOT_LIST_LIMIT): string => [
  SNAPSHOT_PREAMBLE,
  'if [ ! -f "$GIT_DIR/HEAD" ]; then',
  '  echo "cake-list: none"',
  '  exit 0',
  'fi',
  `git log -n ${String(limit)} --format='cake-commit%x09%H%x09%cI%x09%s'`
    + ` --grep=${quoted(snapshotConversationMark(conversationId).trim())} --name-status 2>/dev/null`,
  'echo "cake-list: end"',
].join('\n')

/**
 * Refuse a path that could leave the work tree before it is ever quoted into a shell. `git checkout` would also refuse
 * most of these, but a restore is the one operation that overwrites the person's work, so it is checked here.
 */
export const checkedSnapshotPaths = (paths: readonly string[]): readonly string[] =>
  paths.map((path) => {
    const trimmed = path.trim()
    if (trimmed === '') throw new Error('a restore path may not be empty')
    if (trimmed.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
      throw new Error(`a restore path must stay inside ${SNAPSHOT_WORK_TREE}: ${trimmed}`)
    }
    if (trimmed.split(/[\\/]/).includes('..')) {
      throw new Error(`a restore path may not leave ${SNAPSHOT_WORK_TREE}: ${trimmed}`)
    }

    return trimmed
  })

/** Put one snapshot's files back into the work tree: the whole tree, or the paths that were named. */
export const restoreCommand = (
  conversationId: number,
  turn: number,
  paths: readonly string[] = [],
): string => {
  const want = quoted(`turn ${String(turn)}${snapshotConversationMark(conversationId)}`.trimEnd())
  const selected = checkedSnapshotPaths(paths)

  return [
    SNAPSHOT_PREAMBLE,
    'fail() {',
    '  echo "cake-restore: failed $1"',
    '  exit 0',
    '}',
    'if [ ! -f "$GIT_DIR/HEAD" ]; then echo "cake-restore: missing"; exit 0; fi',
    'if [ ! -d "$GIT_WORK_TREE" ]; then fail "the workspace directory is missing"; fi',
    'cd "$GIT_WORK_TREE" || fail "the workspace directory is unreadable"',
    `sha=$(git log --format='%H %s' 2>/dev/null | awk -v want=${want}`
      + " 'index($0, want) != 0 { print $1; exit }')",
    'if [ -z "$sha" ]; then echo "cake-restore: missing"; exit 0; fi',
    ...(selected.length === 0
      ? [
          'git checkout "$sha" -- . >/dev/null 2>&1 || fail "the snapshot could not be checked out"',
          // A restore means the tree as it was: a file the snapshot never knew is not part of it.
          'git diff --name-only --diff-filter=A "$sha" HEAD 2>/dev/null | while IFS= read -r gone; do rm -f -- "$gone"; done',
        ]
      : [`git checkout "$sha" -- ${selected.map(quoted).join(' ')} >/dev/null 2>&1`
          + ' || fail "those paths are not in the snapshot"']),
    // The index now holds the snapshot for those paths, so it names what the restore put back.
    'restored=$(git diff --cached --name-only 2>/dev/null | wc -l)',
    'echo "cake-restore: restored $restored $sha"',
  ].join('\n')
}
