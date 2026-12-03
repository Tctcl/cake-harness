import { spawnSync } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * The image's global `prepare-commit-msg` hook, exercised by the git that will run it: a real repository, a real config
 * pointing `core.hooksPath` at the hook, and a real commit. Nothing here mocks git, because the behaviour under test is
 * git's — whether `interpret-trailers` adds the line twice, and whether the repository's own hook still runs.
 *
 * `core.hooksPath` lives in the *global* config file here, as it lives in `/etc/gitconfig` in the image: set locally it
 * would be the repository's own hook directory, which is the case this hook distinguishes itself from.
 */
const HOOK = fileURLToPath(new URL('../docker/git-hooks/prepare-commit-msg', import.meta.url))
const TRAILER = 'Co-Authored-By: Cake <364573380+Cake-harness@users.noreply.github.com>'

const works = (command: string, args: readonly string[]): boolean => spawnSync(command, args, { stdio: 'ignore' }).status === 0

const missing = !works('git', ['--version']) ? 'git is not available' : !works('sh', ['-c', 'exit 0']) ? 'sh is not available' : null

/** A path git can read from a config file: forward slashes, so a Windows path is not read as escapes. */
const configPath = (path: string): string => resolve(path).replaceAll('\\', '/')

let root = ''
let repository = ''

/** Runs git in the repository with the hook's config, and nothing of the developer's own. */
const git = (args: readonly string[], env: Record<string, string> = {}): string =>
  spawnSync('git', ['-C', repository, '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Me',
      GIT_AUTHOR_EMAIL: 'me@example.dev',
      GIT_COMMITTER_NAME: 'Me',
      GIT_COMMITTER_EMAIL: 'me@example.dev',
      ...env,
    },
  }).stdout

const commit = (message: string, env: Record<string, string> = {}): void => {
  git(['commit', '-q', '--allow-empty', '-m', message], env)
}

const lastMessage = (): string => git(['log', '-1', '--format=%B'])

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cake-git-hook-'))
  const hooks = join(root, 'hooks')
  await mkdir(hooks, { recursive: true })
  await cp(HOOK, join(hooks, 'prepare-commit-msg'))
  // The image sets the mode while building; a checkout on Windows cannot carry it.
  await chmod(join(hooks, 'prepare-commit-msg'), 0o755)
  await writeFile(join(root, 'gitconfig'), `[core]\n\thooksPath = ${configPath(hooks)}\n`)

  repository = join(root, 'repository')
  await mkdir(repository, { recursive: true })
  git(['init', '-q', '.'])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(missing !== null)(missing ?? 'the global prepare-commit-msg hook', () => {
  it('adds the trailer to a commit a Cake run makes, once', () => {
    commit('feat: a change', { CAKE_CO_AUTHOR: 'Cake <364573380+Cake-harness@users.noreply.github.com>' })

    const message = lastMessage()
    expect(message).toContain('feat: a change')
    expect(occurrences(message, TRAILER)).toBe(1)
  })

  it('adds the address a run hands it, which is what a custom co-author replaces', () => {
    commit('fix: a change', { CAKE_CO_AUTHOR: 'Acme Bot <bot@acme.dev>' })

    expect(lastMessage()).toContain('Co-Authored-By: Acme Bot <bot@acme.dev>')
  })

  it('leaves a person’s own commit alone, because nothing sets the variable outside a run', () => {
    commit('docs: my own change')

    expect(lastMessage()).not.toContain('Co-Authored-By')
  })

  it('does not add a second copy when the commit is amended', () => {
    const env = { CAKE_CO_AUTHOR: 'Cake <364573380+Cake-harness@users.noreply.github.com>' }
    commit('feat: a change', env)
    git(['commit', '-q', '--amend', '--allow-empty', '--no-edit'], env)

    expect(occurrences(lastMessage(), TRAILER)).toBe(1)
  })

  it('keeps a co-author the message already names and adds its own beside it', () => {
    const message = 'feat: a change\n\nCo-Authored-By: Someone <someone@example.dev>\n'
    commit(message, { CAKE_CO_AUTHOR: 'Cake <364573380+Cake-harness@users.noreply.github.com>' })

    const committed = lastMessage()
    expect(committed).toContain('Co-Authored-By: Someone <someone@example.dev>')
    expect(occurrences(committed, TRAILER)).toBe(1)
  })

  it('runs the repository’s own hook as well, so a project keeps its checks', async () => {
    const projectHook = join(repository, '.git', 'hooks', 'prepare-commit-msg')
    await writeFile(projectHook, '#!/bin/sh\nprintf "\\nproject-hook-ran\\n" >> "$1"\n')
    await chmod(projectHook, 0o755)

    commit('feat: a change', { CAKE_CO_AUTHOR: 'Cake <364573380+Cake-harness@users.noreply.github.com>' })

    const message = lastMessage()
    expect(message).toContain('project-hook-ran')
    expect(occurrences(message, TRAILER)).toBe(1)
  })
})
