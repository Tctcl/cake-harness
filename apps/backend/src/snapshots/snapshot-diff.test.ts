import { describe, expect, it } from 'vitest'

import {
  hunkPatch,
  parseDiffOutput,
  parseRevertOutcome,
  parseUnifiedDiff,
  pathOfDiffLine,
  unquotePath,
} from './snapshot-diff.js'

/** A diff of the shape git prints with `--no-renames --unified=3`: one edited file, one new binary, one deleted text. */
const TURN_DIFF = [
  'diff --git a/board/placement.kicad_pcb b/board/placement.kicad_pcb',
  'index 1111111..2222222 100644',
  '--- a/board/placement.kicad_pcb',
  '+++ b/board/placement.kicad_pcb',
  '@@ -1,3 +1,4 @@',
  ' placed',
  '+shifted',
  ' more',
  '@@ -10,2 +11,1 @@',
  ' gone',
  '-removed',
  'diff --git a/gerbers.zip b/gerbers.zip',
  'new file mode 100644',
  'index 0000000..3333333',
  'Binary files /dev/null and b/gerbers.zip differ',
  'diff --git a/notes.txt b/notes.txt',
  'deleted file mode 100644',
  'index 4444444..0000000',
  '--- a/notes.txt',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-the whole file',
  '',
].join('\n')

describe('pathOfDiffLine', () => {
  it('reads the path out of the two halves git prints', () => {
    expect(pathOfDiffLine('diff --git a/notes.txt b/notes.txt')).toBe('notes.txt')
    expect(pathOfDiffLine('diff --git a/board/placement.kicad_pcb b/board/placement.kicad_pcb'))
      .toBe('board/placement.kicad_pcb')
  })

  it('keeps a path with a space whole, because the halves are the same length', () => {
    expect(pathOfDiffLine('diff --git a/a b.txt b/a b.txt')).toBe('a b.txt')
    expect(pathOfDiffLine('diff --git a/out/1 x/2 y.png b/out/1 x/2 y.png')).toBe('out/1 x/2 y.png')
  })

  it('unquotes the path git had to quote', () => {
    expect(unquotePath('"a/tab\\there"')).toBe('a/tab\there')
    expect(unquotePath('"a/quote\\"here"')).toBe('a/quote"here')
    expect(unquotePath('a/plain')).toBe('a/plain')
    expect(pathOfDiffLine('diff --git "a/tab\\tx" "b/tab\\tx"')).toBe('tab\tx')
  })

  it('refuses a line whose halves do not name the same path', () => {
    expect(pathOfDiffLine('diff --git a/one.txt b/two.txt')).toBeUndefined()
    expect(pathOfDiffLine('diff --git')).toBeUndefined()
  })
})

describe('parseUnifiedDiff', () => {
  const files = parseUnifiedDiff(TURN_DIFF)

  it('names every path the turn changed, in git order', () => {
    expect(files.map((file) => file.path)).toEqual(['board/placement.kicad_pcb', 'gerbers.zip', 'notes.txt'])
  })

  it('says which way each path changed', () => {
    expect(files.map((file) => file.status)).toEqual(['modified', 'added', 'deleted'])
  })

  it('counts the added and removed lines of each file', () => {
    expect(files.map((file) => [file.added, file.deleted])).toEqual([[1, 1], [0, 0], [0, 1]])
  })

  it('keeps a binary file to its name, with no hunk to show or revert', () => {
    const binary = files[1]

    expect(binary?.binary).toBe(true)
    expect(binary?.hunks).toEqual([])
  })

  it('keeps each hunk as git printed it, markers included', () => {
    expect(files[0]?.hunks.map((hunk) => hunk.header)).toEqual(['@@ -1,3 +1,4 @@', '@@ -10,2 +11,1 @@'])
    expect(files[0]?.hunks[0]?.lines).toEqual([' placed', '+shifted', ' more'])
  })

  it('keeps the header a patch needs, and nothing more', () => {
    expect(files[0]?.header).toEqual([
      'diff --git a/board/placement.kicad_pcb b/board/placement.kicad_pcb',
      'index 1111111..2222222 100644',
      '--- a/board/placement.kicad_pcb',
      '+++ b/board/placement.kicad_pcb',
    ])
  })

  it('reads a diff the cap cut in the middle of a hunk to its last complete line', () => {
    const clipped = parseUnifiedDiff(TURN_DIFF.slice(0, TURN_DIFF.indexOf(' more') + 2))

    expect(clipped.map((file) => file.path)).toEqual(['board/placement.kicad_pcb'])
    expect(clipped[0]?.hunks[0]?.lines).toEqual([' placed', '+shifted', ' m'])
  })

  it('has nothing to say about an empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual([])
  })
})

describe('hunkPatch', () => {
  const [edited, binary] = parseUnifiedDiff(TURN_DIFF)

  it('rebuilds exactly one hunk under the header git printed for the file', () => {
    expect(edited === undefined ? undefined : hunkPatch(edited, 1)).toBe([
      'diff --git a/board/placement.kicad_pcb b/board/placement.kicad_pcb',
      'index 1111111..2222222 100644',
      '--- a/board/placement.kicad_pcb',
      '+++ b/board/placement.kicad_pcb',
      '@@ -10,2 +11,1 @@',
      ' gone',
      '-removed',
      '',
    ].join('\n'))
  })

  it('answers nothing for a hunk the file does not have', () => {
    expect(edited === undefined ? 'missing' : hunkPatch(edited, 5)).toBeUndefined()
    expect(binary === undefined ? 'missing' : hunkPatch(binary, 0)).toBeUndefined()
  })
})

describe('parseDiffOutput', () => {
  it('reads the commit, its parent, the measured size and the patch', () => {
    const output = parseDiffOutput([
      'cake-sha: abc1234',
      'cake-base: def5678',
      'cake-bytes: 400',
      'cake-diff:',
      'diff --git a/x b/x',
      "index 1..2 100644",
      '--- a/x',
      '+++ b/x',
      '@@ -1 +1 @@',
      '-one',
      '+two',
      '',
      'cake-end',
      '',
    ].join('\n'))

    expect(output.sha).toBe('abc1234')
    expect(output.base).toBe('def5678')
    expect(output.bytes).toBe(400)
    expect(output.none).toBe(false)
    expect(output.missing).toBe(false)
    expect(output.diff.split('\n').slice(0, 2)).toEqual(['diff --git a/x b/x', 'index 1..2 100644'])
  })

  it('tells a store that holds nothing from a turn it does not hold', () => {
    expect(parseDiffOutput('cake-diff: none\n')).toMatchObject({ none: true, missing: false, sha: null })
    expect(parseDiffOutput('cake-diff: missing\n')).toMatchObject({ none: false, missing: true, sha: null })
  })

  it('counts a diff it could not measure as empty rather than guessing', () => {
    expect(parseDiffOutput('cake-sha: abc\n')).toMatchObject({ bytes: 0, base: null, diff: '' })
  })
})

describe('parseRevertOutcome', () => {
  it('reads what the revert script answered', () => {
    expect(parseRevertOutcome('cake-revert: reverted board/x.c\n')).toEqual({ status: 'reverted' })
    expect(parseRevertOutcome('cake-revert: missing\n')).toEqual({ status: 'missing' })
    expect(parseRevertOutcome('cake-revert: failed the hunk does not apply\n')).toEqual({
      status: 'failed',
      reason: 'the hunk does not apply',
    })
  })

  it('says the result was unknown rather than calling it a success', () => {
    expect(parseRevertOutcome('')).toEqual({ status: 'failed', reason: 'the revert did not report a result' })
  })
})
