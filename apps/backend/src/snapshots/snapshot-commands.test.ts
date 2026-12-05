import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  SNAPSHOT_EXCLUDES,
  SNAPSHOT_GIT_DIR,
  SNAPSHOT_LARGE_FILE_BYTES,
  SNAPSHOT_WORK_TREE,
  checkedSnapshotPaths,
  largeFileScanArgs,
  listCommand,
  reportCommand,
  restoreCommand,
  snapshotCommand,
  snapshotSubject,
} from './snapshot-commands.js'
import { parseSnapshotList, parseSnapshotReport } from './snapshot-report.js'

describe('checkedSnapshotPaths', () => {
  it('keeps paths relative to the work tree', () => {
    expect(checkedSnapshotPaths(['src/main.c', './board/placement.kicad_pcb', 'a b/c'])).toEqual([
      'src/main.c',
      './board/placement.kicad_pcb',
      'a b/c',
    ])
  })

  it('refuses something a restore could write outside the work tree', () => {
    expect(() => checkedSnapshotPaths(['/etc/passwd'])).toThrow(/stay inside/u)
    expect(() => checkedSnapshotPaths(['C:/Windows/System32'])).toThrow(/stay inside/u)
    expect(() => checkedSnapshotPaths(['../home/dev/.ssh/authorized_keys'])).toThrow(/may not leave/u)
    expect(() => checkedSnapshotPaths(['board/../../etc/shadow'])).toThrow(/may not leave/u)
    expect(() => checkedSnapshotPaths(['  '])).toThrow(/may not be empty/u)
  })
})

describe('snapshotSubject', () => {
  it('names the turn, the conversation and the instant', () => {
    expect(snapshotSubject(4, 12, Date.UTC(2026, 11, 2, 10, 20, 0))).toBe('turn 4 · 12 · 2026-12-02T10:20:00.000Z')
  })
})

describe('snapshotCommand', () => {
  const script = snapshotCommand({ conversationId: 12, at: Date.UTC(2026, 11, 2, 10, 20, 0) })

  it('stores the turn in the shadow repository, never in the work tree', () => {
    expect(script).toContain(`export GIT_DIR='${SNAPSHOT_GIT_DIR}'`)
    expect(script).toContain(`export GIT_WORK_TREE='${SNAPSHOT_WORK_TREE}'`)
    expect(script).toContain('git init -q')
    // The work tree is only ever read: no repository of the user's is initialised or committed to.
    expect(script).not.toContain('cd "$GIT_WORK_TREE" && git init')
  })

  it('pins the identity instead of reading the container gitconfig', () => {
    expect(script).toContain('GIT_AUTHOR_NAME=Cake GIT_AUTHOR_EMAIL=snapshots@cake.local')
    expect(script).toContain('GIT_COMMITTER_NAME=Cake GIT_COMMITTER_EMAIL=snapshots@cake.local')
  })

  it('commits one turn with the machine-generated subject', () => {
    expect(script).toContain('turn $turn · 12 · 2026-12-02T10:20:00.000Z')
    // Nothing to commit is not a failure and leaves no note behind.
    expect(script).toContain('echo "cake-snapshot: unchanged"')
  })

  it('keeps large files out of the store and reports them instead', () => {
    expect(script).toContain(`'+${String(SNAPSHOT_LARGE_FILE_BYTES)}c'`)
    expect(script).toContain('cut -f 1 "$cake/large-files"')
    expect(script).toContain('git rm --cached -q --ignore-unmatch')
  })

  it('writes the excludes git reads for this repository', () => {
    for (const name of SNAPSHOT_EXCLUDES) expect(script).toContain(`'**/${name}'`)
    expect(script).toContain('> "$GIT_DIR/info/exclude"')
  })
})

describe('largeFileScanArgs', () => {
  it('prunes every excluded directory before looking at size', () => {
    const args = largeFileScanArgs()

    expect(args.slice(0, 3)).toEqual(['find', '.', '('])
    expect(args.join(' ')).toContain(`-size +${String(SNAPSHOT_LARGE_FILE_BYTES)}c`)
    expect(args.filter((word) => word === '-name')).toHaveLength(SNAPSHOT_EXCLUDES.length)
    expect(args.at(-2)).toBe('-printf')
    expect(args.at(-1)).toBe('%P\t%s\n')
  })
})

/**
 * The script is shell, so only running it says whether it works. `/home/dev` is a container path; here it is rewritten
 * to a temporary directory, which is the whole difference between the two hosts. A machine without `sh`, `git` and
 * GNU `find` (a developer's Windows box without git-bash, an unusual CI image) skips this rather than failing.
 */
/**
 * The script is shell, so only running it says whether it works. `/home/dev` is a container path; here it is rewritten
 * to a temporary directory, which is the whole difference between the two hosts. A machine without `sh`, `git` and
 * GNU `find` (a developer's Windows box without git-bash, an unusual CI image) skips this rather than failing.
 */
const shellAvailable = (): boolean => {
  try {
    execFileSync('sh', ['-c', 'git --version && find --version'], { stdio: 'ignore' })

    return true
  } catch {
    return false
  }
}

const storeBytes = (directory: string): number =>
  readdirSync(directory, { withFileTypes: true }).reduce((total, entry) => {
    const path = join(directory, entry.name)

    return total + (entry.isDirectory() ? storeBytes(path) : statSync(path).size)
  }, 0)

describe.skipIf(!shellAvailable())('the snapshot scripts in a real shell', () => {
  const at = (turn: number): number => Date.UTC(2026, 11, 2, 10, 20, turn)

  const withWorkspace = (body: (home: string, project: string, run: (script: string) => string) => void): void => {
    const root = mkdtempSync(join(tmpdir(), 'cake-snapshot-'))
    const home = join(root, 'home').replaceAll('\\', '/')
    // The container's work tree is `/home/dev/workspace`, so the fixture stands in for that directory.
    const project = join(home, 'workspace')
    const run = (script: string): string =>
      execFileSync('sh', ['-c', script.replaceAll('/home/dev', home)], { encoding: 'utf8' })
    try {
      mkdirSync(project, { recursive: true })
      body(home, project, run)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // A hundred megabytes of temporary files and two git commits: slower than a unit test, still a shell test.
  it('commits a turn, keeps a large file out of the store, and puts a turn back', { timeout: 60_000 }, () => {
    withWorkspace((home, project, run) => {
      writeFileSync(join(project, 'placement.kicad_pcb'), 'placed\n')
      // A name git would read as a glob if the exclude file were written naively, and too big to store.
      const large = join(project, 'fabrication', 'out[1].zip')
      mkdirSync(join(project, 'fabrication'), { recursive: true })
      writeFileSync(large, Buffer.alloc(SNAPSHOT_LARGE_FILE_BYTES + 1))
      // A large file inside a directory the store never holds is not even reported.
      mkdirSync(join(project, 'node_modules', 'big'), { recursive: true })
      writeFileSync(join(project, 'node_modules', 'big', 'blob.js'), Buffer.alloc(SNAPSHOT_LARGE_FILE_BYTES + 1))

      expect(run(snapshotCommand({ conversationId: 12, at: at(1) }))).toContain('cake-snapshot: committed 1')
      const first = parseSnapshotReport(run(reportCommand(null)))

      expect(first.largeFiles.map((file) => file.path)).toEqual(['fabrication/out[1].zip'])
      expect(first.largeFiles[0]?.bytes).toBe(SNAPSHOT_LARGE_FILE_BYTES + 1)

      writeFileSync(join(project, 'placement.kicad_pcb'), 'placed\nshifted\n')
      writeFileSync(join(project, 'gerbers.zip'), 'not really a zip\n')
      expect(run(snapshotCommand({ conversationId: 12, at: at(2) }))).toContain('cake-snapshot: committed 2')

      // Nothing changed, so nothing is committed and the turn is unaffected.
      expect(run(snapshotCommand({ conversationId: 12, at: at(3) }))).toContain('cake-snapshot: unchanged')

      const report = parseSnapshotReport(run(reportCommand(first.head)))

      expect(report.diff).toEqual({ changed: 1, added: 1, deleted: 0 })

      const list = parseSnapshotList(run(listCommand(12)))
      expect(list.map((entry) => entry.turn)).toEqual([2, 1])
      expect(list[0]?.diff).toEqual({ changed: 1, added: 1, deleted: 0 })

      // The store must not hold the large file: it is excluded before anything is staged.
      const stored = execFileSync(
        'git',
        ['--git-dir', join(home, '.cake', 'snapshots'), 'ls-files'],
        { encoding: 'utf8' },
      )
      expect(stored).not.toContain('out[1]')
      expect(stored).toContain('placement.kicad_pcb')
      expect(stored).not.toContain('node_modules')

      const restored = run(restoreCommand(12, 1))
      expect(restored).toContain(`cake-restore: restored 1 ${String(first.head)}`)
      expect(readFileSync(join(project, 'placement.kicad_pcb'), 'utf8')).toBe('placed\n')
      // A file that did not exist in that turn is not part of the tree it restores.
      expect(existsSync(join(project, 'gerbers.zip'))).toBe(false)
      // Nothing above 50 MB reached the object database: the excludes are written before anything is staged.
      expect(storeBytes(join(home, '.cake', 'snapshots'))).toBeLessThan(SNAPSHOT_LARGE_FILE_BYTES)
    })
  })

  it('refuses a turn the conversation never had', () => {
    withWorkspace((_home, project, run) => {
      writeFileSync(join(project, 'a.txt'), 'one\n')
      run(snapshotCommand({ conversationId: 12, at: at(1) }))

      expect(run(restoreCommand(12, 7))).toContain('cake-restore: missing')
      expect(run(restoreCommand(99, 1))).toContain('cake-restore: missing')
    })
  })
})
