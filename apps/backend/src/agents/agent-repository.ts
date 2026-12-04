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
 * `workspaceId === null` and `projectId === null` is a global definition: seeded once per owner, visible in every
 * workspace. `ownerId` is what a global row belongs to once no workspace names it. A profile a project owns names it in
 * `projectId` and keeps the workspace that files it until workspaces go away.
 */
export interface AgentProfile {
  readonly id: string
  readonly kind: 'agent' | 'subagent'
  readonly ownerId: string
  readonly workspaceId: string | null
  readonly projectId: string | null
  readonly name: string
  readonly description: string
  readonly isDefault: boolean
  readonly allowAll: boolean
  /** Sub agents only: callable from every workspace that can see this sub agent, without a caller row per pair. */
  readonly callableByAll: boolean
  readonly systemPromptAppend: string
  readonly instructions: string
  /** The stored key the agent runs with, or `null` to use the one its workspace links. */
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
  readonly workspace_id: string | null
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

interface WorkspaceRow {
  readonly archived_at: Date | null
}

const toAgent = (row: AgentRow): AgentProfile => ({
  id: row.id,
  kind: row.kind,
  ownerId: row.owner_id,
  workspaceId: row.workspace_id,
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
  'workspace_id',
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

/** The same columns under a table alias, for a query that joins to reach the workspace's owner. */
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

const workspaceArchived = (): AppError =>
  new AppError('the workspace is archived', { statusCode: 409, code: 'WORKSPACE_ARCHIVED' })

/** Reads and writes `agents`, enforcing the ceiling of the workspace each agent belongs to. */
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
   * The agents a workspace sees: its own live ones plus every global definition of the same owner, by name. Archiving
   * hides a row on the side it belongs to; a global row is listed for the workspaces that can still reach it.
   */
  async list(
    workspaceId: string,
    options: { archived?: boolean | undefined } = {},
  ): Promise<AgentProfile[]> {
    const visible = options.archived === true ? 'a.archived_at IS NOT NULL' : 'a.archived_at IS NULL'
    const text = `SELECT ${columnsOf('a')} FROM ${this.#schema.tables.agents} a
      WHERE a.kind = 'agent' AND ${visible} AND a.project_id IS NULL
        AND (a.workspace_id = $1
          OR (a.workspace_id IS NULL
            AND a.owner_id = (SELECT w.owner_id FROM ${this.#schema.tables.workspaces} w WHERE w.id = $1)))
      ORDER BY a.name`

    return (await this.#select(text, [workspaceId])).map(toAgent)
  }

  /** An owner's global profiles of one kind: the Settings lists, independent of any workspace. */
  async listGlobal(
    ownerId: string,
    kind: 'agent' | 'subagent',
    options: { archived?: boolean | undefined } = {},
  ): Promise<AgentProfile[]> {
    const visible = options.archived === true ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.agents}
      WHERE owner_id = $1 AND workspace_id IS NULL AND project_id IS NULL AND kind = $2 AND ${visible} ORDER BY name`

    return (await this.#select(text, [ownerId, kind])).map(toAgent)
  }

  /**
   * The agent a new thread gets when it names none: the workspace's own default when it has one, the owner's global
   * default otherwise. A workspace created after global agents exist has no agent of its own and answers with Build.
   */
  async default(workspaceId: string): Promise<AgentProfile | undefined> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.agents}
      WHERE kind = 'agent' AND is_default AND archived_at IS NULL AND project_id IS NULL
        AND (workspace_id = $1
          OR (workspace_id IS NULL
            AND owner_id = (SELECT w.owner_id FROM ${this.#schema.tables.workspaces} w WHERE w.id = $1)))
      ORDER BY workspace_id NULLS LAST LIMIT 1`

    return this.#one(text, [workspaceId])
  }

  async find(id: string): Promise<AgentProfile | undefined> {
    return this.#one(`SELECT ${COLUMNS} FROM ${this.#schema.tables.agents} WHERE id = $1`, [id])
  }

  /** Create a profile filed in one workspace, under that workspace's owner. */
  async create(workspaceId: string, input: AgentInput): Promise<AgentProfile> {
    await this.#assertWorkspaceOpen(workspaceId)
    const ownerId = await this.#ownerOf(workspaceId)

    return await this.#insert(ownerId, workspaceId, null, input)
  }

  /** Create a project-owned profile: filed under the project's workspace, but reachable only from that project. */
  async createForProject(projectId: string, input: AgentInput): Promise<AgentProfile> {
    const text = `SELECT workspace_id FROM ${this.#schema.tables.projects} WHERE id = $1 AND archived_at IS NULL`
    const project = (await this.#pool.query<{ workspace_id: string }>(text, [projectId])).rows[0]
    if (project === undefined) {
      throw new AppError('the project does not exist', { statusCode: 404, code: 'PROJECT_NOT_FOUND' })
    }
    await this.#assertWorkspaceOpen(project.workspace_id)
    const ownerId = await this.#ownerOf(project.workspace_id)

    return await this.#insert(ownerId, project.workspace_id, projectId, input)
  }

  /** Create a global profile: the owner's, visible in every one of their workspaces, filed under no workspace. */
  async createGlobal(ownerId: string, input: AgentInput): Promise<AgentProfile> {
    return await this.#insert(ownerId, null, null, input)
  }

  async #insert(
    ownerId: string,
    workspaceId: string | null,
    projectId: string | null,
    input: AgentInput,
  ): Promise<AgentProfile> {
    const text = `INSERT INTO ${this.#schema.tables.agents}
      (id, owner_id, workspace_id, project_id, name, description, allow_all, system_prompt_append, instructions,
       credential_id, model_id, thinking_level, approval_policy)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb) RETURNING ${COLUMNS}`
    const rows = await this.#select(text, [
      randomUUID(),
      ownerId,
      workspaceId,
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
    // An archived workspace files its agents with it, so an edit now would land somewhere nobody is looking. A global
    // profile has no workspace to close, and every workspace only ever reads it.
    if (existing.workspaceId !== null) await this.#assertWorkspaceOpen(existing.workspaceId)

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

  /** The owner a workspace's profiles belong to: a workspace row is where a new agent's owner is read from. */
  async #ownerOf(workspaceId: string): Promise<string> {
    const rows = await this.#select<{ owner_id: string }>(
      `SELECT owner_id FROM ${this.#schema.tables.workspaces} WHERE id = $1`,
      [workspaceId],
    )
    const row = rows[0]
    if (row === undefined) {
      throw new AppError('the workspace does not exist', { statusCode: 404, code: 'WORKSPACE_NOT_FOUND' })
    }

    return row.owner_id
  }

  /** A workspace that is missing or archived cannot take a new agent; `CapabilityLinks` owns what it may reach. */
  async #assertWorkspaceOpen(workspaceId: string): Promise<void> {
    const text = `SELECT archived_at FROM ${this.#schema.tables.workspaces} WHERE id = $1`
    const rows = await this.#select<WorkspaceRow>(text, [workspaceId])
    const row = rows[0]
    if (row === undefined) {
      throw new AppError('the workspace does not exist', {
        statusCode: 404,
        code: 'WORKSPACE_NOT_FOUND',
      })
    }
    // An archived workspace is read-only: its agents are archived with it, so adding one would file it out of sight.
    if (row.archived_at !== null) throw workspaceArchived()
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
