import { Buffer } from 'node:buffer'

import type { Context } from '@earendil-works/chord/context'

import { buildGitArgv } from '../capabilities/workspace-work.js'
import type { FileEnvironment } from './browse.js'
import { resolveFile } from './browse.js'

/** One marker per changed path, which is all a tree needs: the colour of the row, not a diff. */
export type GitMarker = 'M' | 'A' | 'D' | 'U' | '?'

export type GitStatus = Readonly<Record<string, GitMarker>>

const STATUS_TIMEOUT_SECONDS = 10
/** A working tree with more changed paths than this is not something a panel can help with, and not worth the memory. */
const STATUS_LIMIT_BYTES = 1024 * 1024

/**
 * `--porcelain=v1 -z` is the one machine-readable form: a fixed two-column code, NUL instead of newline so a file name
 * with anything in it survives, and `--no-renames` so a rename is a delete plus an add rather than a two-path record.
 */
const STATUS_ARGS = ['--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'] as const

/** Both columns carry a meaning: the index side first, then the work tree side. The work tree's answer is the visible one. */
const markerOf = (code: string): GitMarker | undefined => {
  if (code.includes('?')) return '?'
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'U'
  if (code.includes('D')) return 'D'
  if (code.includes('A')) return 'A'
  if (code.includes('M') || code.includes('R') || code.includes('C')) return 'M'

  return undefined
}

/**
 * The porcelain text as markers per path. Exported because it is the whole interesting part and needs no container:
 * `XY <path>` per NUL-separated record, where `XY` is two status characters and one space.
 */
export const parseGitStatus = (porcelain: string): GitStatus => {
  const statuses: Record<string, GitMarker> = {}

  for (const record of porcelain.split('\u0000')) {
    if (record.length < 4) continue
    const code = record.slice(0, 2)
    const path = record.slice(3)
    const marker = markerOf(code)
    // Ignored paths (`!!`) and anything git cannot describe are simply not marked.
    if (marker === undefined || path === '') continue
    // The tree only shows the workspace root, so a nested worktree's own root marker is noise.
    statuses[path] = marker
  }

  return statuses
}

/**
 * Markers for the whole workspace. A workspace that is not a git repository is not a failure: the tree has no markers
 * to draw, which is exactly what an empty answer says.
 */
export const gitStatusOf = async (env: FileEnvironment, context: Context): Promise<GitStatus> => {
  const { root } = await resolveFile(env, '.', context)
  let text = ''
  let bytes = 0

  const result = await env.exec(
    buildGitArgv({ subcommand: 'status', args: [...STATUS_ARGS] }),
    {
      cwd: root,
      timeout: STATUS_TIMEOUT_SECONDS,
      // The same environment the git tool runs with: no prompts, no pager, no optional locks on a read.
      env: {
        GIT_PAGER: 'cat',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_NO_LAZY_FETCH: '1',
      },
      onOutput(chunk) {
        const available = STATUS_LIMIT_BYTES - bytes
        if (available <= 0) return
        const accepted = chunk.slice(0, available)
        text += accepted
        bytes += Buffer.byteLength(accepted)
      },
    },
    context,
  )

  if (!result.ok) return {}

  return parseGitStatus(text)
}
