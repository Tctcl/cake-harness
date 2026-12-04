import { randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import { AppError } from '../errors.js'
import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/** What a project item can be. One table, one column, and `kind` is the filter — see the migration's note. */
export const ITEM_KINDS = ['goal', 'backlog', 'idea', 'note', 'release', 'test'] as const
export type ItemKind = (typeof ITEM_KINDS)[number]

/** Every status any kind may hold; the database check pairs each kind with its own subset. */
export const ITEM_STATUSES = ['open', 'active', 'done', 'dropped', 'ok', 'failing', 'shipped'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]

export const ITEM_TITLE_LIMIT = 200
export const ITEM_BODY_LIMIT = 8_000
export const ITEM_URL_LIMIT = 2_000
/** How many items one read returns: an overview list, not an export. */
export const ITEM_LIST_LIMIT = 200
/** How much of `metadata` is kept, as JSON text: a test row is a few counts and names. */
export const ITEM_METADATA_LIMIT = 8_000

/** The statuses a kind may hold, in the order a lane reads them. */
export const STATUSES_OF: Readonly<Record<ItemKind, readonly ItemStatus[]>> = {
  goal: ['open', 'active', 'done', 'dropped'],
  backlog: ['open', 'active', 'done', 'dropped'],
  idea: ['open', 'active', 'done', 'dropped'],
  note: ['open', 'active', 'done', 'dropped'],
  release: ['shipped'],
  test: ['ok', 'failing'],
}

/** Kinds that are finished when they leave `open`: a note is closed rather than completed, which reads the same. */
const CLOSED_STATUSES: ReadonlySet<ItemStatus> = new Set<ItemStatus>(['done', 'dropped', 'shipped'])

/**
 * The per-kind shapes this table carries in `metadata`. A release names the tag it shipped; a test row is the result of
 * one suite, replaced on every run because "latest results" is state and the run history is CI's.
 */
export type ItemMetadata = Readonly<Record<string, unknown>>

export interface ProjectItem {
  readonly id: string
  readonly projectId: string
  readonly areaId: string | null
  readonly kind: ItemKind
  readonly status: ItemStatus
  readonly title: string
  readonly body: string
  readonly threadId: string | null
  readonly externalUrl: string | null
  readonly metadata: ItemMetadata
  readonly createdByAgentId: string | null
  readonly createdAt: Date
  readonly updatedAt: Date
  readonly closedAt: Date | null
}

export interface ItemInput {
  readonly kind: ItemKind
  readonly title: string
  readonly status?: ItemStatus | undefined
  readonly body?: string | undefined
  readonly areaId?: string | null | undefined
  readonly threadId?: string | null | undefined
  readonly externalUrl?: string | null | undefined
  readonly metadata?: ItemMetadata | undefined
  readonly createdByAgentId?: string | null | undefined
}

export interface ItemPatch {
  readonly title?: string | undefined
  readonly status?: ItemStatus | undefined
  readonly body?: string | undefined
  readonly areaId?: string | null | undefined
  readonly threadId?: string | null | undefined
  readonly externalUrl?: string | null | undefined
  readonly metadata?: ItemMetadata | undefined
}

/** How a read is narrowed. Every field is optional; all of them together are one `AND`. */
export interface ItemFilter {
  readonly kind?: ItemKind | undefined
  readonly status?: ItemStatus | undefined
  /** A slug, because that is what a project names an area by in a tool argument. */
  readonly area?: string | undefined
  readonly limit?: number | undefined
}

/** What the overview and the reminder say about a project's state, read in one pass. */
export interface ProjectSummary {
  readonly goals: readonly string[]
  readonly backlog: number
  readonly failing: readonly string[]
  readonly lastRelease: string | null
}

interface ItemRow {
  readonly id: string
  readonly project_id: string
  readonly area_id: string | null
  readonly kind: ItemKind
  readonly status: ItemStatus
  readonly title: string
  readonly body: string
  readonly thread_id: string | null
  readonly external_url: string | null
  readonly metadata: ItemMetadata
  readonly created_by_agent_id: string | null
  readonly created_at: Date
  readonly updated_at: Date
  readonly closed_at: Date | null
}

const toItem = (row: ItemRow): ProjectItem => ({
  id: row.id,
  projectId: row.project_id,
  areaId: row.area_id,
  kind: row.kind,
  status: row.status,
  title: row.title,
  body: row.body,
  threadId: row.thread_id,
  externalUrl: row.external_url,
  metadata: row.metadata,
  createdByAgentId: row.created_by_agent_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  closedAt: row.closed_at,
})

const COLUMNS = `id, project_id, area_id, kind, status, title, body, thread_id, external_url, metadata,
  created_by_agent_id, created_at, updated_at, closed_at`

const invalidStatus = (kind: ItemKind, status: ItemStatus): AppError =>
  new AppError(`a ${kind} cannot be ${status}; it is one of ${STATUSES_OF[kind].join(', ')}`, {
    statusCode: 400,
    code: 'PROJECT_ITEM_STATUS_INVALID',
  })

const itemNotFound = (): AppError =>
  new AppError('the item does not exist', { statusCode: 404, code: 'PROJECT_ITEM_NOT_FOUND' })

/** Bounds the text a model writes into a row: a title is a line, a body is a paragraph block. */
const clip = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`

const metadataText = (metadata: ItemMetadata): string => JSON.stringify(metadata).slice(0, ITEM_METADATA_LIMIT)

/** Reads and writes `project_items` over the pool Cake's tables share. */
export class ProjectItemRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  async list(projectId: string, filter: ItemFilter = {}): Promise<ProjectItem[]> {
    const values: Value[] = [projectId]
    const where = ['project_id = $1']
    if (filter.kind !== undefined) {
      values.push(filter.kind)
      where.push(`kind = $${values.length}`)
    }
    if (filter.status !== undefined) {
      values.push(filter.status)
      where.push(`status = $${values.length}`)
    }
    if (filter.area !== undefined) {
      values.push(filter.area)
      where.push(`area_id IN (SELECT id FROM ${this.#schema.tables.projectAreas}
        WHERE project_id = $1 AND slug = $${values.length})`)
    }
    values.push(Math.min(Math.max(filter.limit ?? ITEM_LIST_LIMIT, 1), ITEM_LIST_LIMIT))
    // Newest first within a lane: the item a person just added is the one they are looking for.
    const text = `SELECT ${COLUMNS} FROM ${this.#schema.tables.projectItems}
      WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT $${values.length}`

    return (await this.#select<ItemRow>(text, values)).map(toItem)
  }

  async find(projectId: string, id: string): Promise<ProjectItem | undefined> {
    const rows = await this.#select<ItemRow>(
      `SELECT ${COLUMNS} FROM ${this.#schema.tables.projectItems} WHERE project_id = $1 AND id = $2`,
      [projectId, id],
    )

    return rows[0] === undefined ? undefined : toItem(rows[0])
  }

  async create(projectId: string, input: ItemInput): Promise<ProjectItem> {
    const kind = input.kind
    const status = input.status ?? defaultStatus(kind)
    if (!STATUSES_OF[kind].includes(status)) throw invalidStatus(kind, status)
    const rows = await this.#select<ItemRow>(
      `INSERT INTO ${this.#schema.tables.projectItems}
        (id, project_id, area_id, kind, status, title, body, thread_id, external_url, metadata, created_by_agent_id,
          closed_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12) RETURNING ${COLUMNS}`,
      [
        randomUUID(),
        projectId,
        input.areaId ?? null,
        kind,
        status,
        clip(input.title, ITEM_TITLE_LIMIT),
        clip(input.body ?? '', ITEM_BODY_LIMIT),
        input.threadId ?? null,
        input.externalUrl === undefined || input.externalUrl === null
          ? null
          : clip(input.externalUrl, ITEM_URL_LIMIT),
        metadataText(input.metadata ?? {}),
        input.createdByAgentId ?? null,
        CLOSED_STATUSES.has(status) ? new Date().toISOString() : null,
      ],
    )
    const row = rows[0]
    if (row === undefined) throw new Error('The item insert returned no row')

    return toItem(row)
  }

  async update(projectId: string, id: string, patch: ItemPatch): Promise<ProjectItem | undefined> {
    const existing = await this.find(projectId, id)
    if (existing === undefined) return undefined
    if (patch.status !== undefined && !STATUSES_OF[existing.kind].includes(patch.status)) {
      throw invalidStatus(existing.kind, patch.status)
    }

    const assignments: string[] = []
    const values: Value[] = []
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }

    if (patch.title !== undefined) assign('title', clip(patch.title, ITEM_TITLE_LIMIT))
    if (patch.body !== undefined) assign('body', clip(patch.body, ITEM_BODY_LIMIT))
    if (patch.areaId !== undefined) assign('area_id', patch.areaId)
    if (patch.threadId !== undefined) assign('thread_id', patch.threadId)
    if (patch.externalUrl !== undefined) {
      assign('external_url', patch.externalUrl === null ? null : clip(patch.externalUrl, ITEM_URL_LIMIT))
    }
    if (patch.metadata !== undefined) {
      values.push(metadataText(patch.metadata))
      assignments.push(`metadata = $${values.length}::jsonb`)
    }
    if (patch.status !== undefined) {
      assign('status', patch.status)
      values.push(CLOSED_STATUSES.has(patch.status) ? new Date().toISOString() : null)
      assignments.push(`closed_at = $${values.length}`)
    }
    if (assignments.length === 0) return existing

    values.push(projectId)
    const projectParameter = values.length
    values.push(id)
    const rows = await this.#select<ItemRow>(
      `UPDATE ${this.#schema.tables.projectItems} SET ${assignments.join(', ')}, updated_at = now()
        WHERE project_id = $${projectParameter} AND id = $${values.length} RETURNING ${COLUMNS}`,
      values,
    )

    return rows[0] === undefined ? undefined : toItem(rows[0])
  }

  async remove(projectId: string, id: string): Promise<boolean> {
    const rows = await this.#select<{ id: string }>(
      `DELETE FROM ${this.#schema.tables.projectItems} WHERE project_id = $1 AND id = $2 RETURNING id`,
      [projectId, id],
    )

    return rows.length > 0
  }

  /**
   * Record a run or a release. A test row is the state of one suite, so recording the same suite again replaces it
   * instead of appending a log nobody reads: run history is CI's, and `external_url` points at it.
   */
  async record(projectId: string, input: ItemInput): Promise<ProjectItem> {
    if (input.kind === 'test') {
      const existing = (await this.list(projectId, { kind: 'test' }))
        .find((item) => item.title === input.title)
      if (existing !== undefined) {
        return (await this.update(projectId, existing.id, {
          status: input.status ?? 'ok',
          body: input.body ?? '',
          ...(input.externalUrl === undefined ? {} : { externalUrl: input.externalUrl }),
          metadata: input.metadata ?? {},
          ...(input.areaId === undefined ? {} : { areaId: input.areaId }),
        })) ?? existing
      }
    }

    return this.create(projectId, input)
  }

  /** What the overview and the reminder say in one line: goals, backlog size, failing suites, the newest release. */
  async summary(projectId: string): Promise<ProjectSummary> {
    const [goals, backlog, failures, releases] = await Promise.all([
      this.list(projectId, { kind: 'goal' }),
      this.list(projectId, { kind: 'backlog', status: 'open' }),
      this.list(projectId, { kind: 'test', status: 'failing' }),
      this.list(projectId, { kind: 'release' }),
    ])

    const newest = releases[0]

    return {
      goals: goals.filter((item) => item.status === 'open' || item.status === 'active').slice(0, 3)
        .map((item) => item.title),
      backlog: backlog.length,
      failing: failures.slice(0, 3).map((item) => item.title),
      lastRelease: newest === undefined ? null : releaseLabel(newest),
    }
  }

  /** One project, refusing when the item is unknown: a tool answers the model, it does not return `undefined`. */
  async require(projectId: string, id: string): Promise<ProjectItem> {
    const item = await this.find(projectId, id)
    if (item === undefined) throw itemNotFound()

    return item
  }

  async #select<Row extends QueryResultRow>(text: string, values: readonly Value[]): Promise<Row[]> {
    return withClient(this.#pool, (client) => rowsOf<Row>(client, text, values))
  }
}

/** The status a kind starts in: work is open, a note is open, a test is only known once it has run. */
export const defaultStatus = (kind: ItemKind): ItemStatus => {
  switch (kind) {
    case 'test':
      return 'ok'
    case 'release':
      return 'shipped'
    case 'goal':
    case 'backlog':
    case 'idea':
    case 'note':
      return 'open'
  }
}

/** `v1.4.0 (2026-02-11)`: what a release is called in one line, from the tag it shipped and the day it closed. */
export const releaseLabel = (item: ProjectItem): string => {
  const tag = typeof item.metadata['tag'] === 'string' && item.metadata['tag'] !== ''
    ? item.metadata['tag']
    : item.title
  const at = item.closedAt ?? item.updatedAt
  const day = Number.isNaN(at.getTime()) ? null : at.toISOString().slice(0, 10)

  return day === null ? tag : `${tag} (${day})`
}
