import { randomUUID } from 'node:crypto'

import type { Pool, QueryResultRow } from 'pg'

import { AppError } from '../errors.js'
import type { Value } from '../storage/postgres/db.js'
import { rowsOf, withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { slugify } from './folder.js'

/** How long a project name may be: a heading in a list, not a paragraph. */
export const PROJECT_NAME_LIMIT = 120
export const AREA_NAME_LIMIT = 60

/**
 * What a conversation is about: one git repository inside its workspace's container, and the state tracked against it.
 * `folder` is relative to the environment's workspace root; `defaultBranch` is what a worktree delegation branches from
 * and what the UI names.
 */
export interface Project {
  readonly id: string
  readonly workspaceId: string
  /** The place its conversations run in, or `null` when it names none: readable, but with environment-free tools only. */
  readonly environmentId: string | null
  readonly name: string
  readonly slug: string
  readonly folder: string
  readonly remoteUrl: string | null
  readonly defaultBranch: string
  /** The credential a clone used, when it named one; `null` means the owner's latest GitHub token. */
  readonly credentialId: string | null
  readonly archivedAt: Date | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

/** A labelled subtree of one project: `path` is relative to the project folder. */
export interface ProjectArea {
  readonly id: string
  readonly projectId: string
  readonly name: string
  readonly slug: string
  readonly path: string
  readonly createdAt: Date
}

export interface ProjectInput {
  readonly name: string
  /** The environment to create and address the project in. A project without one cannot be provisioned. */
  readonly environmentId?: string | null | undefined
  /** The folder name; derived from the name when it is absent. Unique per workspace. */
  readonly slug?: string | undefined
  readonly remoteUrl?: string | undefined
  readonly defaultBranch?: string | undefined
  readonly credentialId?: string | null | undefined
}

export type ProjectPatch = Partial<Omit<ProjectInput, 'slug'>>

export interface AreaInput {
  readonly name: string
  readonly slug?: string | undefined
  readonly path?: string | undefined
}

interface ProjectRow {
  readonly id: string
  readonly workspace_id: string
  readonly environment_id: string | null
  readonly name: string
  readonly slug: string
  readonly folder: string
  readonly remote_url: string | null
  readonly default_branch: string
  readonly credential_id: string | null
  readonly archived_at: Date | null
  readonly created_at: Date
  readonly updated_at: Date
}

interface AreaRow {
  readonly id: string
  readonly project_id: string
  readonly name: string
  readonly slug: string
  readonly path: string
  readonly created_at: Date
}

const toProject = (row: ProjectRow): Project => ({
  id: row.id,
  workspaceId: row.workspace_id,
  environmentId: row.environment_id,
  name: row.name,
  slug: row.slug,
  folder: row.folder,
  remoteUrl: row.remote_url,
  defaultBranch: row.default_branch,
  credentialId: row.credential_id,
  archivedAt: row.archived_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const toArea = (row: AreaRow): ProjectArea => ({
  id: row.id,
  projectId: row.project_id,
  name: row.name,
  slug: row.slug,
  path: row.path,
  createdAt: row.created_at,
})

const PROJECT_COLUMNS = `id, workspace_id, environment_id, name, slug, folder, remote_url, default_branch,
  credential_id, archived_at, created_at, updated_at`
const AREA_COLUMNS = 'id, project_id, name, slug, path, created_at'

const notFound = (): AppError =>
  new AppError('the project does not exist', { statusCode: 404, code: 'PROJECT_NOT_FOUND' })

const areaNotFound = (): AppError =>
  new AppError('the area does not exist', { statusCode: 404, code: 'PROJECT_AREA_NOT_FOUND' })

/** A slug is a folder name and a tool argument, so a duplicate is refused with the one that already holds it. */
const taken = (slug: string): AppError =>
  new AppError(`this workspace already has a project in "${slug}"`, {
    statusCode: 409,
    code: 'PROJECT_SLUG_TAKEN',
  })

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'

/** Reads and writes `projects` and `project_areas` over the pool Cake's tables share. */
export class ProjectRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  /** The live projects of one workspace, by name; the archived ones when `archived` asks. */
  async list(workspaceId: string, options: { archived?: boolean | undefined } = {}): Promise<Project[]> {
    const visible = options.archived === true ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'
    const text = `SELECT ${PROJECT_COLUMNS} FROM ${this.#schema.tables.projects}
      WHERE workspace_id = $1 AND ${visible} ORDER BY name`

    return (await this.#select<ProjectRow>(text, [workspaceId])).map(toProject)
  }

  async find(id: string): Promise<Project | undefined> {
    const rows = await this.#select<ProjectRow>(
      `SELECT ${PROJECT_COLUMNS} FROM ${this.#schema.tables.projects} WHERE id = $1`,
      [id],
    )

    return rows[0] === undefined ? undefined : toProject(rows[0])
  }

  /** One project by its folder, which is how a path on disk names one back. */
  async findByFolder(workspaceId: string, folder: string): Promise<Project | undefined> {
    const rows = await this.#select<ProjectRow>(
      `SELECT ${PROJECT_COLUMNS} FROM ${this.#schema.tables.projects}
        WHERE workspace_id = $1 AND folder = $2 AND archived_at IS NULL`,
      [workspaceId, folder],
    )

    return rows[0] === undefined ? undefined : toProject(rows[0])
  }

  /**
   * Record a project. The folder is the slug: one naming rule, so a user who names a project `chord-postgres` finds it
   * in `/home/dev/workspace/chord-postgres` without a second setting to keep in step.
   */
  async create(workspaceId: string, ownerId: string, input: ProjectInput): Promise<Project> {
    const slug = slugify(input.slug ?? input.name)
    const text = `INSERT INTO ${this.#schema.tables.projects}
      (id, owner_id, workspace_id, environment_id, name, slug, folder, remote_url, default_branch, credential_id)
      VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9) RETURNING ${PROJECT_COLUMNS}`
    try {
      const rows = await this.#select<ProjectRow>(text, [
        randomUUID(),
        ownerId,
        workspaceId,
        input.environmentId ?? null,
        input.name,
        slug,
        input.remoteUrl ?? null,
        input.defaultBranch ?? 'main',
        input.credentialId ?? null,
      ])
      const row = rows[0]
      if (row === undefined) throw new Error('The project insert returned no row')

      return toProject(row)
    } catch (error) {
      if (isUniqueViolation(error)) throw taken(slug)

      throw error
    }
  }

  /** Rename, re-point or re-branch a project; the folder stays put, because the clone on disk already lives there. */
  async update(id: string, patch: ProjectPatch): Promise<Project | undefined> {
    const assignments: string[] = []
    const values: Value[] = []
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }

    if (patch.name !== undefined) assign('name', patch.name)
    if (patch.environmentId !== undefined) assign('environment_id', patch.environmentId)
    if (patch.remoteUrl !== undefined) assign('remote_url', patch.remoteUrl)
    if (patch.defaultBranch !== undefined) assign('default_branch', patch.defaultBranch)
    if (patch.credentialId !== undefined) assign('credential_id', patch.credentialId)
    if (assignments.length === 0) return this.find(id)

    values.push(id)
    const rows = await this.#select<ProjectRow>(
      `UPDATE ${this.#schema.tables.projects} SET ${assignments.join(', ')}, updated_at = now()
        WHERE id = $${values.length} RETURNING ${PROJECT_COLUMNS}`,
      values,
    )

    return rows[0] === undefined ? undefined : toProject(rows[0])
  }

  /** Archiving hides a project and keeps its folder and items; the conversations in it stay where they are. */
  async archive(id: string): Promise<Project | undefined> {
    return this.#settled(id, 'archived_at = now()')
  }

  async restore(id: string): Promise<Project | undefined> {
    return this.#settled(id, 'archived_at = NULL')
  }

  /** Areas of one project, by name. */
  async areas(projectId: string): Promise<ProjectArea[]> {
    const text = `SELECT ${AREA_COLUMNS} FROM ${this.#schema.tables.projectAreas}
      WHERE project_id = $1 ORDER BY name`

    return (await this.#select<AreaRow>(text, [projectId])).map(toArea)
  }

  /** Every area of every live project of one workspace, keyed by project: the overview needs them all in one pass. */
  async areasOfWorkspace(workspaceId: string): Promise<Map<string, ProjectArea[]>> {
    const text = `SELECT a.id, a.project_id, a.name, a.slug, a.path, a.created_at
      FROM ${this.#schema.tables.projectAreas} a
      JOIN ${this.#schema.tables.projects} p ON p.id = a.project_id
      WHERE p.workspace_id = $1 AND p.archived_at IS NULL ORDER BY a.name`
    const byProject = new Map<string, ProjectArea[]>()
    for (const row of await this.#select<AreaRow>(text, [workspaceId])) {
      const area = toArea(row)
      const list = byProject.get(area.projectId) ?? []
      list.push(area)
      byProject.set(area.projectId, list)
    }

    return byProject
  }

  async findArea(id: string): Promise<ProjectArea | undefined> {
    const rows = await this.#select<AreaRow>(
      `SELECT ${AREA_COLUMNS} FROM ${this.#schema.tables.projectAreas} WHERE id = $1`,
      [id],
    )

    return rows[0] === undefined ? undefined : toArea(rows[0])
  }

  /** The area a conversation names, when it names one; `undefined` for a project-less or area-less conversation. */
  async areaOf(areaId: string | null): Promise<ProjectArea | undefined> {
    return areaId === null ? undefined : this.findArea(areaId)
  }

  async createArea(projectId: string, input: AreaInput): Promise<ProjectArea> {
    const slug = slugify(input.slug ?? input.name)
    try {
      const rows = await this.#select<AreaRow>(
        `INSERT INTO ${this.#schema.tables.projectAreas} (id, project_id, name, slug, path)
          VALUES ($1, $2, $3, $4, $5) RETURNING ${AREA_COLUMNS}`,
        [randomUUID(), projectId, input.name, slug, normalisePath(input.path ?? '')],
      )
      const row = rows[0]
      if (row === undefined) throw new Error('The area insert returned no row')

      return toArea(row)
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(`this project already has an area named "${slug}"`, {
          statusCode: 409,
          code: 'PROJECT_AREA_SLUG_TAKEN',
        })
      }

      throw error
    }
  }

  /** Move or rename an area. The path is the one column a person edits when the repository is reorganised. */
  async updateArea(id: string, patch: Partial<AreaInput>): Promise<ProjectArea | undefined> {
    const assignments: string[] = []
    const values: Value[] = []
    const assign = (column: string, value: Value): void => {
      values.push(value)
      assignments.push(`${column} = $${values.length}`)
    }

    if (patch.name !== undefined) assign('name', patch.name)
    if (patch.slug !== undefined) assign('slug', slugify(patch.slug))
    if (patch.path !== undefined) assign('path', normalisePath(patch.path))
    if (assignments.length === 0) return this.findArea(id)

    values.push(id)
    const rows = await this.#select<AreaRow>(
      `UPDATE ${this.#schema.tables.projectAreas} SET ${assignments.join(', ')}
        WHERE id = $${values.length} RETURNING ${AREA_COLUMNS}`,
      values,
    )

    return rows[0] === undefined ? undefined : toArea(rows[0])
  }

  async removeArea(id: string): Promise<AreaRow['id'] | undefined> {
    const rows = await this.#select<{ id: string }>(
      `DELETE FROM ${this.#schema.tables.projectAreas} WHERE id = $1 RETURNING id`,
      [id],
    )

    return rows[0]?.id
  }

  /** One project, refusing when the id is unknown: the routes and the tools both want the row, not `undefined`. */
  async require(id: string): Promise<Project> {
    const project = await this.find(id)
    if (project === undefined) throw notFound()

    return project
  }

  /** One area of one project, so a tool that was handed an id cannot reach another project's area. */
  async requireArea(projectId: string, id: string): Promise<ProjectArea> {
    const area = await this.findArea(id)
    if (area === undefined || area.projectId !== projectId) throw areaNotFound()

    return area
  }

  async #settled(id: string, assignment: string): Promise<Project | undefined> {
    const rows = await this.#select<ProjectRow>(
      `UPDATE ${this.#schema.tables.projects} SET ${assignment}, updated_at = now()
        WHERE id = $1 RETURNING ${PROJECT_COLUMNS}`,
      [id],
    )

    return rows[0] === undefined ? this.find(id) : toProject(rows[0])
  }

  async #select<Row extends QueryResultRow>(text: string, values: readonly Value[]): Promise<Row[]> {
    return withClient(this.#pool, (client) => rowsOf<Row>(client, text, values))
  }
}

/** An area path is relative to the project folder and never starts with one: `apps/backend`, not `/apps/backend`. */
const normalisePath = (path: string): string => path.trim().replace(/^\.?\/+/, '').replace(/\/+$/, '')
