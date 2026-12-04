import { describe, expect, it } from 'vitest'

import {
  formatBytes,
  parseLargeFiles,
  parseRestoreOutcome,
  parseSnapshotList,
  parseSnapshotOutcome,
  parseSnapshotReport,
  snapshotLine,
  snapshotSummary,
  summariseDiff,
} from './snapshot-report.js'

describe('summariseDiff', () => {
  it('counts added, deleted and changed paths from git name-status', () => {
    expect(summariseDiff('', 'A\ta.zip\nD\tb.c\nM\tc.kicad_pcb\nR100\td\told/e')).toEqual({
      changed: 2,
      added: 1,
      deleted: 1,
    })
  })

  it('falls back to the numstat lines when there is no status view', () => {
    expect(summariseDiff('1\t0\ta\n0\t3\tb\n-\t-\tblob.bin', '')).toEqual({ changed: 3, added: 0, deleted: 0 })
  })

  it('reports nothing when nothing changed', () => {
    expect(summariseDiff('', '\n')).toEqual({ changed: 0, added: 0, deleted: 0 })
  })
})

describe('parseLargeFiles', () => {
  it('reads the path and the size the scan printed', () => {
    expect(parseLargeFiles('fabrication/out.zip\t390070272\nmodels/board.step\t52428800\n')).toEqual([
      { path: 'fabrication/out.zip', bytes: 390070272 },
      { path: 'models/board.step', bytes: 52428800 },
    ])
  })

  it('ignores a line it cannot read', () => {
    expect(parseLargeFiles('').valueOf()).toEqual([])
    expect(parseLargeFiles('no size here')).toEqual([])
  })
})

describe('formatBytes', () => {
  it('rounds to the unit a person reads', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(18 * 1024)).toBe('18 KB')
    expect(formatBytes(390070272)).toBe('372 MB')
    expect(formatBytes(1.4 * 1024 * 1024 * 1024)).toBe('1.4 GB')
  })
})

describe('snapshotSummary', () => {
  const report = (overrides: Parameters<typeof snapshotSummary>[0]['diff'] | null = null) => ({
    head: 'abc123',
    diff: overrides ?? { changed: 0, added: 0, deleted: 0 },
    largeFiles: [],
    failure: null,
  })

  it('is the one line the issue asked for', () => {
    expect(snapshotSummary({
      head: 'abc123',
      diff: { changed: 12, added: 1, deleted: 1 },
      largeFiles: [{ path: 'fabrication/out.zip', bytes: 390070272 }],
      failure: null,
    })).toBe(
      'Since your last turn: 12 files changed, 1 deleted, 1 added (372 MB not snapshotted: fabrication/out.zip)',
    )
  })

  it('says nothing when nothing changed', () => {
    expect(snapshotSummary(report())).toBeUndefined()
  })

  it('names one file and counts the rest', () => {
    expect(snapshotSummary({
      head: 'abc123',
      diff: { changed: 2, added: 0, deleted: 0 },
      largeFiles: [
        { path: 'a.zip', bytes: 1024 },
        { path: 'b.zip', bytes: 1024 },
        { path: 'c.zip', bytes: 1024 },
        { path: 'd.zip', bytes: 1024 },
      ],
      failure: null,
    })).toBe('Since your last turn: 2 files changed (4 KB not snapshotted: a.zip, b.zip, c.zip and 1 more)')
  })

  it('reads as one line even when only a large file appeared', () => {
    expect(snapshotSummary({
      head: 'abc123',
      diff: { changed: 0, added: 0, deleted: 0 },
      largeFiles: [{ path: 'fabrication/out.zip', bytes: 390070272 }],
      failure: null,
    })).toBe('Not snapshotted: fabrication/out.zip (372 MB)')
  })

  it('replaces the change summary with the reason a snapshot failed', () => {
    expect(snapshotSummary({
      head: 'abc123',
      diff: { changed: 4, added: 0, deleted: 0 },
      largeFiles: [],
      failure: 'the snapshot did not finish within 60 s',
    })).toBe('The last workspace snapshot failed: the snapshot did not finish within 60 s')
  })
})

describe('parseSnapshotReport', () => {
  it('reads the sections the report script prints', () => {
    const stdout = [
      'cake-head: 3b5ed398bd512d7c840f29413846f8a1608c134f',
      'cake-numstat:',
      '1\t1\ta.txt',
      '1\t0\tb.txt',
      'cake-status:',
      'M\ta.txt',
      'A\tb.txt',
      'cake-large:',
      'fabrication/out.zip\t390070272',
      'cake-failure:',
      'cake-end',
    ].join('\n')

    expect(parseSnapshotReport(stdout)).toEqual({
      head: '3b5ed398bd512d7c840f29413846f8a1608c134f',
      diff: { changed: 1, added: 1, deleted: 0 },
      largeFiles: [{ path: 'fabrication/out.zip', bytes: 390070272 }],
      failure: null,
    })
  })

  it('answers an empty report for a store that does not exist yet', () => {
    expect(parseSnapshotReport('cake-report: none\n')).toEqual({
      head: null,
      diff: { changed: 0, added: 0, deleted: 0 },
      largeFiles: [],
      failure: null,
    })
  })
})

describe('parseSnapshotList', () => {
  it('reads one entry per commit, with its own counts', () => {
    const stdout = [
      'cake-commit\tb6f0\t2026-12-02T10:21:00+00:00\tturn 2 · 12 · 2026-12-02T10:21:00.000Z · answer 45',
      '',
      'M\tplacement.kicad_pcb',
      'A\tgerbers.zip',
      'cake-commit\ta1b2\t2026-12-02T10:20:00+00:00\tturn 1 · 12 · 2026-12-02T10:20:00.000Z · answer 41',
      '',
      'A\tplacement.kicad_pcb',
      'cake-list: end',
    ].join('\n')

    expect(parseSnapshotList(stdout)).toEqual([
      {
        sha: 'b6f0',
        at: '2026-12-02T10:21:00+00:00',
        turn: 2,
        answer: 45,
        diff: { changed: 1, added: 1, deleted: 0 },
      },
      {
        sha: 'a1b2',
        at: '2026-12-02T10:20:00+00:00',
        turn: 1,
        answer: 41,
        diff: { changed: 0, added: 1, deleted: 0 },
      },
    ])
  })

  it('leaves the answer out of a snapshot Cake took of its own accord', () => {
    const stdout = [
      'cake-commit\t7c7c\t2026-12-02T10:22:00+00:00\tturn 3 · 12 · 2026-12-02T10:22:00.000Z',
      '',
      'M\tplacement.kicad_pcb',
      'cake-list: end',
    ].join('\n')

    expect(parseSnapshotList(stdout)[0]?.answer).toBeNull()
  })

  it('answers nothing for a store that does not exist yet', () => {
    expect(parseSnapshotList('cake-list: none\n')).toEqual([])
  })
})

describe('snapshotLine', () => {
  it('names the turn, when it was taken, and what it changed', () => {
    expect(snapshotLine({
      sha: 'b6f0',
      at: '2026-12-02T10:21:00+00:00',
      turn: 2,
      answer: 45,
      diff: { changed: 1, added: 1, deleted: 0 },
    })).toBe('turn 2 · 2026-12-02T10:21:00+00:00 · 1 file changed, 1 added')
  })
})

describe('parseSnapshotOutcome', () => {
  it('reads a commit, an unchanged turn and a failure', () => {
    expect(parseSnapshotOutcome('cake-snapshot: committed 4 abc1234\n')).toEqual({ status: 'committed', turn: 4 })
    expect(parseSnapshotOutcome('cake-snapshot: unchanged\n')).toEqual({ status: 'unchanged' })
    expect(parseSnapshotOutcome('cake-snapshot: failed git add failed\n')).toEqual({
      status: 'failed',
      reason: 'git add failed',
    })
  })
})

describe('parseRestoreOutcome', () => {
  it('reads what a restore put back, and what it could not find', () => {
    expect(parseRestoreOutcome('cake-restore: restored 3 41104eb\n')).toEqual({
      status: 'restored',
      files: 3,
      sha: '41104eb',
    })
    expect(parseRestoreOutcome('cake-restore: missing\n')).toEqual({ status: 'missing' })
    expect(parseRestoreOutcome('cake-restore: failed those paths are not in the snapshot\n')).toEqual({
      status: 'failed',
      reason: 'those paths are not in the snapshot',
    })
  })
})
