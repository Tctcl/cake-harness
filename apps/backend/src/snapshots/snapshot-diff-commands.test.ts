import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  SNAPSHOT_DIFF_MAX_BYTES,
  SNAPSHOT_FILE_DIFF_MAX_BYTES,
  applyPatchCommand,
  fileDiffCommand,
  revertFileCommand,
  turnDiffCommand,
} from './snapshot-diff-commands.js'
import { hunkPatch, parseDiffOutput, parseUnifiedDiff } from './snapshot-diff.js'
import { snapshotCommand } from './snapshot-commands.js'

describe('turnDiffCommand', () => {
  const script = turnDiffCommand(12, 3)

  it('diffs the turn against its parent in the shadow store', () => {
    expect(script).toContain('git rev-parse --verify -q "$sha^"')
    expect(script).toContain('git hash-object -t tree /dev/null')
    expect(script).toContain('git -c core.quotepath=false diff --no-renames')
    expect(script).toContain('"$base" "$sha"')
  })

  it('names the turn with the separator that keeps one conversation id from matching another', () => {
    expect(script).toContain("want='turn 3 · 12 · '")
  })

  it('measures the whole diff before capping what it prints', () => {
    expect(script).toContain(`head -c ${String(SNAPSHOT_DIFF_MAX_BYTES)}`)
    expect(script).toContain('wc -c <')
    expect(script).toContain('echo "cake-bytes:')
  })

  it('says a store with nothing in it and a missing turn apart', () => {
    expect(script).toContain('echo "cake-diff: none"')
    expect(script).toContain('echo "cake-diff: missing"')
  })
})

describe('fileDiffCommand', () => {
  it('asks for one path only, at the larger cap a hunk needs', () => {
    const script = fileDiffCommand(12, 3, 'board/placement.kicad_pcb')

    expect(script).toContain(`head -c ${String(SNAPSHOT_FILE_DIFF_MAX_BYTES)}`)
    expect(script).toContain("-- 'board/placement.kicad_pcb' > ")
  })

  it('quotes a path so a space or an apostrophe survives the shell', () => {
    expect(fileDiffCommand(12, 3, "notes/it's here.txt")).toContain("-- 'notes/it'\\''s here.txt'")
  })
})

describe('revertFileCommand', () => {
  const script = revertFileCommand(12, 3, 'gerbers.zip')

  it('puts a path back to the snapshot before the turn, or removes one the turn created', () => {
    expect(script).toContain('git cat-file -e "$base:$path"')
    expect(script).toContain('git checkout "$base" -- "$path"')
    expect(script).toContain('rm -f -- "$path"')
    expect(script).toContain("path='gerbers.zip'")
  })

  it('writes the work tree only, never the user repository', () => {
    expect(script).toContain('cd "$GIT_WORK_TREE"')
    // The snapshot itself is the undo point; a revert of a path is not a new snapshot.
    expect(script).not.toContain('git commit')
  })
})

describe('applyPatchCommand', () => {
  const patch = [
    'diff --git a/x.txt b/x.txt',
    '--- a/x.txt',
    '+++ b/x.txt',
    '@@ -1 +1 @@',
    '-one',
    '+two',
    '',
  ].join('\n')

  it('reverses exactly the hunk it was given, against the work tree', () => {
    const script = applyPatchCommand(patch)

    expect(script).toContain('git apply -R -p1 --whitespace=nowarn')
    expect(script).toContain("<<'CAKE_PATCH_EOF'")
    expect(script).toContain('+two')
  })

  it('refuses a patch that would end the here-document early', () => {
    expect(() => applyPatchCommand(`${patch}CAKE_PATCH_EOF\n`)).toThrow(/cannot be reverted/u)
  })

  it('refuses an empty patch rather than running git apply on nothing', () => {
    expect(() => applyPatchCommand('\n')).toThrow(/needs a hunk/u)
    expect(() => applyPatchCommand('')).toThrow(/needs a hunk/u)
  })
})

/** A machine without `sh` and `git` (a Windows box without git-bash, an unusual CI image) skips rather than fails. */
const shellAvailable = (): boolean => {
  try {
    execFileSync('sh', ['-c', 'git --version'], { stdio: 'ignore' })

    return true
  } catch {
    return false
  }
}

/**
 * The scripts are shell, so only running them says whether they work. `/home/dev` is a container path; here it is
 * rewritten to a temporary directory, which is the whole difference between the two hosts.
 */
describe.skipIf(!shellAvailable())('the diff and revert scripts in a real shell', () => {
  const at = (turn: number): number => Date.UTC(2026, 11, 2, 10, 20, turn)

  const withWorkspace = (body: (project: string, run: (script: string) => string) => void): void => {
    const root = mkdtempSync(join(tmpdir(), 'cake-diff-'))
    const home = join(root, 'home').replaceAll('\\', '/')
    // The container's work tree is `/home/dev/workspace`, so the fixture stands in for that directory.
    const project = join(home, 'workspace')
    const run = (script: string): string =>
      execFileSync('sh', ['-c', script.replaceAll('/home/dev', home)], { encoding: 'utf8' })
    try {
      mkdirSync(project, { recursive: true })
      body(project, run)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('reads a turn, reverts one hunk of it, then one whole file', { timeout: 60_000 }, () => {
    withWorkspace((project, run) => {
      const placement = join(project, 'placement.kicad_pcb')
      const extra = join(project, 'gerbers.zip')
      writeFileSync(placement, 'placed\nkept\nlast\n')
      run(snapshotCommand({ conversationId: 12, at: at(1) }))

      writeFileSync(placement, 'placed\nshifted\nlast\ntail\n')
      writeFileSync(extra, 'a made-up archive\n')
      run(snapshotCommand({ conversationId: 12, at: at(2), answer: 45 }))

      const output = parseDiffOutput(run(turnDiffCommand(12, 2)))
      expect(output.none).toBe(false)
      expect(output.missing).toBe(false)
      expect(output.sha).not.toBeNull()
      expect(output.base).not.toBeNull()

      const files = parseUnifiedDiff(output.diff)
      expect(files.map((file) => file.path)).toEqual(['gerbers.zip', 'placement.kicad_pcb'])
      expect(files.map((file) => file.status)).toEqual(['added', 'modified'])

      const edited = files.find((file) => file.path === 'placement.kicad_pcb')
      expect(edited?.added).toBe(2)
      expect(edited?.deleted).toBe(1)

      // One file's diff is the same patch, and it is what a hunk revert is rebuilt from.
      const single = parseDiffOutput(run(fileDiffCommand(12, 2, 'placement.kicad_pcb')))
      const file = parseUnifiedDiff(single.diff)[0]
      const patch = file === undefined ? undefined : hunkPatch(file, 0)
      expect(patch).toBeDefined()

      expect(run(applyPatchCommand(patch ?? ''))).toContain('cake-revert: reverted')
      expect(readFileSync(placement, 'utf8')).toBe('placed\nkept\nlast\n')

      // The whole path goes back to the state before the turn; a file the turn created is not part of that state.
      expect(run(revertFileCommand(12, 2, 'gerbers.zip'))).toContain('cake-revert: reverted')
      expect(existsSync(extra)).toBe(false)
      expect(readFileSync(placement, 'utf8')).toBe('placed\nkept\nlast\n')
    })
  })

  it('refuses a hunk whose context the work tree no longer has, rather than overwriting it', { timeout: 60_000 }, () => {
    withWorkspace((project, run) => {
      const file = join(project, 'answer.txt')
      writeFileSync(file, 'one\ntwo\nthree\n')
      run(snapshotCommand({ conversationId: 12, at: at(1) }))
      writeFileSync(file, 'one\nTWO\nthree\n')
      run(snapshotCommand({ conversationId: 12, at: at(2) }))

      const parsed = parseUnifiedDiff(parseDiffOutput(run(turnDiffCommand(12, 2))).diff)[0]
      const patch = parsed === undefined ? undefined : hunkPatch(parsed, 0)
      expect(patch).toBeDefined()

      // The person changed the file again after that turn, so the hunk no longer fits where it did.
      writeFileSync(file, 'rewritten\nby hand\n')
      const answer = run(applyPatchCommand(patch ?? ''))

      expect(answer).toContain('cake-revert: failed')
      expect(readFileSync(file, 'utf8')).toBe('rewritten\nby hand\n')
    })
  })

  it('answers a turn the conversation never had, and a store that holds nothing', () => {
    withWorkspace((_workspace, run) => {
      expect(parseDiffOutput(run(turnDiffCommand(12, 1)))).toMatchObject({ none: true, missing: false })
      run(snapshotCommand({ conversationId: 12, at: at(1) }))
      expect(parseDiffOutput(run(turnDiffCommand(12, 7)))).toMatchObject({ none: false, missing: true })
      expect(run(revertFileCommand(12, 7, 'anything.txt'))).toContain('cake-revert: missing')
    })
  })
})
