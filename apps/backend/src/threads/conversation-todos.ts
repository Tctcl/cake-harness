import type { Pool, QueryResultRow } from 'pg'

import type { PostgresSchema } from '../storage/postgres/schema.js'
import { rowsOf, withTransaction } from '../storage/postgres/db.js'

/** How many items one conversation may hold: a list a person can read, not a project tracker. */
export const TODO_ITEM_LIMIT = 40
/** How many checks one item may carry. Each is a command the harness runs before the item may become done. */
export const TODO_CHECK_LIMIT = 8
export const TODO_TITLE_LIMIT = 200
export const TODO_DETAIL_LIMIT = 2_000
export const TODO_CHECK_NAME_LIMIT = 60
export const TODO_COMMAND_LIMIT = 1_000
/** How much of one check's output is kept: enough to name the failure, not the whole build log. */
export const TODO_OUTPUT_LIMIT = 4_096
/** A check that does not say otherwise gets this long, and never more than the maximum, whatever it asks for. */
export const TODO_CHECK_TIMEOUT_SECONDS = 60
export const TODO_CHECK_TIMEOUT_MAX_SECONDS = 600
/** One `todo_complete` call runs its checks inside this budget; past it, the remaining checks fail unrun. */
export const TODO_COMPLETE_BUDGET_MS = 10 * 60 * 1_000

/**
 * Where an item is in its life. `done` is special: only the harness sets it, after the item's checks pass. The agent's
 * own tool rejects it, so the model's word is never the evidence.
 */
export type TodoStatus = 'pending' | 'in_progress' | 'blocked' | 'done'

/** What a check's output must show for the check to pass. */
export type TodoExpectation =
  | { readonly kind: 'exit'; readonly code: number }
  | { readonly kind: 'contains'; readonly text: string }
  | { readonly kind: 'regex'; readonly pattern: string; readonly flags: string }

/** One acceptance check the harness can run: a command, and what its result must show. */
export interface TodoCommandCheck {
  readonly kind: 'command'
  readonly name: string
  readonly command: string
  readonly expect: TodoExpectation
  readonly timeoutSeconds: number
}

/**
 * A check the repository declares in `.cake/checks.json`, referenced by name. The command, its expectation and its
 * timeout are read from the file when the item is completed, not when it was written: the file is the definition, and an
 * item that went stale against it has to fail rather than pass on a copy.
 */
export interface TodoRepoCheck {
  readonly kind: 'repo'
  readonly name: string
}

/** One acceptance check as an item carries it: a command spelled out here, or a name the repository declares. */
export type TodoCheck = TodoCommandCheck | TodoRepoCheck

/** What one run of one check produced. Output is clipped to `TODO_OUTPUT_LIMIT` when it is stored. */
export interface TodoCheckResult {
  readonly passed: boolean
  /** The command's exit code, or null when it never started (a timeout, an aborted call, a dead container). */
  readonly exitCode: number | null
  readonly output: string
  /** Epoch milliseconds when the check finished, so the reminder and the panel can say how old the evidence is. */
  readonly at: number
  readonly durationMs: number
}

export interface TodoItem {
  readonly id: number
  readonly position: number
  readonly title: string
  readonly detail: string
  readonly status: TodoStatus
  readonly checks: readonly TodoCheck[]
  /** Results of the last run, keyed by check name. Empty until the item's checks have run once. */
  readonly results: Readonly<Record<string, TodoCheckResult>>
  /** The durable entry that recorded the passing run, when one was written. */
  readonly verifiedEntry: number | null
  /** When the item last became done, or null while it has not. */
  readonly verifiedAt: number | null
}

/** One item as `todo_update` submits it: the whole list is replaced, so the ids here are the ones it keeps. */
export interface TodoItemDraft {
  /** Omit to add an item; an existing id edits it in place, keeping its results unless its checks changed. */
  readonly id?: number | undefined
  readonly title: string
  readonly detail?: string | undefined
  /** `done` is only accepted for an item that is already done and whose checks are unchanged. */
  readonly status: TodoStatus
  readonly checks?: readonly TodoCheck[] | undefined
}

/** What `todo_complete` records: the run's results, and the status they earned. */
export interface TodoCompletion {
  readonly status: 'in_progress' | 'done'
  readonly results: Readonly<Record<string, TodoCheckResult>>
  readonly verifiedEntry: number | null
  readonly verifiedAt: number | null
}

export interface ConversationTodosRepository {
  /** The ordered list, or an empty array when the conversation has no items. */
  read(conversationId: number): Promise<readonly TodoItem[]>
  /** Write the whole ordered list atomically: omitted items are deleted, kept ones keep their results. */
  replace(conversationId: number, items: readonly TodoItemDraft[]): Promise<readonly TodoItem[]>
  /** Record one item's check run. Answers undefined when the item no longer exists. */
  record(conversationId: number, itemId: number, completion: TodoCompletion): Promise<TodoItem | undefined>
}

interface TodoRow extends QueryResultRow {
  readonly item_id: string
  readonly position: number
  readonly title: string
  readonly detail: string
  readonly status: TodoStatus
  readonly checks: readonly TodoCheck[]
  readonly results: Readonly<Record<string, TodoCheckResult>>
  readonly verified_entry: string | null
  readonly verified_at: Date | null
}

const COLUMNS = `item_id, position, title, detail, status, checks, results, verified_entry, verified_at`

const toItem = (row: TodoRow): TodoItem => ({
  id: Number(row.item_id),
  position: row.position,
  title: row.title,
  detail: row.detail,
  status: row.status,
  checks: row.checks,
  results: row.results,
  verifiedEntry: row.verified_entry === null ? null : Number(row.verified_entry),
  verifiedAt: row.verified_at === null ? null : row.verified_at.getTime(),
})

/** One expectation as an ordered tuple: jsonb stores object keys sorted, so comparing serialized specs would lie. */
const expectationKey = (expect: TodoExpectation): string => {
  switch (expect.kind) {
    case 'exit':
      return `exit:${String(expect.code)}`
    case 'contains':
      return `contains:${expect.text}`
    case 'regex':
      return `regex:${expect.flags}:${expect.pattern}`
  }
}

/**
 * One check as an ordered tuple: jsonb stores object keys sorted, so comparing serialized specs would lie. A reference
 * compares by the name it resolves through, which is all it says.
 */
const checkKey = (check: TodoCheck): string => check.kind === 'repo'
  ? `repo:${check.name}`
  : `command:${check.name}:${check.timeoutSeconds}:${expectationKey(check.expect)}:${check.command}`

/** Whether two check lists describe the same checks. */
export const checksMatch = (left: readonly TodoCheck[], right: readonly TodoCheck[]): boolean =>
  left.length === right.length && left.every((check, index) => {
    const other = right[index]

    return other !== undefined && checkKey(check) === checkKey(other)
  })

/** Results this run no longer covers: its check list changed, so the old evidence is about a different item. */
const keptResults = (
  previous: TodoItem | undefined,
  checks: readonly TodoCheck[],
): Readonly<Record<string, TodoCheckResult>> => {
  if (previous === undefined || !checksMatch(previous.checks, checks)) return {}
  const names = new Set(checks.map((check) => check.name))

  return Object.fromEntries(Object.entries(previous.results).filter(([name]) => names.has(name)))
}

/**
 * The conversation's own task list. It belongs to the conversation rather than to an agent or a workspace, exactly as
 * the pinned block does: a sub agent's conversation has its own list, and switching agents keeps the list because it is
 * the conversation that is being carried on.
 */
export class PostgresConversationTodos implements ConversationTodosRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  async read(conversationId: number): Promise<readonly TodoItem[]> {
    const result = await this.#pool.query<TodoRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.conversationTodoItems}
        WHERE conversation_id = $1 ORDER BY position`,
      [conversationId],
    )

    return result.rows.map(toItem)
  }

  async replace(conversationId: number, items: readonly TodoItemDraft[]): Promise<readonly TodoItem[]> {
    return await withTransaction(this.#pool, async (client) => {
      const existing = await rowsOf<TodoRow>(
        client,
        `SELECT ${COLUMNS} FROM ${this.#schema.tables.conversationTodoItems}
          WHERE conversation_id = $1 ORDER BY position FOR UPDATE`,
        [conversationId],
      )
      const byId = new Map(existing.map((row) => [Number(row.item_id), toItem(row)]))
      const kept = new Set<number>()
      let nextId = existing.reduce((highest, row) => Math.max(highest, Number(row.item_id)), 0) + 1

      for (const [position, draft] of items.entries()) {
        const previous = draft.id === undefined ? undefined : byId.get(draft.id)
        if (draft.id !== undefined && previous === undefined) {
          throw new Error(`there is no todo item with id ${String(draft.id)} in this conversation`)
        }
        const itemId = previous?.id ?? nextId++
        if (previous !== undefined) kept.add(previous.id)
        const checks = draft.checks ?? []
        const results = keptResults(previous, checks)
        // New evidence is what a completion rests on; replacing the checks removes the evidence it was based on.
        const verified = Object.keys(results).length === 0
          ? { entry: null, at: null }
          : { entry: previous?.verifiedEntry ?? null, at: previous?.verifiedAt ?? null }

        await client.query(
          `INSERT INTO ${this.#schema.tables.conversationTodoItems}
            (conversation_id, item_id, position, title, detail, status, checks, results, verified_entry, verified_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)
           ON CONFLICT (conversation_id, item_id) DO UPDATE SET
             position = EXCLUDED.position,
             title = EXCLUDED.title,
             detail = EXCLUDED.detail,
             status = EXCLUDED.status,
             checks = EXCLUDED.checks,
             results = EXCLUDED.results,
             verified_entry = EXCLUDED.verified_entry,
             verified_at = EXCLUDED.verified_at,
             updated_at = now()`,
          [
            conversationId,
            itemId,
            position,
            draft.title.slice(0, TODO_TITLE_LIMIT),
            (draft.detail ?? '').slice(0, TODO_DETAIL_LIMIT),
            draft.status,
            JSON.stringify(checks),
            JSON.stringify(results),
            verified.entry,
            verified.at === null ? null : new Date(verified.at),
          ],
        )
      }

      for (const id of byId.keys()) {
        if (kept.has(id)) continue
        await client.query(
          `DELETE FROM ${this.#schema.tables.conversationTodoItems} WHERE conversation_id = $1 AND item_id = $2`,
          [conversationId, id],
        )
      }

      return (await rowsOf<TodoRow>(
        client,
        `SELECT ${COLUMNS} FROM ${this.#schema.tables.conversationTodoItems}
          WHERE conversation_id = $1 ORDER BY position`,
        [conversationId],
      )).map(toItem)
    })
  }

  async record(
    conversationId: number,
    itemId: number,
    completion: TodoCompletion,
  ): Promise<TodoItem | undefined> {
    const result = await this.#pool.query<TodoRow>(
      `UPDATE ${this.#schema.tables.conversationTodoItems}
        SET status = $3, results = $4::jsonb, verified_entry = $5, verified_at = $6, updated_at = now()
        WHERE conversation_id = $1 AND item_id = $2
        RETURNING ${COLUMNS}`,
      [
        conversationId,
        itemId,
        completion.status,
        JSON.stringify(completion.results),
        completion.verifiedEntry,
        completion.verifiedAt === null ? null : new Date(completion.verifiedAt),
      ],
    )

    const row = result.rows[0]

    return row === undefined ? undefined : toItem(row)
  }
}
