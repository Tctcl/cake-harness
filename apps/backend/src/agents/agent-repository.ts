import { randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import { EMPTY_APPROVAL_POLICY, approvalPolicyOf } from '../approvals/policy.js'
import type { ApprovalPolicyLayer } from '../approvals/policy.js'
import { AppError } from '../errors.js'
import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient, withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/** How hard the model reasons, in pi-ai's names. `low` is what an agent starts with. */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

/**
 * One profile: the text that steers a conversation and whether it reaches every available tool. Which tools, skills and
 * MCP servers it selected lives in the link tables, because those are references to catalog rows rather than names a
 * profile could carry as text.
 *
 * `projectId === null` is a global definition: seeded once per owner, visible wherever that owner works. A profile a
 * project owns names it in `projectId` and is reachable only from that project.
 */
export interface AgentProfile {
  readonly id: string
  readonly kind: 'agent' | 'subagent'
  readonly ownerId: string
  readonly projectId: string | null
  readonly name: string
  readonly description: string
  readonly isDefault: boolean
  readonly allowAll: boolean
  /** Sub agents only: callable from every project that can see this sub agent, without a caller row per pair. */
  readonly callableByAll: boolean
  readonly systemPromptAppend: string
  readonly instructions: string
  /** The stored key the agent runs with, or `null` to use the one the owner signed in with. */
  readonly credentialId: string | null
  /** The model id within the provider, or `null` for the platform default. */
  readonly modelId: string | null
  readonly thinkingLevel: ThinkingLevel
  /** What the agent's tool calls may do once their grants allowed them; empty means the built-in defaults decide. */
  readonly approvalPolicy: ApprovalPolicyLayer
  readonly archivedAt: Date | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface AgentInput {
  readonly name: string
  readonly description?: string
  readonly allowAll?: boolean
  readonly systemPromptAppend?: string
  readonly instructions?: string
  readonly credentialId?: string | null
  readonly modelId?: string | null
  readonly thinkingLevel?: ThinkingLevel
  readonly approvalPolicy?: ApprovalPolicyLayer
}

export type AgentPatch = Partial<AgentInput>

interface AgentRow {
  readonly id: string
  readonly kind: 'agent' | 'subagent'
  readonly owner_id: string
  readonly project_id: string | null
  readonly name: string
  readonly description: string
  readonly is_default: boolean
  readonly allow_all: boolean
  readonly callable_by_all: boolean
  readonly system_prompt_append: string
  readonly instructions: string
  readonly credential_id: string | null
  readonly model_id: string | null
  readonly thinking_level: ThinkingLevel
  readonly approval_policy: unknown
  readonly archived_at: Date | null
  readonly created_at: Date
  readonly updated_at: Date
}

interface ProjectRow {
  readonly owner_id: string
  readonly archived_at: Date | null
}

const toAgent = (row: AgentRow): AgentProfile => ({
  id: row.id,
  kind: row.kind,
  ownerId: row.owner_id,
  projectId: row.project_id,
  name: row.name,
  description: row.description,
  isDefault: row.is_default,
  allowAll: row.allow_all,
  callableByAll: row.callable_by_all,
  systemPromptAppend: row.system_prompt_append,
  instructions: row.instructions,
  credentialId: row.credential_id,
  modelId: row.model_id,
  thinkingLevel: row.thinking_level,
  approvalPolicy: approvalPolicyOf(row.approval_policy),
  archivedAt: row.archived_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const AGENT_COLUMNS = [
  'id',
  'kind',
  'owner_id',
  'project_id',
  'name',
  'description',
  'is_default',
  'allow_all',
  'callable_by_all',
  'system_prompt_append',
  'instructions',
  'credential_id',
  'model_id',
  'thinking_level',
  'approval_policy',
  'archived_at',
  'created_at',
  'updated_at',
] as const

const COLUMNS = AGENT_COLUMNS.join(', ')

/** The same columns under a table alias, for a query that joins to reach the project's owner. */
const columnsOf = (alias: string): string => AGENT_COLUMNS.map((column) => `${alias}.${column}`).join(', ')

const immutable = (): AppError =>
  new AppError('the default agent cannot be archived or deleted', {
    statusCode: 403,
    code: 'AGENT_IMMUTABLE',
  })

const inUse = (): AppError =>
  new AppError('the agent still has live threads', { statusCode: 409, code: 'AGENT_IN_USE' })

const notArchived = (): AppError =>
  new AppError('archive the agent before deleting it', {
    statusCode: 409,
    code: 'AGENT_NOT_ARCHIVED',
  })

const projectArchived = (): AppError =>
  new AppError('the project is archived', { statusCode: 409, code: 'PROJECT_ARCHIVED' })

/** Reads and writes `agents`, enforcing the ceiling of the project each agent belongs to. */
export class AgentRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema
  // Statements whose text is not a value of this call live beside the columns they name, so the call sites bind only ids.
  readonly #sql: {
    readonly archive: string
    readonly archiveThreads: string
    readonly deleteThreads: string
    readonly deleteAgent: string
  }

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema

    const { tables } = schema
    const stamp = 'archived_at = now(), updated_at = now()'
    this.#sql = {
      archive: `UPDATE ${tables.agents} SET ${stamp} WHERE id = $1`,
      archiveThreads: `UPDATE ${tables.chatThreads} SET ${stamp} WHERE agent_id = $1 AND archived_at IS NULL`,
      deleteThreads: `DELETE FROM ${tables.chatThreads} WHERE agent_id = $1`,
      deleteAgent: `DELETE FROM ${tables.agents} WHERE id = $1`,
    }
  }

  /**
   * The agents one project sees: its own live ones plus every global definition of the same owner, by name. Archiving
   * hides a row on the side it belongs to; a global row is listed for the projects that can still reach it. `null` asks
   * for the global ones alone, which is what a project-less conversation is offered.
   */
  async listForProject(
    ownerId: string,
    projectId: string | null,
    options: { archived?: boolean | undefined } = {},
  ): Promise<AgentProfile[]> {
    const visible = options.archived === true ? 'a.archived_at IS NOT NULL' : 'a.archived_at IS NULL'
    const text = `SELECT ${columnsOf('a')} FROM ${this.#schema.tables.agents} a
      WHERE a.kind = 'agent' AND ${visible} AND a.owner_id = $1
        AND (a.project_id IS NULL OR a.project_id = $2)
      ORDER BY a.name`

    return (await this.#select(text, [ownerId, projectId])).map(toAgent)
  }

  /** An owner's global profiles of one kind: the Settings lists, independent of any project. */
  async listGlobal(
    ownerId: string,
    kind: 'agent' | 'subagent',
    options: { archived?: boolean | undefined } = {},
  ): Promise<AgentProfile[]> {
    const visible = options.archived === true ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.agents}
      WHERE owner_id = $1 AND project_id IS NULL AND kind = $2 AND ${visible} ORDER BY name`

    return (await this.#select(text, [ownerId, kind])).map(toAgent)
  }

  /**
   * The agent a new conversation gets when it names none: the project's own default when it has one, the owner's global
   * default otherwise. A project that never set one of its own answers with the global profile.
   */
  async default(ownerId: string, projectId: string | null = null): Promise<AgentProfile | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.agents}
      WHERE kind = 'agent' AND is_default AND archived_at IS NULL AND owner_id = $1
        AND (project_id IS NULL OR project_id = $2)
      ORDER BY project_id NULLS LAST LIMIT 1`

    return this.#one(text, [ownerId, projectId])
  }

  async find(id: string): Promise<AgentProfile | undefined> {
    return this.#one(`SELECT ${COLUMNS} FROM ${this.#schema.tables.agents} WHERE id = $1`, [id])
  }

  /** Create a project-owned profile: reachable only from that project, filed under the project's owner. */
  async createForProject(projectId: string, input: AgentInput): Promise<AgentProfile> {
    const project = await this.#assertProjectOpen(projectId)

    return await this.#insert(project.owner_id, projectId, input)
  }

  /** Create a global profile: the owner's, visible in every project they work in, filed under no project. */
  async createGlobal(ownerId: string, input: AgentInput): Promise<AgentProfile> {
    return await this.#insert(ownerId, null, input)
  }

  async #insert(ownerId: string, projectId: string | null, input: AgentInput): Promise<AgentProfile> {
    const text = `INSERT INTO ${this.#schema.tables.agents}
      (id, owner_id, project_id, name, description, allow_all, system_prompt_append, instructions,
       credential_id, model_id, thinking_level, approval_policy)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb) RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [
      randomUUID(),
      ownerId,
      projectId,
      input.name,
      input.description ?? '',
      // An agent is created with everything enabled and the user narrows it, so a profile left alone is general-purpose.
      input.allowAll ?? true,
      input.systemPromptAppend ?? '',
      input.instructions ?? '',
      input.credentialId ?? null,
      input.modelId ?? null,
      input.thinkingLevel ?? 'low',
      JSON.stringify(input.approvalPolicy ?? EMPTY_APPROVAL_POLICY),
    ])
    const row = rows[0]
    if (row === undefined) throw new Error('The agent insert returned no row')

    return toAgent(row)
  }

  /**
   * Edit an agent, or answer `undefined` when the id is unknown. The default agent is edited like any other (it needs a
   * key and a model as much as any agent does); only archiving and deleting it are refused.
   */
  async update(id: string, patch: AgentPatch): Promise<AgentProfile | undefined> {
    const existing = await this.find(id)
    if (existing === undefined) return undefined
    // An archived project files its agents with it, so an edit now would land somewhere nobody is looking. A global
    // profile has no project to close, and every project only ever reads it.
    if (existing.projectId !== null) await this.#assertProjectOpen(existing.projectId)

    const assignments: string[] = []
    const values: Value[] = []
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }
    // A document, not a scalar: the policy is bound as JSON text and stored by the column's own jsonb input.
    const assignPolicy = (column: string, value: unknown): void => {
      values.push(JSON.stringify(value))
      assignments.push(`${column} = $${values.length}::jsonb`)
    }

    if (patch.name !== undefined) assign('name', patch.name)
    if (patch.description !== undefined) assign('description', patch.description)
    if (patch.allowAll !== undefined) assign('allow_all', patch.allowAll)
    if (patch.systemPromptAppend !== undefined) assign('system_prompt_append', patch.systemPromptAppend)
    if (patch.instructions !== undefined) assign('instructions', patch.instructions)
    if (patch.credentialId !== undefined) assign('credential_id', patch.credentialId)
    if (patch.modelId !== undefined) assign('model_id', patch.modelId)
    if (patch.thinkingLevel !== undefined) assign('thinking_level', patch.thinkingLevel)
    if (patch.approvalPolicy !== undefined) assignPolicy('approval_policy', patch.approvalPolicy)
    if (assignments.length === 0) return existing

    values.push(id)
    const text = `UPDATE ${this.#schema.tables.agents} SET ${assignments.join(', ')}, updated_at = now()
      WHERE id = $${values.length} RETURNING ${COLUMNS}`

    return this.#one(text, values)
  }

  /**
   * Archive an agent together with its threads, in one transaction: the agent is what those threads run, so leaving
   * them live would offer conversations that cannot answer. Idempotent, and `undefined` only when the id is unknown.
   */
  async archive(id: string): Promise<AgentProfile | undefined> {
    const existing = await this.find(id)
    if (existing === undefined) return undefined
    if (existing.isDefault) throw immutable()
    if (existing.archivedAt !== null) return existing

    await withTransaction(this.#pool, async (client) => {
      await client.query(this.#sql.archive, [id])
      await client.query(this.#sql.archiveThreads, [id])
    })

    return this.find(id)
  }

  /** Lift the archive from this agent alone; its threads stay archived unless each one is restored. */
  async restore(id: string): Promise<AgentProfile | undefined> {
    const existing = await this.find(id)
    if (existing === undefined) return undefined
    if (existing.isDefault) throw immutable()
    if (existing.archivedAt === null) return existing

    const text = `UPDATE ${this.#schema.tables.agents} SET archived_at = NULL, updated_at = now()
      WHERE id = $1 RETURNING ${COLUMNS}`

    return this.#one(text, [id])
  }

  /**
   * Delete an archived agent together with its archived threads. Deleting is the second half of archiving, so a live
   * agent is refused, and so is one holding a thread that was restored on its own.
   */
  async remove(id: string): Promise<boolean> {
    const existing = await this.find(id)
    if (existing === undefined) return false
    if (existing.isDefault) throw immutable()
    if (existing.archivedAt === null) throw notArchived()

    const live = await this.#select(
      `SELECT id FROM ${this.#schema.tables.chatThreads} WHERE agent_id = $1 AND archived_at IS NULL LIMIT 1`,
      [id],
    )
    if (live.length > 0) throw inUse()

    await withTransaction(this.#pool, async (client) => {
      await client.query(this.#sql.deleteThreads, [id])
      await client.query(this.#sql.deleteAgent, [id])
    })

    return true
  }

  /** A project that is missing or archived cannot take a new agent; `CapabilityLinks` owns what it may reach. */
  async #assertProjectOpen(projectId: string): Promise<ProjectRow> {
    const rows = await this.#select<ProjectRow>(
      `SELECT owner_id, archived_at FROM ${this.#schema.tables.projects} WHERE id = $1`,
      [projectId],
    )
    const row = rows[0]
    if (row === undefined) {
      throw new AppError('the project does not exist', {
        statusCode: 404,
        code: 'PROJECT_NOT_FOUND',
      })
    }
    // An archived project is read-only: its agents are archived with it, so adding one would file it out of sight.
    if (row.archived_at !== null) throw projectArchived()

    return row
  }

  async #one(text: string, values: readonly Value[]): Promise<AgentProfile | undefined> {
    const rows = await this.#select(text, values)

    return rows[0] === undefined ? undefined : toAgent(rows[0])
  }

  async #select<R extends QueryResultRow = AgentRow>(
    text: string,
    values: readonly Value[],
  ): Promise<R[]> {
    return withClient(this.#pool, (client) => rowsOf<R>(client, text, values))
  }
}
