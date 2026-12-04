import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import { AppError } from '../errors.js'

/**
 * How a project's folder comes to exist. A project is one git repository, and there are exactly three honest ways to get
 * one into the container: clone it with the owner's credential, initialise an empty one so a first push has somewhere to
 * go, or adopt a folder that is already there because the person cloned it themselves over SSH.
 */
export const PROVISION_MODES = ['clone', 'init', 'empty'] as const
export type ProvisionMode = (typeof PROVISION_MODES)[number]

/** `git clone` of a large repository is not instant; the same budget the snapshot store gives one command. */
const PROVISION_TIMEOUT_SECONDS = 300

/** What a provision plan needs: where the folder goes, and what to clone or call the first branch. */
export interface ProvisionInput {
  /** Absolute path in the container. */
  readonly folder: string
  readonly remoteUrl?: string | undefined
  readonly defaultBranch: string
}

export interface ProvisionPlan {
  /** One argv per step, run in order; a step that exits non-zero stops the rest. */
  readonly steps: readonly (readonly string[])[]
  /** The token a step needs in its environment, never in its argv: `/proc` and the transcript both outlive an argument. */
  readonly needsToken: boolean
}

const schemeOk = /^(https?|ssh):\/\//i
const scpLike = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:/
const branchOk = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/

const invalidRemote = (): AppError =>
  new AppError('the remote must be an https, ssh or git@ URL', {
    statusCode: 400,
    code: 'PROJECT_REMOTE_INVALID',
  })

/** A branch is an argv value, so it may not start with a dash: git would read it as a flag rather than a name. */
export const validateBranch = (branch: string): string => {
  if (!branchOk.test(branch)) {
    throw new AppError('the default branch must be a branch name', {
      statusCode: 400,
      code: 'PROJECT_BRANCH_INVALID',
    })
  }

  return branch
}

export const validateRemote = (remote: string): string => {
  const trimmed = remote.trim()
  if (!schemeOk.test(trimmed) && !scpLike.test(trimmed)) throw invalidRemote()

  return trimmed
}

/** Whether a remote is reachable with the owner's GitHub token; an ssh remote needs the container's keys instead. */
const tokenRemote = (remote: string): boolean => /^https?:\/\//i.test(remote)

/**
 * The commands one mode runs. `mkdir -p` first in every mode: the parent a person named may not exist yet, and a clone
 * into a missing parent fails with a message about the parent rather than about the repository.
 */
export const provisionPlan = (mode: ProvisionMode, input: ProvisionInput): ProvisionPlan => {
  const folder = input.folder
  switch (mode) {
    case 'clone': {
      if (input.remoteUrl === undefined || input.remoteUrl.trim() === '') {
        throw new AppError('cloning needs a remote URL', { statusCode: 400, code: 'PROJECT_REMOTE_REQUIRED' })
      }
      const remote = validateRemote(input.remoteUrl)

      return {
        steps: [['mkdir', '-p', folder], ['git', 'clone', remote, folder]],
        needsToken: tokenRemote(remote),
      }
    }
    case 'init': {
      const branch = validateBranch(input.defaultBranch)

      return {
        steps: [
          ['mkdir', '-p', folder],
          ['git', '-C', folder, 'init', '-b', branch],
          // A commit, so snapshots and worktree delegations have a HEAD to start from.
          ['git', '-C', folder, 'commit', '--allow-empty', '-m', 'Initial commit'],
        ],
        needsToken: false,
      }
    }
    case 'empty':
      // Adopting: the folder is created when it is missing, and whatever is already in it is left exactly as it is.
      return { steps: [['mkdir', '-p', folder]], needsToken: false }
  }
}

/** What a provisioned folder already holds, as the one fact that decides whether it is safe to write into. */
export interface FolderState {
  readonly exists: boolean
  readonly entries: readonly string[]
}

/** Only the shell is needed, so a test drives this with a fake one. */
export type ProvisionEnvironment = Pick<ExecutionEnv, 'exec'>

const fail = (step: readonly string[], output: string): AppError =>
  new AppError(`the workspace refused "${step.join(' ')}": ${output.trim() || 'no output'}`, {
    statusCode: 409,
    code: 'PROJECT_PROVISION_FAILED',
  })

/**
 * Run one plan in the workspace container. A token is passed in the environment and never in the argv; a step that fails
 * stops the rest and surfaces its own output, because "git clone failed" without git's reason is not actionable.
 */
export const runProvision = async (
  env: ProvisionEnvironment,
  plan: ProvisionPlan,
  token: string | undefined,
  context: Context,
): Promise<void> => {
  const environment = token === undefined ? {} : { GITHUB_TOKEN: token, GH_TOKEN: token }
  for (const step of plan.steps) {
    let output = ''
    const result = await env.exec(step, {
      timeout: PROVISION_TIMEOUT_SECONDS,
      ...(plan.needsToken && Object.keys(environment).length > 0 ? { env: environment } : {}),
      onOutput: (text) => {
        output += text
      },
    }, context)
    if (!result.ok) throw fail(step, result.error.message)
    if (result.value.exitCode !== 0) throw fail(step, output)
  }
}

/** What a folder holds now. An absent folder is `exists: false`, which every mode is happy to write into. */
export const folderState = async (
  env: ProvisionEnvironment,
  folder: string,
  context: Context,
): Promise<FolderState> => {
  let output = ''
  const result = await env.exec(['ls', '-A', folder], {
    timeout: 30,
    onOutput: (text) => {
      output += text
    },
  }, context)
  // `ls` on a missing directory fails; nothing else about it is interesting, so every failure reads as "not there yet".
  if (!result.ok || result.value.exitCode !== 0) return { exists: false, entries: [] }

  return { exists: true, entries: output.split('\n').map((line) => line.trim()).filter((line) => line !== '') }
}

/**
 * Refuse to write into a folder that already holds something. Only `empty` may adopt: a clone or an init over an
 * existing checkout would either fail halfway or overwrite work somebody left there.
 */
export const assertWritable = (mode: ProvisionMode, state: FolderState): void => {
  if (mode === 'empty' || !state.exists || state.entries.length === 0) return

  throw new AppError(`the folder already holds ${state.entries.slice(0, 3).join(', ')}`, {
    statusCode: 409,
    code: 'PROJECT_FOLDER_NOT_EMPTY',
  })
}
