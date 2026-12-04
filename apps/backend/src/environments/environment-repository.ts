import { randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient, withTransaction } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { SshPortRange } from './ssh-ports.js'
import { DEFAULT_SSH_PORT_RANGE, reserveSshPort } from './ssh-ports.js'

/** The kinds of place a conversation can run in. Only the container Cake provisions exists yet (#124 adds hosts). */
export const ENVIRONMENT_KINDS = ['docker-container'] as const
export type EnvironmentKind = (typeof ENVIRONMENT_KINDS)[number]

/** The folder every environment starts with: where the workspace image puts the person's work. */
export const DEFAULT_ENVIRONMENT_FOLDER = '/home/dev/workspace'

/**
 * One environment: the place a conversation runs in, named and addressed on its own rather than as a property of a
 * workspace. `containerId` is what Docker called it when it was started, and stays `null` until then; `folder` is the
 * working root a project's folder and a conversation's cwd are resolved against.
 */
export type ToolKind = 'apt' | 'npm'

export interface DesiredTool {
  readonly kind: ToolKind
  readonly name: string
  /** An exact package version, or `latest` to follow the configured package source. */
  readonly version: string
}

export interface DevEnvironment {
  readonly id: string
  readonly name: string
  readonly kind: EnvironmentKind
  /** The working root on that place; a conversation's cwd is resolved inside it. */
  readonly folder: string
  readonly image: string
  readonly tooling: readonly DesiredTool[]
  readonly containerId: string | null
  /** The stable host port published as this container's SSH endpoint. */
  readonly sshPort: number
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface EnvironmentInput {
  readonly name: string
  /** The image Cake publishes for this environment; Cake's own, never an arbitrary registry tag. */
  readonly image: string
  readonly folder?: string | undefined
}

export type EnvironmentPatch = Partial<EnvironmentInput & { readonly tooling: readonly DesiredTool[] }>

/** One project that names this environment: the list shows them, and a delete is refused while one does. */
export interface EnvironmentProject {
  readonly id: string
  readonly name: string
}

interface EnvironmentRow {
  readonly id: string
  readonly name: string
  readonly kind: EnvironmentKind
  readonly folder: string
  readonly image: string
  readonly tooling: DesiredTool[]
  readonly container_id: string | null
  readonly ssh_port: number
  readonly created_at: Date
  readonly updated_at: Date
}

const toEnvironment = (row: EnvironmentRow): DevEnvironment => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  folder: row.folder,
  image: row.image,
  tooling: row.tooling,
  containerId: row.container_id,
  sshPort: row.ssh_port,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const COLUMNS = `id, name, kind, folder, image, tooling, container_id, ssh_port, created_at, updated_at`

/** One stored report: the document as the container sent it, and the instant the container said it was produced. */
export interface ReportedState {
  readonly state: unknown
  readonly reportedAt: Date
}

interface ReportedStateRow {
  readonly reported_state: unknown
  readonly reported_at: Date
}

/**
 * Reads and writes `environments`. Nothing links to it: a project names one and a conversation may, and both are columns
 * rather than link tables, because a place is a choice of the thing that runs there.
 */
export class EnvironmentRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema
  readonly #sshPortRange: SshPortRange
  readonly #sql: {
    readonly remove: string
    readonly projectsOf: string
  }

  constructor(pool: Pool, schema: PostgresSchema, sshPortRange: SshPortRange = DEFAULT_SSH_PORT_RANGE) {
    this.#pool = pool
    this.#schema = schema
    this.#sshPortRange = sshPortRange

    const { tables } = schema
    this.#sql = {
      remove: `DELETE FROM ${tables.environments} WHERE id = $1`,
      projectsOf: `SELECT id, name FROM ${tables.projects} WHERE environment_id = $1 ORDER BY name`,
    }
  }

  /** Environments of `ownerId`, most recently changed first. */
  async list(ownerId: string): Promise<DevEnvironment[]> {
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.environments}
      WHERE owner_id = $1 ORDER BY updated_at DESC`

    return (await this.#select(text, [ownerId])).map(toEnvironment)
  }

  async find(id: string): Promise<DevEnvironment | undefined> {
    return this.#one(`SELECT ${COLUMNS} FROM ${this.#schema.tables.environments} WHERE id = $1`, [id])
  }

  async create(ownerId: string, input: EnvironmentInput): Promise<DevEnvironment> {
    return withTransaction(this.#pool, async (client) => {
      const sshPort = await reserveSshPort(client, this.#schema, this.#sshPortRange)
      const text = `INSERT INTO ${this.#schema.tables.environments} (id, owner_id, name, folder, image, ssh_port)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`
      const rows = await rowsOf<EnvironmentRow>(client, text, [
        randomUUID(),
        ownerId,
        input.name,
        input.folder ?? DEFAULT_ENVIRONMENT_FOLDER,
        input.image,
        sshPort,
      ])
      const row = rows[0]
      if (row === undefined) throw new Error('The environment insert returned no row')

      return toEnvironment(row)
    })
  }

  /** Backfill rows created before SSH ports existed; a later boot finds no nulls and writes nothing. */
  async ensureSshPorts(): Promise<number> {
    return withTransaction(this.#pool, async (client) => {
      const missing = await rowsOf<{ readonly id: string }>(
        client,
        `SELECT id FROM ${this.#schema.tables.environments} WHERE ssh_port IS NULL ORDER BY created_at, id`,
      )
      for (const row of missing) {
        const sshPort = await reserveSshPort(client, this.#schema, this.#sshPortRange)
        await client.query(
          `UPDATE ${this.#schema.tables.environments} SET ssh_port = $1 WHERE id = $2`,
          [sshPort, row.id],
        )
      }

      return missing.length
    })
  }

  /** Answer `undefined` when the id is unknown. */
  async update(id: string, patch: EnvironmentPatch): Promise<DevEnvironment | undefined> {
    const assignments: string[] = []
    const values: Value[] = []
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }

    if (patch.name !== undefined) assign('name', patch.name)
    if (patch.folder !== undefined) assign('folder', patch.folder)
    if (patch.image !== undefined) assign('image', patch.image)
    if (patch.tooling !== undefined) assign('tooling', JSON.stringify(patch.tooling))
    if (assignments.length === 0) return this.find(id)

    values.push(id)
    const text = `UPDATE ${this.#schema.tables.environments} SET ${assignments.join(', ')}, updated_at = now()
      WHERE id = $${values.length} RETURNING ${COLUMNS}`

    return this.#one(text, values)
  }

  /** Record which container this environment runs as, or clear it once the container is gone. */
  async setContainer(id: string, containerId: string | null): Promise<DevEnvironment | undefined> {
    const text = `UPDATE ${this.#schema.tables.environments}
      SET container_id = $2, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`

    return this.#one(text, [id, containerId])
  }

  /**
   * Store what the environment reported about itself. `updated_at` is deliberately untouched: a report is the container
   * talking, not the user changing something, and the list orders by what the user changed.
   */
  async recordState(id: string, state: unknown): Promise<boolean> {
    const text = `UPDATE ${this.#schema.tables.environments}
      SET reported_state = $2, reported_at = now() WHERE id = $1`
    const result = await withClient(this.#pool, (client) =>
      client.query(text, [id, JSON.stringify(state)]),
    )

    return (result.rowCount ?? 0) > 0
  }

  /** The last report, or `undefined` when the environment is unknown or has never reported. */
  async reportedState(id: string): Promise<ReportedState | undefined> {
    const text = `SELECT reported_state, reported_at FROM ${this.#schema.tables.environments}
      WHERE id = $1 AND reported_state IS NOT NULL`
    const rows = await this.#select<ReportedStateRow>(text, [id])
    const row = rows[0]
    if (row === undefined || row.reported_at === null) return undefined

    return { state: row.reported_state, reportedAt: row.reported_at }
  }

  /** Answer `false` when the id is unknown; a project that names the row makes the database refuse the delete. */
  async remove(id: string): Promise<boolean> {
    const result = await withClient(this.#pool, (client) => client.query(this.#sql.remove, [id]))

    return (result.rowCount ?? 0) > 0
  }

  /**
   * The projects that name this environment, by name. Two projects may share one: they are folders inside the same
   * container, so they see each other's files, and a delete that left them behind would strand both.
   */
  async projectsOf(environmentId: string): Promise<EnvironmentProject[]> {
    return this.#select<EnvironmentProject>(this.#sql.projectsOf, [environmentId])
  }

  async #one(text: string, values: readonly Value[]): Promise<DevEnvironment | undefined> {
    const rows = await this.#select(text, values)

    return rows[0] === undefined ? undefined : toEnvironment(rows[0])
  }

  async #select<R extends QueryResultRow = EnvironmentRow>(text: string, values: readonly Value[]): Promise<R[]> {
    return withClient(this.#pool, (client) => rowsOf<R>(client, text, values))
  }
}
