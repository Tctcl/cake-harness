import { randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import type { SecretBox } from '../auth/secret-box.js'
import { AppError } from '../errors.js'
import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

export const TRIGGER_KINDS = ['webhook', 'schedule', 'poll'] as const
export type TriggerKind = (typeof TRIGGER_KINDS)[number]

export const TRIGGER_TARGETS = ['new', 'append'] as const
export type TriggerTarget = (typeof TRIGGER_TARGETS)[number]

export const TRIGGER_RUN_STATUSES = ['queued', 'running', 'ok', 'failed', 'skipped'] as const
export type TriggerRunStatus = (typeof TRIGGER_RUN_STATUSES)[number]

/** Every config value a kind has is a string, which is what makes the column a small JSON object rather than a schema. */
export type TriggerConfig = Readonly<Record<string, string>>

/**
 * Work that arrives without a person. It belongs to a project or, like a project-less conversation, to an environment
 * and the owner's default workspace; never to a workspace of its own.
 */
export interface Trigger {
  readonly id: string
  readonly ownerId: string
  readonly projectId: string | null
  readonly environmentId: string | null
  readonly agentId: string
  readonly name: string
  readonly description: string
  readonly kind: TriggerKind
  readonly config: TriggerConfig
  readonly messageTemplate: string
  readonly target: TriggerTarget
  readonly threadId: string | null
  readonly enabled: boolean
  /** The agent that made this trigger by calling `trigger_create`; `null` when a person made it. */
  readonly createdByAgentId: string | null
  /** What that agent could do when it did: at fire time this narrows the agent's set now. */
  readonly grantedTools: readonly string[] | null
  /** Whether a secret is stored. The value itself is only ever handed out by `openSecret`, once, when it is created. */
  readonly hasSecret: boolean
  readonly nextDueAt: Date | null
  readonly cursor: TriggerConfig
  readonly createdAt: Date
  readonly updatedAt: Date
  readonly archivedAt: Date | null
}

/** One firing: the history the panel shows and the durable claim that stops a redelivery from firing twice. */
export interface TriggerRun {
  readonly id: string
  readonly triggerId: string
  readonly startedAt: Date
  readonly finishedAt: Date | null
  readonly status: TriggerRunStatus
  readonly event: Readonly<Record<string, unknown>>
  readonly threadId: string | null
  readonly message: string
  readonly error: string | null
  readonly dedupeKey: string
}

export interface TriggerInput {
  readonly name: string
  readonly description?: string | undefined
  readonly kind: TriggerKind
  readonly config?: TriggerConfig | undefined
  readonly messageTemplate: string
  readonly target?: TriggerTarget | undefined
  readonly threadId?: string | null | undefined
  readonly projectId?: string | null | undefined
  readonly environmentId?: string | null | undefined
  readonly agentId: string
  readonly enabled?: boolean | undefined
  readonly nextDueAt?: Date | null | undefined
  readonly createdByAgentId?: string | null | undefined
  readonly grantedTools?: readonly string[] | null | undefined
  /** The plaintext secret of a webhook; sealed here so no caller ever holds a sealed value it could log. */
  readonly secret?: string | undefined
}

export type TriggerPatch = Partial<Omit<TriggerInput, 'createdByAgentId' | 'grantedTools'>>

export interface TriggerRunInput {
  readonly triggerId: string
  readonly dedupeKey: string
  readonly status: TriggerRunStatus
  readonly event: Readonly<Record<string, unknown>>
  readonly message: string
  readonly threadId?: string | null | undefined
}

interface TriggerRow {
  readonly id: string
  readonly owner_id: string
  readonly project_id: string | null
  readonly environment_id: string | null
  readonly agent_id: string
  readonly name: string
  readonly description: string
  readonly kind: TriggerKind
  readonly config: unknown
  readonly message_template: string
  readonly target: TriggerTarget
  readonly thread_id: string | null
  readonly enabled: boolean
  readonly created_by_agent_id: string | null
  readonly granted_tools: string[] | null
  readonly secret_sealed: string | null
  readonly next_due_at: Date | null
  readonly cursor: unknown
  readonly created_at: Date
  readonly updated_at: Date
  readonly archived_at: Date | null
}

interface RunRow {
  readonly id: string
  readonly trigger_id: string
  readonly started_at: Date
  readonly finished_at: Date | null
  readonly status: TriggerRunStatus
  readonly event: unknown
  readonly thread_id: string | null
  readonly message: string
  readonly error: string | null
  readonly dedupe_key: string
}

/** A JSON column read back as the flat string map both `config` and `cursor` are; anything else reads as empty. */
const stringMapOf = (value: unknown): TriggerConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) if (typeof entry === 'string') out[key] = entry

  return out
}

const objectOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

const toTrigger = (row: TriggerRow): Trigger => ({
  id: row.id,
  ownerId: row.owner_id,
  projectId: row.project_id,
  environmentId: row.environment_id,
  agentId: row.agent_id,
  name: row.name,
  description: row.description,
  kind: row.kind,
  config: stringMapOf(row.config),
  messageTemplate: row.message_template,
  target: row.target,
  threadId: row.thread_id,
  enabled: row.enabled,
  createdByAgentId: row.created_by_agent_id,
  grantedTools: row.granted_tools,
  hasSecret: row.secret_sealed !== null,
  nextDueAt: row.next_due_at,
  cursor: stringMapOf(row.cursor),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
})

const toRun = (row: RunRow): TriggerRun => ({
  id: row.id,
  triggerId: row.trigger_id,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  status: row.status,
  event: objectOf(row.event),
  threadId: row.thread_id,
  message: row.message,
  error: row.error,
  dedupeKey: row.dedupe_key,
})

const COLUMNS = `id, owner_id, project_id, environment_id, agent_id, name, description, kind, config,
  message_template, target, thread_id, enabled, created_by_agent_id, granted_tools, secret_sealed, next_due_at, cursor,
  created_at, updated_at, archived_at`

const RUN_COLUMNS = 'id, trigger_id, started_at, finished_at, status, event, thread_id, message, error, dedupe_key'

const notFound = (): AppError =>
  new AppError('the trigger does not exist', { statusCode: 404, code: 'TRIGGER_NOT_FOUND' })

/**
 * Reads and writes `triggers` and `trigger_runs`.
 *
 * The secret lives here rather than in a table of its own: a webhook has exactly one, it is set when the trigger is
 * created or rotated, and the repository seals it on the way in so no caller ever touches a sealed value.
 */
export class TriggerRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema
  readonly #secrets: SecretBox

  constructor(pool: Pool, schema: PostgresSchema, secrets: SecretBox) {
    this.#pool = pool
    this.#schema = schema
    this.#secrets = secrets
  }

  /** The owner's live triggers, by project and then name: the sidebar's whole list in one read. */
  async list(ownerId: string): Promise<Trigger[]> {
    const rows = await this.#select<TriggerRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.triggers}
        WHERE owner_id = $1 AND archived_at IS NULL
        ORDER BY project_id NULLS FIRST, name`,
      [ownerId],
    )

    return rows.map(toTrigger)
  }

  async find(id: string): Promise<Trigger | undefined> {
    const rows = await this.#select<TriggerRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.triggers} WHERE id = $1`,
      [id],
    )

    return rows[0] === undefined ? undefined : toTrigger(rows[0])
  }

  async require(id: string): Promise<Trigger> {
    const trigger = await this.find(id)
    if (trigger === undefined) throw notFound()

    return trigger
  }

  async create(ownerId: string, input: TriggerInput): Promise<Trigger> {
    const rows = await this.#select<TriggerRow>(
      `INSERT INTO ${this.#schema.tables.triggers}
        (id, owner_id, project_id, environment_id, agent_id, name, description, kind, config, message_template, target,
          thread_id, enabled, created_by_agent_id, granted_tools, secret_sealed, next_due_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15::text[], $16, $17)
        RETURNING ${COLUMNS}`,
      [
        randomUUID(),
        ownerId,
        input.projectId ?? null,
        input.environmentId ?? null,
        input.agentId,
        input.name,
        input.description ?? '',
        input.kind,
        JSON.stringify(input.config ?? {}),
        input.messageTemplate,
        input.target ?? 'new',
        input.threadId ?? null,
        input.enabled ?? false,
        input.createdByAgentId ?? null,
        input.grantedTools === undefined || input.grantedTools === null ? null : [...input.grantedTools],
        input.secret === undefined ? null : this.#secrets.seal(input.secret),
        input.nextDueAt ?? null,
      ],
    )
    const row = rows[0]
    if (row === undefined) throw new Error('the trigger was not written')

    return toTrigger(row)
  }

  async update(id: string, patch: TriggerPatch): Promise<Trigger | undefined> {
    const assignments: string[] = []
    const values: Value[] = []
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }

    if (patch.name !== undefined) assign('name', patch.name)
    if (patch.description !== undefined) assign('description', patch.description)
    if (patch.kind !== undefined) assign('kind', patch.kind)
    if (patch.config !== undefined) assign('config', JSON.stringify(patch.config))
    if (patch.messageTemplate !== undefined) assign('message_template', patch.messageTemplate)
    if (patch.target !== undefined) assign('target', patch.target)
    if (patch.threadId !== undefined) assign('thread_id', patch.threadId)
    if (patch.projectId !== undefined) assign('project_id', patch.projectId)
    if (patch.environmentId !== undefined) assign('environment_id', patch.environmentId)
    if (patch.agentId !== undefined) assign('agent_id', patch.agentId)
    if (patch.enabled !== undefined) assign('enabled', patch.enabled)
    if (patch.nextDueAt !== undefined) assign('next_due_at', patch.nextDueAt)
    if (patch.secret !== undefined) assign('secret_sealed', this.#secrets.seal(patch.secret))
    if (assignments.length === 0) return this.find(id)

    values.push(id)
    const rows = await this.#select<TriggerRow>(
      `UPDATE ${this.#schema.tables.triggers} SET ${assignments.join(', ')}, updated_at = now()
        WHERE id = $${values.length} RETURNING ${COLUMNS}`,
      values,
    )

    return rows[0] === undefined ? undefined : toTrigger(rows[0])
  }

  /** Enabling or disabling a schedule is also what arms or disarms its next fire, so the two are written together. */
  async setEnabled(id: string, enabled: boolean, nextDueAt: Date | null): Promise<Trigger | undefined> {
    const rows = await this.#select<TriggerRow>(
      `UPDATE ${this.#schema.tables.triggers} SET enabled = $2, next_due_at = $3, updated_at = now()
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, enabled, nextDueAt],
    )

    return rows[0] === undefined ? undefined : toTrigger(rows[0])
  }

  async setCursor(id: string, cursor: TriggerConfig): Promise<void> {
    await this.#select(
      `UPDATE ${this.#schema.tables.triggers} SET cursor = $2::jsonb, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(cursor)],
    )
  }

  async archive(id: string): Promise<Trigger | undefined> {
    const rows = await this.#select<TriggerRow>(
      `UPDATE ${this.#schema.tables.triggers} SET archived_at = now(), enabled = false, next_due_at = NULL
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id],
    )

    return rows[0] === undefined ? undefined : toTrigger(rows[0])
  }

  /** What the ticker owes: enabled schedules and pollers whose next fire has come. */
  async due(now: Date, limit: number): Promise<Trigger[]> {
    const rows = await this.#select<TriggerRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.triggers}
        WHERE enabled AND archived_at IS NULL AND kind IN ('schedule', 'poll') AND next_due_at <= $1
        ORDER BY next_due_at LIMIT $2`,
      [now, limit],
    )

    return rows.map(toTrigger)
  }

  /**
   * Take one due row for this tick. The compare-and-set is the whole of "two instances cannot double-fire": only the
   * caller that replaces the value it read gets `true`, so a second tick finds the row already moved.
   */
  async claimDue(id: string, expectedDueAt: Date, nextDueAt: Date | null): Promise<boolean> {
    const rows = await this.#select<{ readonly id: string }>(
      `UPDATE ${this.#schema.tables.triggers} SET next_due_at = $3, updated_at = now()
        WHERE id = $1 AND next_due_at = $2 RETURNING id`,
      [id, expectedDueAt, nextDueAt],
    )

    return rows.length > 0
  }

  /**
   * Record a firing, or answer `undefined` when this trigger already has a run with that key. The unique index is the
   * guard, so a redelivered webhook or a reinstated release crosses this once and then never again.
   */
  async recordRun(input: TriggerRunInput): Promise<TriggerRun | undefined> {
    const rows = await this.#select<RunRow>(
      `INSERT INTO ${this.#schema.tables.triggerRuns}
        (id, trigger_id, status, event, message, thread_id, dedupe_key)
        VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
        ON CONFLICT (trigger_id, dedupe_key) DO NOTHING
        RETURNING ${RUN_COLUMNS}`,
      [
        randomUUID(),
        input.triggerId,
        input.status,
        JSON.stringify(input.event),
        input.message,
        input.threadId ?? null,
        input.dedupeKey,
      ],
    )
    const row = rows[0]

    return row === undefined ? undefined : toRun(row)
  }

  /** Move a run on, and give it the conversation it opened once there is one. */
  async finishRun(
    id: string,
    patch: {
      readonly status: TriggerRunStatus
      readonly threadId?: string | null | undefined
      readonly message?: string | undefined
      readonly error?: string | null | undefined
    },
  ): Promise<void> {
    const assignments: string[] = ['status = $2']
    const values: Value[] = [id, patch.status]
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }

    if (patch.threadId !== undefined) assign('thread_id', patch.threadId)
    if (patch.message !== undefined) assign('message', patch.message)
    if (patch.error !== undefined) assign('error', patch.error)
    // A run that ends in a terminal state records when it did; a run that moves to `running` has not ended.
    if (patch.status !== 'queued' && patch.status !== 'running') assignments.push('finished_at = now()')

    await this.#select(
      `UPDATE ${this.#schema.tables.triggerRuns} SET ${assignments.join(', ')} WHERE id = $1`,
      values,
    )
  }

  /** The newest runs of one trigger: the history the panel draws. */
  async runs(triggerId: string, limit = 20): Promise<TriggerRun[]> {
    const rows = await this.#select<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM ${this.#schema.tables.triggerRuns}
        WHERE trigger_id = $1 ORDER BY started_at DESC LIMIT $2`,
      [triggerId, limit],
    )

    return rows.map(toRun)
  }

  /** How many times a trigger fired since `since`, which is one of the two rate limits. */
  async runsSince(triggerId: string, since: Date): Promise<number> {
    const rows = await this.#select<{ readonly count: string }>(
      `SELECT count(*)::text AS count FROM ${this.#schema.tables.triggerRuns}
        WHERE trigger_id = $1 AND started_at >= $2`,
      [triggerId, since],
    )

    return Number(rows[0]?.count ?? '0')
  }

  /** The same for everything one owner's triggers fired, which is the other rate limit. */
  async ownerRunsSince(ownerId: string, since: Date): Promise<number> {
    const rows = await this.#select<{ readonly count: string }>(
      `SELECT count(*)::text AS count FROM ${this.#schema.tables.triggerRuns} r
        JOIN ${this.#schema.tables.triggers} t ON t.id = r.trigger_id
        WHERE t.owner_id = $1 AND r.started_at >= $2`,
      [ownerId, since],
    )

    return Number(rows[0]?.count ?? '0')
  }

  /** Whether this trigger already has a run in flight: one at a time, and a second firing is skipped, not queued. */
  async inFlight(triggerId: string): Promise<boolean> {
    const rows = await this.#select<{ readonly id: string }>(
      `SELECT id FROM ${this.#schema.tables.triggerRuns}
        WHERE trigger_id = $1 AND status IN ('queued', 'running') LIMIT 1`,
      [triggerId],
    )

    return rows.length > 0
  }

  /**
   * The runs a restart left unfinished. Their conversation may have been created and their message submitted before the
   * process died, so they are not retried: they are closed as `failed` with the reason, which is visible in the panel.
   */
  async unfinishedRuns(): Promise<TriggerRun[]> {
    const rows = await this.#select<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM ${this.#schema.tables.triggerRuns}
        WHERE status IN ('queued', 'running') ORDER BY started_at`,
    )

    return rows.map(toRun)
  }

  /** The webhook secret in the clear, for signature checking only. */
  async openSecret(id: string): Promise<string | undefined> {
    const rows = await this.#select<{ readonly secret_sealed: string | null }>(
      `SELECT secret_sealed FROM ${this.#schema.tables.triggers} WHERE id = $1`,
      [id],
    )
    const sealed = rows[0]?.secret_sealed

    return sealed === undefined || sealed === null ? undefined : this.#secrets.open(sealed)
  }

  async #select<Row extends QueryResultRow>(text: string, values: readonly Value[] = []): Promise<Row[]> {
    return withClient(this.#pool, (client) => rowsOf<Row>(client, text, values))
  }
}
