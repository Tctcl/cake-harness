import { afterAll, describe, expect, it } from 'vitest'

import { openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import { ProjectItemRepository } from './item-repository.js'
import { ProjectRepository } from './project-repository.js'

/**
 * Runs against a real server like the workspace suite: `DATABASE_URL` must point at a disposable database, and each case
 * gets its own table prefix. Without the variable the file reports nothing instead of failing.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('ProjectRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const databases: { close(): Promise<void> }[] = []

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.close()))
  })

  const withProjects = async (
    use: (
      projects: ProjectRepository,
      items: ProjectItemRepository,
      workspaceId: string,
      ownerId: string,
    ) => Promise<void>,
  ): Promise<void> => {
    const prefix = `p${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    databases.push(database)
    const ownerId = await ensureLocalUser(database.pool, database.schema)
    const workspaces = new WorkspaceRepository(database.pool, database.schema)
    const workspace = await workspaces.create(ownerId, { name: 'Platform', description: '', allowAll: true }, 'image')
    await use(
      new ProjectRepository(database.pool, database.schema),
      new ProjectItemRepository(database.pool, database.schema),
      workspace.id,
      ownerId,
    )
  }

  describe('ProjectRepository', () => {
    it('records a project whose folder is its slug, and lists it by workspace', async () => {
      await withProjects(async (projects, _items, workspaceId, ownerId) => {
        const created = await projects.create(workspaceId, ownerId, {
          name: 'Chord Postgres',
          remoteUrl: 'https://github.com/Tctcl/chord-postgres.git',
        })

        expect(created).toMatchObject({
          name: 'Chord Postgres',
          slug: 'chord-postgres',
          folder: 'chord-postgres',
          defaultBranch: 'main',
          archivedAt: null,
        })
        await expect(projects.list(workspaceId)).resolves.toHaveLength(1)
        await expect(projects.findByFolder(workspaceId, 'chord-postgres')).resolves.toMatchObject({ id: created.id })
      })
    })

    it('refuses a second project in the same folder of one workspace', async () => {
      await withProjects(async (projects, _items, workspaceId, ownerId) => {
        await projects.create(workspaceId, ownerId, { name: 'chord-postgres' })

        await expect(projects.create(workspaceId, ownerId, { name: 'chord-postgres' }))
          .rejects.toMatchObject({ code: 'PROJECT_SLUG_TAKEN' })
      })
    })

    it('archives and restores a project without touching its folder', async () => {
      await withProjects(async (projects, _items, workspaceId, ownerId) => {
        const created = await projects.create(workspaceId, ownerId, { name: 'api' })

        await expect(projects.archive(created.id)).resolves.toMatchObject({ folder: 'api' })
        await expect(projects.list(workspaceId)).resolves.toEqual([])
        await expect(projects.list(workspaceId, { archived: true })).resolves.toHaveLength(1)
        await expect(projects.restore(created.id)).resolves.toMatchObject({ archivedAt: null })
      })
    })

    it('keeps areas unique per project by slug, and lets two projects share one', async () => {
      await withProjects(async (projects, _items, workspaceId, ownerId) => {
        const first = await projects.create(workspaceId, ownerId, { name: 'first' })
        const second = await projects.create(workspaceId, ownerId, { name: 'second' })

        const area = await projects.createArea(first.id, { name: 'apps/backend', path: 'apps/backend' })
        expect(area).toMatchObject({ slug: 'apps-backend', path: 'apps/backend' })
        await expect(projects.createArea(first.id, { name: 'apps/backend' }))
          .rejects.toMatchObject({ code: 'PROJECT_AREA_SLUG_TAKEN' })
        await expect(projects.createArea(second.id, { name: 'apps/backend' })).resolves.toMatchObject({
          projectId: second.id,
        })
        await expect(projects.areas(first.id)).resolves.toHaveLength(1)
        await expect(projects.areasOfWorkspace(workspaceId)).resolves.toEqual(
          new Map([
            [first.id, [expect.objectContaining({ slug: 'apps-backend' })]],
            [second.id, [expect.objectContaining({ slug: 'apps-backend' })]],
          ]),
        )
      })
    })

    it('refuses an area of another project, so a tool cannot reach across', async () => {
      await withProjects(async (projects, _items, workspaceId, ownerId) => {
        const first = await projects.create(workspaceId, ownerId, { name: 'first' })
        const second = await projects.create(workspaceId, ownerId, { name: 'second' })
        const area = await projects.createArea(first.id, { name: 'backend' })

        await expect(projects.requireArea(second.id, area.id)).rejects.toMatchObject({ code: 'PROJECT_AREA_NOT_FOUND' })
      })
    })
  })

  describe('ProjectItemRepository', () => {
    it('filters by kind, status and area, and refuses a status the kind does not have', async () => {
      await withProjects(async (projects, items, workspaceId, ownerId) => {
        const project = await projects.create(workspaceId, ownerId, { name: 'chord-postgres' })
        const area = await projects.createArea(project.id, { name: 'backend', path: 'apps/backend' })
        await items.create(project.id, { kind: 'backlog', title: 'One', areaId: area.id })
        await items.create(project.id, { kind: 'backlog', title: 'Two', status: 'done' })
        await items.create(project.id, { kind: 'idea', title: 'Three' })

        await expect(items.list(project.id, { kind: 'backlog' })).resolves.toHaveLength(2)
        await expect(items.list(project.id, { kind: 'backlog', status: 'open' })).resolves.toHaveLength(1)
        await expect(items.list(project.id, { area: 'backend' })).resolves.toHaveLength(1)
        // A status is checked against the kind it is written for, which a read never has to: a mismatch cannot be stored.
        await expect(items.create(project.id, { kind: 'test', title: 'kv', status: 'open' }))
          .rejects.toMatchObject({ code: 'PROJECT_ITEM_STATUS_INVALID' })
      })
    })

    it('replaces the result of a suite instead of appending a second row', async () => {
      await withProjects(async (projects, items, workspaceId, ownerId) => {
        const project = await projects.create(workspaceId, ownerId, { name: 'chord-postgres' })
        const failing = await items.record(project.id, {
          kind: 'test',
          title: 'kv cache',
          status: 'failing',
          metadata: { failed: 2 },
        })
        const passing = await items.record(project.id, {
          kind: 'test',
          title: 'kv cache',
          status: 'ok',
          metadata: { failed: 0 },
        })

        expect(passing.id).toBe(failing.id)
        const rows = await items.list(project.id, { kind: 'test' })
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ status: 'ok', metadata: { failed: 0 } })
      })
    })

    it('closes an item when its status says so, and summarises a project in one read', async () => {
      await withProjects(async (projects, items, workspaceId, ownerId) => {
        const project = await projects.create(workspaceId, ownerId, { name: 'chord-postgres' })
        const goal = await items.create(project.id, { kind: 'goal', title: 'Ship 0.2' })
        await items.create(project.id, { kind: 'backlog', title: 'Fix the KV cache path' })
        await items.create(project.id, { kind: 'test', title: 'kv cache', status: 'failing' })
        await items.create(project.id, { kind: 'release', title: '0.1.0', metadata: { tag: 'v0.1.0' } })

        const closed = await items.update(project.id, goal.id, { status: 'done' })
        expect(closed?.closedAt).toBeInstanceOf(Date)

        await expect(items.summary(project.id)).resolves.toMatchObject({
          goals: [],
          backlog: 1,
          failing: ['kv cache'],
        })
        const summary = await items.summary(project.id)
        expect(summary.lastRelease).toMatch(/^v0\.1\.0 \(\d{4}-\d{2}-\d{2}\)$/)
      })
    })
  })
}
