import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import type { RunSettingsOverrides, RunSettingsPatch } from '../agents/run-settings.js'
import type { PermissionMode } from '../approvals/permission-mode.js'
import type { ThinkingLevel } from '../agents/agent-repository.js'
import { AppError } from '../errors.js'
import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/**
 * A chat thread as the product sees it. It carries no messages: the transcript lives in the durable log, and this row
 * only says who owns the conversation, what to call it, and which conversation that is.
 */
export interface ChatThread {
  readonly id: string
  readonly title: string | null
  readonly titleSource: 'user' | 'auto'
  /** Last text-bearing durable entry used for an automatic title; null means none has succeeded yet. */
  readonly autoTitleEntryId: number | null
  readonly agentId: string
  /** The project this conversation is about, and the area of it it works in; both null for a project-less one. */
  readonly projectId: string | null
  readonly areaId: string | null
  /**
   * The environment a project-less conversation runs in. A conversation in a project reads the project's environment
   * instead, so this stays null there: the project decides where its own conversations run.
   */
  readonly environmentId: string | null
  readonly durableConversationId: number
  /**
   * The tools a fired conversation may be offered, frozen when its trigger was built: null for every conversation a
   * person started, which is offered whatever its agent grants now.
   */
  readonly toolAllowlist?: readonly string[] | null
  /** How much this conversation asks before a tool call runs; a sub agent inherits it from the thread that delegated. */
  readonly permissionMode: PermissionMode
  readonly overrides: RunSettingsOverrides
  readonly archivedAt: Date | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

/** Which threads a listing covers. The live ones unless archiving is asked for. */
export interface ThreadListOptions {
  /** One project's conversations; `null` asks for the project-less ones. Absent lists every project. */
  readonly projectId?: string | null | undefined
  readonly archived?: boolean | undefined
}

interface ThreadRow {
  readonly id: string
  readonly title: string | null
  readonly title_source: 'user' | 'auto'
  readonly auto_title_entry_id: string | null
  readonly agent_id: string
  readonly project_id: string | null
  readonly area_id: string | null
  readonly environment_id: string | null
  readonly durable_conversation_id: string
  readonly tool_allowlist: string[] | null
  readonly permission_mode: PermissionMode
  readonly model_id: string | null
  readonly thinking_level: ThinkingLevel | null
  readonly archived_at: Date | null
  readonly created_at: Date
  readonly updated_at: Date
}

// `durable_conversation_id` is `bigint`, which node-postgres hands back as a string: it refuses to guess whether a value
// beyond 2^53 would survive a `number`. Ours are dentable conversation ids, so the cast is the honest one.
const toThread = (row: ThreadRow): ChatThread => ({
  id: row.id,
  title: row.title,
  titleSource: row.title_source,
  autoTitleEntryId: row.auto_title_entry_id === null ? null : Number(row.auto_title_entry_id),
  agentId: row.agent_id,
  projectId: row.project_id,
  areaId: row.area_id,
  environmentId: row.environment_id,
  durableConversationId: Number(row.durable_conversation_id),
  toolAllowlist: row.tool_allowlist,
  permissionMode: row.permission_mode,
  overrides: {
    modelId: row.model_id,
    thinkingLevel: row.thinking_level,
  },
  archivedAt: row.archived_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const COLUMNS = `id, title, title_source, auto_title_entry_id, agent_id, project_id, area_id,
  environment_id, durable_conversation_id, tool_allowlist, permission_mode, model_id, thinking_level,
  archived_at, created_at, updated_at`

const notArchived = (): AppError =>
  new AppError('archive the thread before deleting it', {
    statusCode: 409,
    code: 'THREAD_NOT_ARCHIVED',
  })

/** The agent, project and environment a new thread belongs to; the rows must already exist. */
export interface ThreadTarget {
  readonly agentId: string
  readonly projectId?: string | null | undefined
  readonly areaId?: string | null | undefined
  readonly environmentId?: string | null | undefined
}

/** Reads and writes `chat_threads` over the pool Cake's tables share. */
export class ThreadRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  /** Threads of `ownerId`, most recently changed first: the live ones, or the archived ones when `archived` asks. */
  async list(ownerId: string, options: ThreadListOptions = {}): Promise<ChatThread[]> {
    const values: Value[] = [ownerId]
    const where = ['owner_id = $1']
    if (options.projectId !== undefined) {
      if (options.projectId === null) where.push('project_id IS NULL')
      else {
        values.push(options.projectId)
        where.push(`project_id = $${values.length}`)
      }
    }
    where.push(options.archived === true ? 'archived_at IS NOT NULL' : 'archived_at IS NULL')

    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.chatThreads}
      WHERE ${where.join(' AND ')} ORDER BY updated_at DESC`

    return (await this.#select(text, values)).map(toThread)
  }

  /** One thread, or `undefined` when the id is unknown. */
  async find(id: string): Promise<ChatThread | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.chatThreads} WHERE id = $1`
    const rows = await this.#select(text, [id])

    return rows[0] === undefined ? undefined : toThread(rows[0])
  }

  /** Every live conversation of one project, newest activity first: the overview's left column. */
  async listForProject(projectId: string): Promise<ChatThread[]> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.chatThreads}
      WHERE project_id = $1 AND archived_at IS NULL ORDER BY updated_at DESC`

    return (await this.#select(text, [projectId])).map(toThread)
  }

  /** Reverse the durable id stored on a thread when the harness asks for that conversation's environment. */
  async findByConversation(durableConversationId: number): Promise<ChatThread | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.chatThreads} WHERE durable_conversation_id = $1`
    const rows = await this.#select(text, [durableConversationId])

    return rows[0] === undefined ? undefined : toThread(rows[0])
  }

  /**
   * Who owns a thread, or `undefined` when it is gone. A share link is created for its owner alone, so the check names the
   * owner rather than loading a whole thread to compare one column.
   */
  async ownerOf(id: string): Promise<string | undefined> {
    const rows = await this.#pool.query<{ owner_id: string }>(
      `SELECT owner_id FROM ${this.#schema.tables.chatThreads} WHERE id = $1`,
      [id],
    )

    return rows.rows[0]?.owner_id
  }

  /**
   * Record a thread for a conversation the durable log has already created. The id is minted here: the conversation is
   * what has to exist first, so its creator has nothing to name the row with until it returns.
   */
  async create(
    ownerId: string,
    durableConversationId: number,
    target: ThreadTarget,
    title: string | null = null,
  ): Promise<ChatThread> {
    const text = `INSERT INTO ${this.#schema.tables.chatThreads}
      (id, owner_id, agent_id, project_id, area_id, environment_id, title, title_source,
        durable_conversation_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [
      randomUUID(),
      ownerId,
      target.agentId,
      target.projectId ?? null,
      target.areaId ?? null,
      target.environmentId ?? null,
      title,
      title === null ? 'auto' : 'user',
      durableConversationId,
    ])
    const row = rows[0]
    if (row === undefined) throw new Error('The chat thread insert returned no row')

    return toThread(row)
  }

  /** Change only the fields the patch names; null hands that setting back to the thread's agent. */
  async updateRunSettings(id: string, patch: RunSettingsPatch): Promise<ChatThread | undefined> {
    const existing = await this.find(id)
    if (existing === undefined) return undefined

    const assignments: string[] = []
    const values: Value[] = []
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }

    if (patch.modelId !== undefined) assign('model_id', patch.modelId)
    if (patch.thinkingLevel !== undefined) assign('thinking_level', patch.thinkingLevel)
    if (assignments.length === 0) return existing

    values.push(id)
    const text = `UPDATE ${this.#schema.tables.chatThreads} SET ${assignments.join(', ')}, updated_at = now()
      WHERE id = $${values.length} RETURNING ${COLUMNS}`
    const rows = await this.#select(text, values)

    return rows[0] === undefined ? undefined : toThread(rows[0])
  }

  /** Freeze the tools a fired conversation may use; nothing a person started ever calls this. */
  async setToolAllowlist(id: string, tools: readonly string[] | null): Promise<void> {
    await this.#select(
      `UPDATE ${this.#schema.tables.chatThreads} SET tool_allowlist = $2, updated_at = now() WHERE id = $1`,
      [id, tools === null ? null : [...tools]],
    )
  }

  /** Ask more, or ask nothing: the gate reads this column before every call, so the next call obeys it. */
  async setPermissionMode(id: string, mode: PermissionMode): Promise<ChatThread | undefined> {
    const text = `UPDATE ${this.#schema.tables.chatThreads} SET permission_mode = $2, updated_at = now()
      WHERE id = $1 RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [id, mode])

    return rows[0] === undefined ? undefined : toThread(rows[0])
  }

  /** Point the conversation at another agent; the next message resolves it, so a run in flight is untouched. */
  async setAgent(id: string, agentId: string): Promise<ChatThread | undefined> {
    const text = `UPDATE ${this.#schema.tables.chatThreads} SET agent_id = $2, updated_at = now()
      WHERE id = $1 RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [id, agentId])

    return rows[0] === undefined ? undefined : toThread(rows[0])
  }

  /** A person's rename wins permanently; clearing it explicitly hands title eligibility back to automation. */
  async rename(id: string, title: string | null): Promise<ChatThread | undefined> {
    const text = `UPDATE ${this.#schema.tables.chatThreads}
      SET title = $2::text, title_source = CASE WHEN $2::text IS NULL THEN 'auto' ELSE 'user' END,
        auto_title_entry_id = NULL, updated_at = now()
      WHERE id = $1 RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [id, title])

    return rows[0] === undefined ? undefined : toThread(rows[0])
  }

  /** The source guard closes the race with a user rename arriving while the background completion is in flight. */
  async setAutoTitle(id: string, title: string, entryId: number): Promise<ChatThread | undefined> {
    const text = `UPDATE ${this.#schema.tables.chatThreads}
      SET title = $2, title_source = 'auto', auto_title_entry_id = $3, updated_at = now()
      WHERE id = $1 AND title_source = 'auto' AND auto_title_entry_id IS DISTINCT FROM $3
      RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [id, title, entryId])

    return rows[0] === undefined ? undefined : toThread(rows[0])
  }

  /**
   * Archive a thread: the row and its transcript stay, the listing stops showing them. Idempotent, and `undefined` only
   * when the id is unknown.
   */
  async archive(id: string): Promise<ChatThread | undefined> {
    return this.#settled(id, 'archived_at IS NULL', 'archived_at = now()')
  }

  /** Lift the archive from this thread alone; a thread comes back even while its project stays archived. */
  async restore(id: string): Promise<ChatThread | undefined> {
    return this.#settled(id, 'archived_at IS NOT NULL', 'archived_at = NULL')
  }

  /** Delete an archived thread row and answer whether one existed. The durable conversation is not touched. */
  async remove(id: string): Promise<boolean> {
    const existing = await this.find(id)
    if (existing === undefined) return false
    // Deleting is the second half of archiving: a live thread is never removed by one request.
    if (existing.archivedAt === null) throw notArchived()

    const text = `DELETE FROM ${this.#schema.tables.chatThreads} WHERE id = $1 RETURNING id`

    return (await this.#select(text, [id])).length > 0
  }

  /** Move `id` between archived and live, answering the row either way; the guard makes a repeat a no-op. */
  async #settled(id: string, guard: string, assignment: string): Promise<ChatThread | undefined> {
    const text = `UPDATE ${this.#schema.tables.chatThreads} SET ${assignment}, updated_at = now()
      WHERE id = $1 AND ${guard} RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [id])

    return rows[0] === undefined ? this.find(id) : toThread(rows[0])
  }

  async #select(text: string, values: readonly Value[]): Promise<ThreadRow[]> {
    return withClient(this.#pool, (client) => rowsOf<ThreadRow>(client, text, values))
  }
}
