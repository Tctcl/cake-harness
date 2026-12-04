import type { Context } from '@earendil-works/chord/context'
import { describe, expect, it } from 'vitest'

import type { RepoCheckEnvironment } from './repo-checks.js'
import {
  parseRepoChecks,
  readRepoChecks,
  repoChecksLine,
  REMINDER_REPO_CHECK_LIMIT,
  repoChecksPath,
  REPO_CHECKS_FILE_LIMIT,
} from './repo-checks.js'

/** Reading a file needs nothing from the context; a stub stands in for the real one. */
const CONTEXT = undefined as unknown as Context

type ReadOutcome =
  | { readonly text: string }
  | { readonly error: { readonly code: string; readonly message: string } }

/** The environment as one read of the file sees it: the answer, and the path that was asked for. */
const environment = (outcome: ReadOutcome, paths: string[] = []): RepoCheckEnvironment => ({
  cwd: '/home/dev/workspace',
  async readTextFile(path: string) {
    paths.push(path)

    return 'text' in outcome
      ? { ok: true, value: outcome.text }
      : { ok: false, error: { code: outcome.error.code, message: outcome.error.message } }
  },
}) as unknown as RepoCheckEnvironment

const file = (checks: unknown): string => JSON.stringify({ checks })

describe('parseRepoChecks', () => {
  it('reads a declared check with the defaults a file may leave out', () => {
    const repo = parseRepoChecks(file({
      typecheck: { command: 'pnpm typecheck', expect: { kind: 'exit', code: 0 }, timeoutSeconds: 300 },
      lint: { command: 'pnpm lint', expect: { kind: 'contains', text: '0 warnings' } },
      drc: { command: 'kicad-cli pcb drc', expect: { kind: 'regex', pattern: '0 violations' } },
    }))

    expect(repo).toEqual({
      kind: 'declared',
      checks: [
        // Byte order, so the reminder and a failure message list the same file the same way.
        {
          kind: 'command',
          name: 'drc',
          command: 'kicad-cli pcb drc',
          expect: { kind: 'regex', pattern: '0 violations', flags: '' },
          timeoutSeconds: 60,
        },
        {
          kind: 'command',
          name: 'lint',
          command: 'pnpm lint',
          expect: { kind: 'contains', text: '0 warnings' },
          timeoutSeconds: 60,
        },
        {
          kind: 'command',
          name: 'typecheck',
          command: 'pnpm typecheck',
          expect: { kind: 'exit', code: 0 },
          timeoutSeconds: 300,
        },
      ],
    })
  })

  it('accepts an empty list, which declares nothing', () => {
    expect(parseRepoChecks(file({}))).toEqual({ kind: 'declared', checks: [] })
  })

  it('says a file is not JSON instead of throwing at a turn boundary', () => {
    const repo = parseRepoChecks('{"checks": {')

    expect(repo.kind).toBe('invalid')
    expect(repo.kind === 'invalid' ? repo.problem : '').toContain('not JSON')
  })

  it('names the field a hand-written file got wrong, rather than ignoring it', () => {
    const typo = parseRepoChecks(file({ typecheck: { command: 'pnpm typecheck', expect: { kind: 'exit', code: 0 }, timeoutSecond: 300 } }))
    const shape = parseRepoChecks(JSON.stringify({ check: {} }))
    const expectation = parseRepoChecks(file({ typecheck: { command: 'pnpm typecheck', expect: { kind: 'passes' } } }))

    // A silently dropped timeout is a check that times out at 60s and looks like a flaky build.
    expect(typo).toEqual({ kind: 'invalid', problem: expect.stringContaining('timeoutSecond') })
    expect(shape.kind).toBe('invalid')
    expect(expectation.kind).toBe('invalid')
  })

  it('refuses a name that is not an identifier, because it is what an item references', () => {
    const repo = parseRepoChecks(file({ 'run the tests': { command: 'pnpm test', expect: { kind: 'exit', code: 0 } } }))

    expect(repo.kind).toBe('invalid')
    expect(repo.kind === 'invalid' ? repo.problem : '').toContain('checks.run the tests')
  })

  it('refuses a file that is a script rather than a list of commands', () => {
    const huge = file({ typecheck: { command: 'x'.repeat(REPO_CHECKS_FILE_LIMIT), expect: { kind: 'exit', code: 0 } } })

    expect(parseRepoChecks(huge)).toEqual({
      kind: 'invalid',
      problem: `it is larger than ${String(REPO_CHECKS_FILE_LIMIT / 1024)} KB`,
    })
  })
})

describe('readRepoChecks', () => {
  it('reads the file from the root of the work tree', async () => {
    const paths: string[] = []
    const repo = await readRepoChecks(
      environment({ text: file({ typecheck: { command: 'pnpm typecheck', expect: { kind: 'exit', code: 0 } } }) }, paths),
      CONTEXT,
    )

    expect(paths).toEqual(['/home/dev/workspace/.cake/checks.json'])
    expect(repo.kind).toBe('declared')
    expect(repoChecksPath('/home/dev/workspace')).toBe('/home/dev/workspace/.cake/checks.json')
  })

  it('treats a file that is not there as a repository that declares nothing', async () => {
    const repo = await readRepoChecks(
      environment({ error: { code: 'not_found', message: 'no such file' } }),
      CONTEXT,
    )

    expect(repo).toEqual({ kind: 'absent' })
  })

  it('says why a file it could not read cannot be used', async () => {
    const repo = await readRepoChecks(
      environment({ error: { code: 'permission_denied', message: 'EACCES' } }),
      CONTEXT,
    )

    expect(repo).toEqual({ kind: 'invalid', problem: 'Cake could not read it (EACCES)' })
  })
})

describe('repoChecksLine', () => {
  const repo = parseRepoChecks(file({
    typecheck: { command: 'pnpm typecheck', expect: { kind: 'exit', code: 0 } },
    lint: { command: 'pnpm lint', expect: { kind: 'exit', code: 0 } },
  }))

  it('lists the names an item may reference, and how', () => {
    const line = repoChecksLine(repo)

    expect(line).toContain('Repo checks (.cake/checks.json): lint, typecheck')
    expect(line).toContain('{"use": "typecheck"}')
  })

  it('says nothing when the repository declares nothing', () => {
    expect(repoChecksLine({ kind: 'absent' })).toBeUndefined()
    expect(repoChecksLine({ kind: 'declared', checks: [] })).toBeUndefined()
  })

  it('says a file cannot be used, so the model does not reference names that will fail', () => {
    expect(repoChecksLine({ kind: 'invalid', problem: 'it is not JSON' }))
      .toBe('Repo checks: .cake/checks.json cannot be used — it is not JSON.')
  })

  it('stops listing after a dozen names', () => {
    const many = parseRepoChecks(file(Object.fromEntries(
      Array.from({ length: REMINDER_REPO_CHECK_LIMIT + 3 }, (_, index) => [
        `check${String(index)}`,
        { command: 'pnpm test', expect: { kind: 'exit', code: 0 } },
      ]),
    )))
    const line = repoChecksLine(many) ?? ''

    expect(line).toContain('check0, check1')
    expect(line).toContain('and 3 more')
  })
})
