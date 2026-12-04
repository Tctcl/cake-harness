import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { describe, expect, it, vi } from 'vitest'

import {
  assertWritable,
  folderState,
  provisionPlan,
  runProvision,
  validateBranch,
  validateRemote,
} from './provision.js'

const FOLDER = '/home/dev/workspace/chord-postgres'

describe('provisionPlan', () => {
  it('clones into the folder, with the token in the environment and never in the argv', async () => {
    const plan = provisionPlan('clone', {
      folder: FOLDER,
      remoteUrl: 'https://github.com/Tctcl/chord-postgres.git',
      defaultBranch: 'main',
    })

    expect(plan.steps).toEqual([
      ['mkdir', '-p', FOLDER],
      ['git', 'clone', 'https://github.com/Tctcl/chord-postgres.git', FOLDER],
    ])
    expect(plan.needsToken).toBe(true)

    const exec = vi.fn().mockResolvedValue({ ok: true, value: { exitCode: 0 } })
    await runProvision({ exec } as never, plan, 'ghp_secret', BACKGROUND_CONTEXT)

    expect(exec).toHaveBeenCalledTimes(2)
    const options = exec.mock.calls[0]?.[1] as { env?: Record<string, string> } | undefined
    expect(options?.env).toEqual({ GITHUB_TOKEN: 'ghp_secret', GH_TOKEN: 'ghp_secret' })
    // Not one command line carries the secret.
    expect(exec.mock.calls.flatMap((call) => call[0] as string[]).join(' ')).not.toContain('ghp_secret')
  })

  it('initialises an empty repository with a first commit, so a worktree has a HEAD', () => {
    const plan = provisionPlan('init', { folder: FOLDER, defaultBranch: 'trunk' })

    expect(plan.steps).toEqual([
      ['mkdir', '-p', FOLDER],
      ['git', '-C', FOLDER, 'init', '-b', 'trunk'],
      ['git', '-C', FOLDER, 'commit', '--allow-empty', '-m', 'Initial commit'],
    ])
    expect(plan.needsToken).toBe(false)
  })

  it('adopts an existing folder without touching it', () => {
    expect(provisionPlan('empty', { folder: FOLDER, defaultBranch: 'main' }).steps).toEqual([['mkdir', '-p', FOLDER]])
  })

  it('refuses a clone without a remote, and a remote or a branch that is not one', () => {
    expect(() => provisionPlan('clone', { folder: FOLDER, defaultBranch: 'main' })).toThrow(/needs a remote/)
    expect(() => validateRemote('ftp://example.com/x')).toThrow(/https, ssh or git@/)
    // A branch is an argv word, so a leading dash would be read as a flag by git.
    expect(() => validateBranch('--upload-pack=evil')).toThrow(/branch name/)
    expect(validateRemote('git@github.com:Tctcl/chord-postgres.git')).toBe('git@github.com:Tctcl/chord-postgres.git')
  })

  it('does not hand a token to an ssh remote, which needs keys instead', () => {
    expect(provisionPlan('clone', {
      folder: FOLDER,
      remoteUrl: 'git@github.com:Tctcl/chord-postgres.git',
      defaultBranch: 'main',
    }).needsToken).toBe(false)
  })

  it('stops at the first failing step and reports its output', async () => {
    const exec = vi.fn()
      .mockImplementationOnce(async (_argv: readonly string[], options: { onOutput: (text: string) => void }) => {
        options.onOutput('')

        return { ok: true, value: { exitCode: 0 } }
      })
      .mockImplementationOnce(async (_argv: readonly string[], options: { onOutput: (text: string) => void }) => {
        options.onOutput('fatal: repository not found')

        return { ok: true, value: { exitCode: 128 } }
      })
    const plan = provisionPlan('clone', {
      folder: FOLDER,
      remoteUrl: 'https://github.com/Tctcl/missing.git',
      defaultBranch: 'main',
    })

    await expect(runProvision({ exec } as never, plan, undefined, BACKGROUND_CONTEXT))
      .rejects.toThrow(/repository not found/)
    expect(exec).toHaveBeenCalledTimes(2)
  })
})

describe('folderState', () => {
  it('reads what a folder holds, and treats a missing folder as empty', async () => {
    const filled = vi.fn().mockImplementation(async (_argv, options: { onOutput: (text: string) => void }) => {
      options.onOutput('.git\nsrc\n')

      return { ok: true, value: { exitCode: 0 } }
    })
    await expect(folderState({ exec: filled } as never, FOLDER, BACKGROUND_CONTEXT)).resolves.toEqual({
      exists: true,
      entries: ['.git', 'src'],
    })

    const missing = vi.fn().mockResolvedValue({ ok: true, value: { exitCode: 2 } })
    await expect(folderState({ exec: missing } as never, FOLDER, BACKGROUND_CONTEXT)).resolves.toEqual({
      exists: false,
      entries: [],
    })
  })
})

describe('assertWritable', () => {
  it('refuses to clone or initialise over a folder that already holds something', () => {
    const occupied = { exists: true, entries: ['src', 'package.json'] }

    expect(() => assertWritable('clone', occupied)).toThrow(/already holds/)
    expect(() => assertWritable('init', occupied)).toThrow(/already holds/)
    // Adopting is the mode whose whole point is a folder that is already there.
    expect(() => assertWritable('empty', occupied)).not.toThrow()
    expect(() => assertWritable('clone', { exists: false, entries: [] })).not.toThrow()
  })
})
