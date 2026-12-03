import path from 'node:path'

import type { Context } from '@earendil-works/chord/context'
import type { ConversationId } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { z } from 'zod'

import type { TodoCommandCheck } from '../threads/conversation-todos.js'
import {
  TODO_CHECK_NAME_LIMIT,
  TODO_CHECK_TIMEOUT_MAX_SECONDS,
  TODO_CHECK_TIMEOUT_SECONDS,
  TODO_COMMAND_LIMIT,
} from '../threads/conversation-todos.js'

/**
 * Where a repository declares its named checks: at the root of the work tree, in the same `.cake` directory the snapshot
 * store and the agent bootstrap use. JSON rather than YAML or TOML because it needs a parser Cake already has, and a
 * dependency for a file that is a handful of command lines would be the wrong trade.
 */
export const REPO_CHECKS_PATH = '.cake/checks.json'

/** A checks file is a list of commands, not a script. Past this it is refused rather than parsed on every turn. */
export const REPO_CHECKS_FILE_LIMIT = 64 * 1024

/**
 * A name is an identifier, not a sentence: it is what `todo_update` writes in `{"use": …}`, what a check result is keyed
 * by, and what the reminder lists. Anything else would need quoting somewhere and would be quoted wrong once.
 */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/

const nameSchema = z.string().min(1).max(TODO_CHECK_NAME_LIMIT).regex(NAME_PATTERN, {
  message: 'use letters, digits, ".", ":", "_" or "-", starting with a letter or digit',
})

/**
 * What a run must show for a check to pass. The same three shapes the tool takes, and a schema of its own because the
 * file is written by hand — a strict parse is the difference between a typo and a check that quietly always passes.
 */
export const todoExpectationSchema = z.union([
  z.strictObject({ kind: z.literal('exit'), code: z.int() }),
  z.strictObject({ kind: z.literal('contains'), text: z.string().min(1) }),
  z.strictObject({ kind: z.literal('regex'), pattern: z.string().min(1), flags: z.string().default('') }),
])

/** One declared check, without its name: the record key is the name. */
const definitionSchema = z.strictObject({
  command: z.string().min(1).max(TODO_COMMAND_LIMIT),
  expect: todoExpectationSchema,
  timeoutSeconds: z.int().min(1).max(TODO_CHECK_TIMEOUT_MAX_SECONDS).optional(),
})

const fileSchema = z.strictObject({
  checks: z.record(nameSchema, definitionSchema),
})

/** What the repository declares, or why Cake cannot use it. One value rather than three nullable ones to branch on. */
export type RepoChecks =
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid'; readonly problem: string }
  /** Sorted by name, so the reminder and the answer that lists them read the same on every read. */
  | { readonly kind: 'declared'; readonly checks: readonly TodoCommandCheck[] }

/** The declared checks, ordered by name, with the defaults a file is allowed to leave out filled in. */
const declaredOf = (checks: Record<string, z.output<typeof definitionSchema>>): TodoCommandCheck[] =>
  Object.entries(checks)
    // Byte order, not locale order: the same file must read the same in the reminder and in a failure message.
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([name, definition]) => ({
      kind: 'command',
      name,
      command: definition.command,
      expect: definition.expect,
      timeoutSeconds: definition.timeoutSeconds ?? TODO_CHECK_TIMEOUT_SECONDS,
    }))

/** One issue as the model reads it: where in the file, and what is wrong with it. */
const problemOf = (issue: z.core.$ZodIssue): string => {
  const at = issue.path.length === 0 ? '' : ` at ${issue.path.map(String).join('.')}`

  return `${issue.message}${at}`
}

/**
 * Read a checks file. Every way it can be wrong is a value rather than an exception: the caller has to say what is wrong
 * with it — to the model at completion, and in the reminder — and none of that is a reason to fail a turn.
 */
export const parseRepoChecks = (text: string): RepoChecks => {
  if (Buffer.byteLength(text) > REPO_CHECKS_FILE_LIMIT) {
    return { kind: 'invalid', problem: `it is larger than ${String(REPO_CHECKS_FILE_LIMIT / 1024)} KB` }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { kind: 'invalid', problem: `it is not JSON (${error instanceof Error ? error.message : String(error)})` }
  }
  const outcome = fileSchema.safeParse(parsed)
  if (!outcome.success) {
    const [first] = outcome.error.issues

    return { kind: 'invalid', problem: first === undefined ? 'it does not match the format' : problemOf(first) }
  }

  return { kind: 'declared', checks: declaredOf(outcome.data.checks) }
}

/**
 * What one read of the file needs from the environment, so a test answers with a string instead of a container.
 * `cwd` is the work tree: a sub agent in a git worktree reads the copy of the file its checkout carries.
 */
export type RepoCheckEnvironment = Pick<ExecutionEnv, 'cwd' | 'readTextFile'>

/** The file's path inside the work tree, as the container sees it. */
export const repoChecksPath = (cwd: string): string => path.posix.join(cwd, REPO_CHECKS_PATH)

/**
 * Read the repository's checks through the environment the checks themselves run in. A file that is not there is the
 * normal case for most repositories, so it is `absent` rather than a failure; anything else is a reason to say so.
 */
export const readRepoChecks = async (
  env: RepoCheckEnvironment,
  context: Context,
): Promise<RepoChecks> => {
  const outcome = await env.readTextFile(repoChecksPath(env.cwd), context)
  if (!outcome.ok) {
    return outcome.error.code === 'not_found'
      ? { kind: 'absent' }
      : { kind: 'invalid', problem: `Cake could not read it (${outcome.error.message})` }
  }

  return parseRepoChecks(outcome.value)
}

/** How many names the reminder lists before it stops: it is a menu, not a copy of the file. */
export const REMINDER_REPO_CHECK_LIMIT = 12

/**
 * The stable half's line about the repository's checks: their names, because that is what an item references, and a
 * word about a file that cannot be used, because otherwise the model references names that will fail at completion.
 *
 * `undefined` when the repository declares nothing, which is most of them: a conversation in a repository without the
 * file must read exactly as it did before.
 */
export const repoChecksLine = (repo: RepoChecks): string | undefined => {
  switch (repo.kind) {
    case 'absent':
      return undefined
    case 'invalid':
      return `Repo checks: ${REPO_CHECKS_PATH} cannot be used — ${repo.problem}.`
    case 'declared': {
      if (repo.checks.length === 0) return undefined
      const shown = repo.checks.slice(0, REMINDER_REPO_CHECK_LIMIT).map((check) => check.name)
      const more = repo.checks.length - shown.length

      return `Repo checks (${REPO_CHECKS_PATH}): ${shown.join(', ')}`
        + `${more > 0 ? ` and ${String(more)} more` : ''}. An item's check may name one as {"use": "typecheck"}`
        + ' instead of spelling the command; Cake resolves it when the item is completed.'
    }
  }
}

/** Where the reminder's account of the repository's checks comes from. */
export interface RepoCheckSource {
  /** The declarations of one conversation's container; undefined when it has none, or when the read failed. */
  of(conversationId: ConversationId, context: Context): Promise<RepoChecks | undefined>
}

export interface RepoCheckSourceOptions {
  readonly open: (
    target: { readonly conversationId: ConversationId },
    context: Context,
  ) => Promise<ExecutionEnv | undefined>
}

/**
 * The file as a turn reads it, through the same provider the checks are completed through — the unreachable container and
 * the missing file are both "nothing to say here", because a reminder is not the place to report a broken workspace.
 */
export const createRepoChecks = (options: RepoCheckSourceOptions): RepoCheckSource => ({
  of: async (conversationId, context) => {
    const env = await options.open({ conversationId }, context)
    if (env === undefined) return undefined

    return await readRepoChecks(env, context)
  },
})
