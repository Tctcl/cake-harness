import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createPool } from '../storage/postgres/db.js'
import type { Pool } from 'pg'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { EnvironmentRepository } from './environment-repository.js'

const url = process.env['DATABASE_URL']
const IMAGE = 'cake-harness/dev-env:dev'
const RANGE = { first: 22_000, last: 22_002 } as const

if (url === undefined) {
  describe.skip('EnvironmentRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withRepository = async (
    use: (repository: EnvironmentRepository, ownerId: string, pool: Pool, schema: PostgresSchema) => Promise<void>,
  ): Promise<void> => {
    const prefix = `env${run}_${caseIndex++}_`
    const schema = createSchema(prefix)
    const pool = createPool(url, { max: 2 })
    created.push(...Object.values(schema.tables))
    await migrate(pool, schema)
    const ownerId = await ensureLocalUser(pool, schema)
    try {
      await use(new EnvironmentRepository(pool, schema, RANGE), ownerId, pool, schema)
    } finally {
      await pool.end()
    }
  }

  describe('EnvironmentRepository tooling', () => {
    it('persists desired packages with the environment', async () => {
      await withRepository(async (repository, ownerId) => {
        const created = await repository.create(ownerId, { name: 'Tools', image: IMAGE })
        expect(created.tooling).toEqual([])
        const tooling = [{ kind: 'apt', name: 'jq', version: 'latest' }] as const
        const updated = await repository.update(created.id, { tooling })

        expect(updated?.tooling).toEqual(tooling)
        await expect(repository.find(created.id)).resolves.toMatchObject({ tooling })
      })
    })
  })

  describe('EnvironmentRepository SSH ports', () => {
    it('allocates the lowest free port at creation, reuses a freed port, and keeps them unique', async () => {
      await withRepository(async (repository, ownerId) => {
        const first = await repository.create(ownerId, { name: 'First', image: IMAGE })
        const second = await repository.create(ownerId, { name: 'Second', image: IMAGE })
        expect(first.sshPort).toBe(22_000)
        expect(second.sshPort).toBe(22_001)

        await repository.remove(first.id)
        const third = await repository.create(ownerId, { name: 'Third', image: IMAGE })
        expect(third.sshPort).toBe(22_000)
        expect(new Set([second.sshPort, third.sshPort]).size).toBe(2)
      })
    })

    it('fails loudly when the configured range is exhausted', async () => {
      await withRepository(async (repository, ownerId) => {
        for (const name of ['One', 'Two', 'Three']) await repository.create(ownerId, { name, image: IMAGE })

        await expect(repository.create(ownerId, { name: 'Fourth', image: IMAGE })).rejects.toMatchObject({
          code: 'SSH_PORT_EXHAUSTED',
          statusCode: 503,
        })
      })
    })

    it('backfills existing rows once at startup', async () => {
      await withRepository(async (repository, ownerId, pool) => {
        const schema = createSchema(`env${run}_${caseIndex - 1}_`)
        await pool.query(
          `INSERT INTO ${schema.tables.environments} (id, owner_id, name, folder, image) VALUES
            ('00000000-0000-4000-8000-000000000010', $1, 'Old one', '/home/dev/workspace', $2),
            ('00000000-0000-4000-8000-000000000011', $1, 'Old two', '/home/dev/workspace', $2)`,
          [ownerId, IMAGE],
        )

        await expect(repository.ensureSshPorts()).resolves.toBe(2)
        await expect(repository.ensureSshPorts()).resolves.toBe(0)
        const ports = (await repository.list(ownerId)).map((environment) => environment.sshPort).sort()
        expect(ports).toEqual([22_000, 22_001])
      })
    })
  })

  describe('EnvironmentRepository projects', () => {
    it('records the folder and kind a new environment is created with', async () => {
      await withRepository(async (repository, ownerId) => {
        const created = await repository.create(ownerId, { name: 'Node', image: IMAGE, folder: '/srv/work' })

        expect(created).toMatchObject({ kind: 'docker-container', folder: '/srv/work' })
        await expect(repository.find(created.id)).resolves.toMatchObject({ folder: '/srv/work' })
      })
    })

    it('lists the projects that name an environment, and lets the database refuse their environment’s delete', async () => {
      await withRepository(async (repository, ownerId, pool, schema) => {
        const environment = await repository.create(ownerId, { name: 'Node', image: IMAGE })
        await pool.query(
          `INSERT INTO ${schema.tables.workspaces} (id, owner_id, name) VALUES ($1, $2, 'Platform')`,
          ['44444444-4444-4444-8444-444444444444', ownerId],
        )
        const workspaceId = '44444444-4444-4444-8444-444444444444'
        const insert = `INSERT INTO ${schema.tables.projects}
          (id, owner_id, workspace_id, environment_id, name, slug, folder)
          VALUES ($1, $2, $3, $4, $5, $5, $5)`
        await pool.query(insert, ['66666666-6666-4666-8666-666666666666', ownerId, workspaceId, environment.id, 'one'])
        await pool.query(insert, ['77777777-7777-4777-8777-777777777777', ownerId, workspaceId, environment.id, 'two'])
        const unrelated = await repository.create(ownerId, { name: 'Other', image: IMAGE })

        await expect(repository.projectsOf(environment.id)).resolves.toEqual([
          { id: '66666666-6666-4666-8666-666666666666', name: 'one' },
          { id: '77777777-7777-4777-8777-777777777777', name: 'two' },
        ])
        await expect(repository.projectsOf(unrelated.id)).resolves.toEqual([])
        // The route answers 409 first; the foreign key is the guard a bug in it cannot get past. Postgres 18 reports
        // ON DELETE RESTRICT as restrict_violation (23001); older majors said foreign_key_violation (23503).
        await expect(repository.remove(environment.id)).rejects.toMatchObject({ code: expect.stringMatching(/^23(001|503)$/) })
        await expect(repository.remove(unrelated.id)).resolves.toBe(true)
      })
    })
  })

  afterAll(async () => {
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created) await client.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
    } finally {
      await client.end()
    }
  })
}
