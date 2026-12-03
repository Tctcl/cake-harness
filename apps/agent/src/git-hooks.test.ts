import { spawnSync } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * The image's hook shims, exercised by the git that will run them: real repositories, the environment the backend really
 * sets, and real commits. Nothing here mocks git, because the behaviours under test are git's — whether the environment's
 * config outranks a repository's own `core.hooksPath`, whether `interpret-trailers` adds the line twice, and whether a
 * repository's hooks still run and still decide the outcome.
 *
 * A person's commits are the other half: they run with `CAKE_CO_AUTHOR` and the `GIT_CONFIG_*` pairs absent, which is
 * what the image no longer does for them from `/etc/gitconfig`.
 */
const SHIM = fileURLToPath(new URL('../docker/git-hooks/cake-hook', import.meta.url))
const DOCKERFILE = fileURLToPath(new URL('../Dockerfile', import.meta.url))
const TRAILER = 'Co-Authored-By: Cake <364573380+Cake-harness@users.noreply.github.com>'
const CAKE = 'Cake <364573380+Cake-harness@users.noreply.github.com>'

/** The client-side hook names of git 2.39 (`git help hooks`), each of which the image installs a shim for. */
const HOOK_NAMES = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'post-rewrite',
  'pre-auto-gc',
  'reference-transaction',
  'push-to-checkout',
  'sendemail-validate',
  'post-index-change',
  'fsmonitor-watchman',
] as const

const works = (command: string, args: readonly string[]): boolean => spawnSync(command, args, { stdio: 'ignore' }).status === 0

const missing = !works('git', ['--version']) ? 'git is not available' : !works('sh', ['-c', 'exit 0']) ? 'sh is not available' : null

/** A path git reads as itself on every platform: forward slashes, so a Windows backslash is not read as an escape. */
const gitPath = (path: string): string => resolve(path).replaceAll('\\', '/')

let root = ''
let repository = ''
let shims = ''

interface Run {
  /** `null` when the process did not run to completion, which no test here expects. */
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/** Runs git in the repository with the hook's environment, and nothing of the developer's own. */
const git = (args: readonly string[], env: Record<string, string> = {}): Run =>
  spawnSync('git', ['-C', repository, '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      // The developer's own global config is not this test's business, and a `core.hooksPath` in it would be.
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_COUNT: undefined,
      GIT_CONFIG_KEY_0: undefined,
      GIT_CONFIG_VALUE_0: undefined,
      CAKE_CO_AUTHOR: undefined,
      GIT_AUTHOR_NAME: 'Me',
      GIT_AUTHOR_EMAIL: 'me@example.dev',
      GIT_COMMITTER_NAME: 'Me',
      GIT_COMMITTER_EMAIL: 'me@example.dev',
      ...env,
    },
  })

/** The environment the backend hands an agent's shell call: the trailer, and the config pair that reaches the shims. */
const runEnv = (trailer = CAKE, hooksPath = shims): Record<string, string> => ({
  CAKE_CO_AUTHOR: trailer,
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: gitPath(hooksPath),
})

const commit = (message: string, env: Record<string, string> = {}): Run =>
  git(['commit', '-q', '--allow-empty', '-m', message], env)

const lastMessage = (): string => git(['log', '-1', '--format=%B']).stdout

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1

/** Writes a hook into a directory of the repository's own, and makes it executable the way a checkout would. */
const writeHook = async (directory: string, name: string, body: string): Promise<void> => {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, name), body)
  await chmod(join(directory, name), 0o755)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cake-git-hook-'))

  // The image installs one shim per name, all of them the same script; `$0`'s basename is the hook being run.
  shims = join(root, 'git-hooks')
  await mkdir(shims, { recursive: true })
  for (const name of HOOK_NAMES) {
    await cp(SHIM, join(shims, name))
    await chmod(join(shims, name), 0o755)
  }

  await writeFile(join(root, 'gitconfig'), '')
  repository = join(root, 'repository')
  await mkdir(repository, { recursive: true })
  git(['init', '-q', '.'])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

// A commit runs a shim for every client-side hook name git fires, and each shim shells out to git twice to find the
// repository's own directory: a dozen processes per commit, which is milliseconds on the image and seconds on a Windows
// checkout. The default five seconds is not enough there.
describe.skipIf(missing !== null)(missing ?? 'the commit hook shims', { timeout: 30_000 }, () => {
  it('adds the trailer to a commit a Cake run makes, once', () => {
    commit('feat: a change', runEnv())

    const message = lastMessage()
    expect(message).toContain('feat: a change')
    expect(occurrences(message, TRAILER)).toBe(1)
  })

  it('adds the address a run hands it, which is what a custom co-author replaces', () => {
    commit('fix: a change', runEnv('Acme Bot <bot@acme.dev>'))

    expect(lastMessage()).toContain('Co-Authored-By: Acme Bot <bot@acme.dev>')
  })

  it('installs one shim for every client-side hook name, so pointing git here hides no hook', async () => {
    const dockerfile = await readFile(DOCKERFILE, 'utf8')

    for (const name of HOOK_NAMES) expect(dockerfile).toContain(name)
  })

  it('reaches the shims through the environment, which the repository’s own config never sees', () => {
    const env = runEnv()

    // Environment config outranks the repository's, so the commit goes through the shims…
    expect(git(['rev-parse', '--git-path', 'hooks'], env).stdout.trim()).toBe(gitPath(shims))
    // …while the repository's own config is untouched, which is why the shim asks for `--local` to find its hooks.
    expect(git(['config', '--local', '--get', 'core.hooksPath'], env).stdout.trim()).toBe('')
    expect(git(['config', '--get', 'core.hooksPath'], env).stdout.trim()).toBe(gitPath(shims))
  })

  it('runs a plain repository’s own prepare-commit-msg as well, so a project keeps its checks', async () => {
    await writeHook(join(repository, '.git', 'hooks'), 'prepare-commit-msg', '#!/bin/sh\nprintf "\\nproject-hook-ran\\n" >> "$1"\n')

    commit('feat: a change', runEnv())

    const message = lastMessage()
    expect(message).toContain('project-hook-ran')
    expect(occurrences(message, TRAILER)).toBe(1)
  })

  it('runs a husky-style repository’s hooks from its own hooksPath, both of them, and adds the trailer there too', async () => {
    const husky = join(repository, '.husky', '_')
    await git(['config', '--local', 'core.hooksPath', '.husky/_'])
    await writeHook(husky, 'prepare-commit-msg', '#!/bin/sh\nprintf "\\nhusky-prepare-ran\\n" >> "$1"\n')
    await writeHook(husky, 'pre-commit', '#!/bin/sh\nprintf "ran\\n" >> pre-commit-ran\n')

    commit('feat: a change', runEnv())

    const message = lastMessage()
    expect(message).toContain('husky-prepare-ran')
    expect(occurrences(message, TRAILER)).toBe(1)
    expect(await readFile(join(repository, 'pre-commit-ran'), 'utf8')).toBe('ran\n')
  })

  it('passes a hook’s stdin through as well, for the hooks that read it', async () => {
    await writeHook(join(repository, '.git', 'hooks'), 'reference-transaction', '#!/bin/sh\ncat > reference-transaction-stdin\n')

    commit('feat: a change', runEnv())

    // `reference-transaction` is called on every ref update, with the lines it is called about on stdin.
    expect(await readFile(join(repository, 'reference-transaction-stdin'), 'utf8')).toMatch(/[0-9a-f]{40}/)
  })

  it('lets a repository’s own pre-commit fail the commit, as it would without Cake in the way', async () => {
    await writeHook(join(repository, '.git', 'hooks'), 'pre-commit', '#!/bin/sh\nprintf "not today\\n" >&2\nexit 3\n')

    const result = commit('feat: a change', runEnv())

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('not today')
    expect(git(['rev-parse', '--verify', 'HEAD']).status).not.toBe(0)
  })

  it('leaves a person’s own commit alone, because nothing sets the environment outside a run', async () => {
    await writeHook(join(repository, '.git', 'hooks'), 'prepare-commit-msg', '#!/bin/sh\nprintf "\\nmy-own-hook\\n" >> "$1"\n')

    commit('docs: my own change')

    // Git never looks in the shim directory without the environment: the hooks directory is the repository's own.
    expect(git(['rev-parse', '--git-path', 'hooks']).stdout.trim()).toBe('.git/hooks')
    expect(git(['config', '--get', 'core.hooksPath']).stdout.trim()).toBe('')

    const message = lastMessage()
    expect(message).not.toContain('Co-Authored-By')
    // Their own hook still ran, untouched, which is the whole point of leaving `/etc/gitconfig` out of it.
    expect(message).toContain('my-own-hook')
  })

  it('does not add a second copy when the commit is amended', () => {
    const env = runEnv()
    commit('feat: a change', env)
    git(['commit', '-q', '--amend', '--allow-empty', '--no-edit'], env)

    expect(occurrences(lastMessage(), TRAILER)).toBe(1)
  })

  it('keeps a co-author the message already names and adds its own beside it', () => {
    commit('feat: a change\n\nCo-Authored-By: Someone <someone@example.dev>\n', runEnv())

    const committed = lastMessage()
    expect(committed).toContain('Co-Authored-By: Someone <someone@example.dev>')
    expect(occurrences(committed, TRAILER)).toBe(1)
  })
})
