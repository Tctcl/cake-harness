/**
 * The commands Cake runs in a workspace container to read a turn's diff and to revert part of it.
 *
 * They share the snapshot preamble, so they read the same shadow repository the snapshot and restore scripts write: a
 * turn's diff is its commit against its parent, and a revert puts a path — or one hunk of it — back the way that parent
 * had it. Every script is a pure builder; `snapshot-diff.ts` is what reads them back.
 */

import {
  SNAPSHOT_GIT_DIR,
  SNAPSHOT_PREAMBLE,
  quoted,
  snapshotConversationMark,
} from './snapshot-commands.js'

/**
 * How much of a turn's diff is transferred. A board, a netlist and a generated report are text, so a real turn is far
 * below this; a file this cap cuts off still appears in the list, with no hunks and a line saying the diff was clipped.
 */
export const SNAPSHOT_DIFF_MAX_BYTES = 256 * 1024

/** One file's diff, which is only ever read to rebuild one hunk of it: the same file at a larger cap. */
export const SNAPSHOT_FILE_DIFF_MAX_BYTES = 1024 * 1024

/** A diff is a read in the store; a revert writes the work tree, so both stay well under the snapshot's own budget. */
export const SNAPSHOT_DIFF_TIMEOUT_SECONDS = 20

/** The here-document a patch is read from. A line of the patch that looked like it would end it early; checked below. */
const PATCH_DELIMITER = 'CAKE_PATCH_EOF'

/** `turn 3 · 12 · ` — the prefix of exactly one conversation's turn 3, with the separator that keeps 12 from matching 120. */
export const turnMark = (conversationId: number, turn: number): string =>
  `turn ${String(turn)}${snapshotConversationMark(conversationId)}`

/**
 * Find the turn's commit and the one before it. A store whose first snapshot is this turn has no parent to diff against,
 * so git's empty tree stands in: every path then reads as added, which is what that turn did to the workspace.
 */
const resolveTurn = (conversationId: number, turn: number): string => [
  'if [ ! -f "$GIT_DIR/HEAD" ]; then echo "cake-diff: none"; exit 0; fi',
  `want=${quoted(turnMark(conversationId, turn))}`,
  `sha=$(git log --format='%H %s' 2>/dev/null | awk -v want="$want" 'index($0, want) != 0 { print $1; exit }')`,
  'if [ -z "$sha" ]; then echo "cake-diff: missing"; exit 0; fi',
  'base=$(git rev-parse --verify -q "$sha^" 2>/dev/null || git hash-object -t tree /dev/null 2>/dev/null)',
  // The work tree is a filesystem the container may have lost; the store is still readable without it.
  'mkdir -p "$cake" 2>/dev/null',
].join('\n')

/** The diff itself, written to a file first so the cap is applied to a measured length rather than guessed. */
const printDiff = (file: string, cap: number, paths: readonly string[]): string => [
  // `--no-renames` makes a moved path one add and one delete, which is what a per-path revert can act on; `quotepath`
  // off keeps a name with an accent as the bytes the work tree has rather than as octal escapes.
  `git -c core.quotepath=false diff --no-renames --no-color --no-ext-diff --unified=3 "$base" "$sha"`
    + `${paths.length === 0 ? '' : ` -- ${paths.map(quoted).join(' ')}`} > ${quoted(file)} 2>/dev/null`,
  `echo "cake-bytes: $(wc -c < ${quoted(file)} 2>/dev/null | tr -dc '0-9')"`,
  'echo "cake-diff:"',
  `head -c ${String(cap)} ${quoted(file)} 2>/dev/null`,
  'echo ""',
  'echo "cake-end"',
].join('\n')

/** What one turn changed, as one patch: `git diff <turn>^ <turn>`, capped. */
export const turnDiffCommand = (conversationId: number, turn: number): string => [
  SNAPSHOT_PREAMBLE,
  resolveTurn(conversationId, turn),
  'echo "cake-sha: $sha"',
  'echo "cake-base: $base"',
  printDiff(`${SNAPSHOT_GIT_DIR}/cake/turn.diff`, SNAPSHOT_DIFF_MAX_BYTES, []),
].join('\n')

/**
 * One path's diff for the same turn. A revert rebuilds the hunk it applies from this: the turn's whole diff may have been
 * clipped before it reached the file the person asked about.
 */
export const fileDiffCommand = (conversationId: number, turn: number, path: string): string => [
  SNAPSHOT_PREAMBLE,
  resolveTurn(conversationId, turn),
  'echo "cake-sha: $sha"',
  'echo "cake-base: $base"',
  printDiff(`${SNAPSHOT_GIT_DIR}/cake/file.diff`, SNAPSHOT_FILE_DIFF_MAX_BYTES, [path]),
].join('\n')

/**
 * Put one path back the way the snapshot before this turn had it. A file the turn created is removed instead: the earlier
 * state is a tree without it, and an empty file is not that.
 */
export const revertFileCommand = (conversationId: number, turn: number, path: string): string => [
  SNAPSHOT_PREAMBLE,
  'fail() { echo "cake-revert: failed $1"; exit 0; }',
  'if [ ! -f "$GIT_DIR/HEAD" ]; then echo "cake-revert: missing"; exit 0; fi',
  `want=${quoted(turnMark(conversationId, turn))}`,
  `sha=$(git log --format='%H %s' 2>/dev/null | awk -v want="$want" 'index($0, want) != 0 { print $1; exit }')`,
  'if [ -z "$sha" ]; then echo "cake-revert: missing"; exit 0; fi',
  'base=$(git rev-parse --verify -q "$sha^" 2>/dev/null || git hash-object -t tree /dev/null 2>/dev/null)',
  // The work tree is what a revert writes, so it has to be there; the store never has to be.
  'if [ ! -d "$GIT_WORK_TREE" ]; then fail "the workspace directory is missing"; fi',
  'cd "$GIT_WORK_TREE" || fail "the workspace directory is unreadable"',
  `path=${quoted(path)}`,
  'if git cat-file -e "$base:$path" 2>/dev/null; then',
  // `checkout` writes the blob into the work tree and the store's index, exactly as `restore` does; the next snapshot's
  // `git add -A` reads the work tree, so the index is bookkeeping either way.
  '  git checkout "$base" -- "$path" >/dev/null 2>&1 || fail "the file could not be checked out"',
  'else',
  '  rm -f -- "$path" || fail "the file could not be removed"',
  'fi',
  'echo "cake-revert: reverted $path"',
].join('\n')

/**
 * Apply one hunk's reverse patch to the work tree. The patch arrives as a quoted here-document, so nothing about the file
 * is parsed by the shell; `-R` is what makes the turn's own change the thing being undone.
 */
export const applyPatchCommand = (patch: string): string => {
  const body = patch.replace(/\n$/, '')
  if (body.trim() === '') throw new Error('a revert needs a hunk')
  if (body.split('\n').includes(PATCH_DELIMITER)) {
    // The patch holds a line that would end the here-document early: refuse rather than write half a patch.
    throw new Error('the diff holds a line that cannot be reverted')
  }

  return [
    SNAPSHOT_PREAMBLE,
    'fail() { echo "cake-revert: failed $1"; exit 0; }',
    'mkdir -p "$cake" 2>/dev/null || fail "the snapshot directory is unreadable"',
    `patch=${quoted(`${SNAPSHOT_GIT_DIR}/cake/revert.patch`)}`,
    `cat > "$patch" <<'${PATCH_DELIMITER}'`,
    body,
    PATCH_DELIMITER,
    'if [ ! -d "$GIT_WORK_TREE" ]; then fail "the workspace directory is missing"; fi',
    'cd "$GIT_WORK_TREE" || fail "the workspace directory is unreadable"',
    // `--whitespace=nowarn` because a whitespace error here would be the turn's, not the revert's, to fix.
    'if ! git apply -R -p1 --whitespace=nowarn "$patch" > "$cake/revert.out" 2>&1; then',
    '  fail "$(head -n 1 "$cake/revert.out" 2>/dev/null)"',
    'fi',
    'rm -f "$patch" 2>/dev/null',
    'echo "cake-revert: reverted"',
  ].join('\n')
}
