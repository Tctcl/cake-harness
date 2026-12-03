import { posix } from 'node:path'

import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

export const WORKSPACE_ROOT = '/home/dev/workspace'

/**
 * Where a project's worktrees live: the `.cake` beside its folder, so two projects of one workspace never share a
 * worktree directory and the repository itself stays clean — a worktree inside it would show up in every `git status`.
 * The workspace root is its own case: its `.cake` already sits inside the workspace, and moving it up a level would put
 * the worktrees outside it, where the file tools cannot reach.
 */
const worktreeBase = (repo: string): string =>
  repo === WORKSPACE_ROOT
    ? posix.join(WORKSPACE_ROOT, '.cake', 'worktrees')
    : posix.join(posix.dirname(repo), '.cake', 'worktrees')

export interface WorktreePlan {
  readonly repoPath: string
  readonly path: string
  readonly branch: string
  readonly check: readonly string[]
  readonly add: readonly string[]
}

/** All paths are container paths; argv is never shell-interpolated. */
export const worktreePlan = (
  delegationId: string,
  parentCwd: string | undefined,
  repoPath: string | undefined,
): WorktreePlan => {
  const repo = repoPath === undefined
    ? posix.resolve(WORKSPACE_ROOT, parentCwd ?? WORKSPACE_ROOT)
    : posix.resolve(WORKSPACE_ROOT, repoPath)
  if (repoPath !== undefined && (posix.isAbsolute(repoPath) || repo !== WORKSPACE_ROOT && !repo.startsWith(`${WORKSPACE_ROOT}/`))) {
    throw new Error('repoPath must stay relative to /home/dev/workspace')
  }
  const path = `${worktreeBase(repo)}/${delegationId}`
  const branch = `cake/${delegationId}`

  return {
    repoPath: repo,
    path,
    branch,
    check: ['git', '-C', repo, 'rev-parse', '--show-toplevel'],
    add: ['git', '-C', repo, 'worktree', 'add', '-b', branch, path],
  }
}

const run = async (
  env: Pick<ExecutionEnv, 'exec'>,
  argv: readonly string[],
  context: Context,
): Promise<{ readonly exitCode: number; readonly output: string }> => {
  let output = ''
  const result = await env.exec(argv, {
    // Seconds: `env.exec` multiplies the timeout by 1000 before arming it.
    timeout: 60,
    onOutput: (text) => {
      output += text
    },
  }, context)
  if (!result.ok) throw new Error(result.error.message)

  return { exitCode: result.value.exitCode, output }
}

/** A completed retry recognizes its existing worktree; no cleanup is ever attempted. */
export const createWorktree = async (
  env: Pick<ExecutionEnv, 'exec'>,
  plan: WorktreePlan,
  context: Context,
): Promise<void> => {
  const existing = await run(env, ['git', '-C', plan.path, 'rev-parse', '--show-toplevel'], context)
  if (existing.exitCode === 0) return

  const repository = await run(env, plan.check, context)
  if (repository.exitCode !== 0) {
    throw new Error(`${plan.repoPath} is not a git repository: ${repository.output.trim() || 'git rev-parse failed'}`)
  }

  const added = await run(env, plan.add, context)
  if (added.exitCode !== 0) {
    throw new Error(`could not create worktree ${plan.path}: ${added.output.trim() || `git exited ${added.exitCode}`}`)
  }
}
