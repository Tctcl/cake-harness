import { describe, expect, it } from 'vitest'

import { parseGitStatus } from './git-status.js'

/** Records are NUL-separated `XY <path>`, which is the only form a file name with a newline in it survives. */
const porcelain = (...records: readonly string[]): string => records.map((record) => `${record}\u0000`).join('')

describe('parseGitStatus', () => {
  it('keeps one marker per path, from the work tree side of the code', () => {
    expect(parseGitStatus(porcelain(' M src/app.ts', 'A  src/new.ts', ' D src/old.ts'))).toEqual({
      'src/app.ts': 'M',
      'src/new.ts': 'A',
      'src/old.ts': 'D',
    })
  })

  it('marks an untracked path, a conflict, and ignores what a tree cannot draw', () => {
    expect(parseGitStatus(porcelain('?? notes.md', 'UU src/both.ts', '!! node_modules/', 'R  old.ts'))).toEqual({
      'notes.md': '?',
      'src/both.ts': 'U',
      'old.ts': 'M',
    })
  })

  it('answers an empty set for empty output', () => {
    expect(parseGitStatus('')).toEqual({})
  })
})
