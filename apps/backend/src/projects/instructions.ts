import { Buffer } from 'node:buffer'
import { posix } from 'node:path'

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

/**
 * The repository's own instructions, read from the project the conversation works in.
 *
 * A repository usually states how to work in it: `AGENTS.md` for the agents that read it, `CLAUDE.md` for the one that
 * predates it, and `.cake/instructions.md` for what only Cake needs. The agent should not have to be told to look,
 * because a rule it may be asked to read is a rule it will skip under pressure — so every turn reads them, and the
 * reminder's stable half carries them from there (see `turn-reminder.ts`).
 *
 * Two names mean the same thing, so the second is a fallback and not a merge: `CLAUDE.md` is read only when the
 * directory has no `AGENTS.md`, which keeps a repository that carries both from paying for the same rules twice.
 */

/** The names that mean "this is how to work here", in the order that decides which one is read. */
export const INSTRUCTION_NAMES = ['AGENTS.md', 'CLAUDE.md'] as const

/** Cake's own file, always read, in the directory it sits in. */
export const CAKE_INSTRUCTION_PATH = '.cake/instructions.md'

/** The most one file may contribute: an instruction file longer than this is a document, not a rule set. */
export const INSTRUCTION_FILE_LIMIT_BYTES = 32 * 1024

/** The most the whole set may contribute, so a root and an area file together cannot crowd out the conversation. */
export const INSTRUCTION_TOTAL_LIMIT_BYTES = 32 * 1024

/** One file that was read, and whether a cap cut it. */
export interface InstructionFile {
  /** The absolute path in the container, so the notice names something a person can open. */
  readonly path: string
  readonly text: string
  readonly truncated: boolean
}

/** What the reminder carries: the files in reading order, and the section built from them. */
export interface RepositoryInstructions {
  readonly files: readonly InstructionFile[]
  /** The reminder section, or `undefined` when there was nothing to read. */
  readonly section: string | undefined
  /** Whether any file was cut at a cap, so the section says so and the agent knows to read the rest. */
  readonly truncated: boolean
}

/** Only what reading a file needs from the environment, so the caps and the order are testable without a container. */
export type InstructionEnvironment = Pick<ExecutionEnv, 'fileInfo' | 'openBinaryReader'>

/** A file's text, or `undefined` when it is not there or is not a regular file. */
const readCapped = async (
  env: InstructionEnvironment,
  path: string,
  limit: number,
  context: Context,
): Promise<{ readonly text: string; readonly truncated: boolean } | undefined> => {
  const info = await env.fileInfo(path, context)
  if (!info.ok || info.value.kind !== 'file') return undefined

  const opened = await env.openBinaryReader(path, undefined, context)
  if (!opened.ok) return undefined
  const reader = opened.value
  try {
    // One byte past the budget is enough to know the file was cut: the note is what matters, not how much was dropped.
    const bytes = await reader.read(0, limit + 1, context)
    if (!bytes.ok) return undefined
    const truncated = info.value.size > limit
    // Cut the bytes, not the decoded text, so a limit that lands mid-character drops the character instead of leaving
    // half of one. `TextDecoder` already replaces an incomplete tail rather than throwing.
    const slice = truncated ? bytes.value.subarray(0, limit) : bytes.value

    return { text: new TextDecoder().decode(slice), truncated }
  } finally {
    await reader.close(context).catch(() => undefined)
  }
}

/** Whether a path is there at all; the fallback pair is decided by existence before anything is read. */
const exists = async (env: InstructionEnvironment, path: string, context: Context): Promise<boolean> => {
  const info = await env.fileInfo(path, context)

  return info.ok && info.value.kind === 'file'
}

/** The relative paths one directory contributes, in reading order, with the fallback pair already collapsed. */
const pathsIn = async (
  env: InstructionEnvironment,
  directory: string,
  context: Context,
): Promise<readonly string[]> => {
  const present: string[] = []
  for (const name of INSTRUCTION_NAMES) {
    if (await exists(env, posix.join(directory, name), context)) {
      present.push(name)
      break
    }
  }
  if (await exists(env, posix.join(directory, CAKE_INSTRUCTION_PATH), context)) {
    present.push(CAKE_INSTRUCTION_PATH)
  }

  return present
}

/**
 * The instructions that apply to a directory and, when a conversation names an area, to the path inside it — root first,
 * the nearer file after it, because the nearer file narrows the general rule. A file is cut at the per-file cap, then at
 * whatever the total budget has left, and nothing is read once the budget is gone.
 */
export const readInstructions = async (
  env: InstructionEnvironment,
  directories: readonly string[],
  context: Context = BACKGROUND_CONTEXT,
): Promise<RepositoryInstructions> => {
  const files: InstructionFile[] = []
  let remaining = INSTRUCTION_TOTAL_LIMIT_BYTES

  for (const directory of directories) {
    if (remaining <= 0) break
    for (const relative of await pathsIn(env, directory, context)) {
      if (remaining <= 0) break
      const path = posix.join(directory, relative)
      const read = await readCapped(env, path, Math.min(INSTRUCTION_FILE_LIMIT_BYTES, remaining), context)
      if (read === undefined) continue
      files.push({ path, ...read })
      remaining -= Buffer.byteLength(read.text)
    }
  }

  const truncated = files.some((file) => file.truncated)

  return { files, section: renderInstructionSection(files), truncated }
}

/** The section a turn carries. It names each file, so an agent that disagrees with a rule knows which file to cite. */
export const renderInstructionSection = (files: readonly InstructionFile[]): string | undefined => {
  if (files.length === 0) return undefined
  const cut = files.some((file) => file.truncated)
  const parts = [
    'Repository instructions, read from the project folder (a nearer file applies on top of a further one):',
    ...files.map((file) => `--- ${file.path}${file.truncated ? ' (truncated)' : ''}\n${file.text.trim()}`),
  ]
  if (cut) {
    parts.push(
      `[An instruction file was cut at ${String(INSTRUCTION_FILE_LIMIT_BYTES / 1024)} KiB. Read the file itself for the`
        + ' rest.]',
    )
  }

  return parts.join('\n\n')
}

/** The directories a conversation reads from: its project folder, then its area's path inside it. */
export const instructionDirectories = (root: string, areaPath?: string | undefined): readonly string[] => {
  if (areaPath === undefined || areaPath.trim() === '') return [root]
  const area = posix.resolve(root, areaPath)

  return area === root || !area.startsWith(`${root}/`) ? [root] : [root, area]
}
