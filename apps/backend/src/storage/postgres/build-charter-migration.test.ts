import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { BUILD_AGENT_INSTRUCTIONS, WORKSPACE_AGENT_NAME } from '../../agents/defaults.js'
import { createPool } from './db.js'
import { createSchema } from './index.js'
import { MIGRATIONS } from './schema.js'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('Build charter migration (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const created: string[] = []

  // Replays everything below 55 and then steps through 55, the way `workspace-removal-migration.test.ts` pays for its
  // own migration: the budget covers that replay rather than a slow setup.
  describe('Build charter migration', { timeout: 60_000 }, () => {
    it('gives the charter to a Build seeded without one, and leaves every edited agent alone', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      const { tables } = schema
      created.push(...Object.values(tables))
      const pool = createPool(url)
      const client = new Client({ connectionString: url })
      await client.connect()

      try {
        // An install that shipped everything before this branch: 55 is the only migration pending.
        await client.query(`CREATE TABLE ${tables.migrations} (
          version integer PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`)
        for (const entry of MIGRATIONS.filter((migration) => migration.version < 55)) {
          for (const statement of entry.statements(schema)) await client.query(statement)
          await client.query(`INSERT INTO ${tables.migrations} (version) VALUES ($1)`, [entry.version])
        }

        const owner = (await client.query<{ id: string }>(`SELECT id FROM ${tables.users} LIMIT 1`)).rows[0]?.id
        if (owner === undefined) throw new Error('the schema seeded no owner')
        const build = `SELECT id, instructions FROM ${tables.agents}
          WHERE owner_id = $1 AND project_id IS NULL AND kind = 'agent' AND name = $2`
        // Before this branch: the same row, seeded with no instructions at all.
        await client.query(
          `UPDATE ${tables.agents} SET instructions = '' WHERE project_id IS NULL AND name = $1`,
          [WORKSPACE_AGENT_NAME],
        )
        const mine = '11111111-1111-4111-8111-111111111111'
        await client.query(
          `INSERT INTO ${tables.agents} (id, owner_id, project_id, kind, name, description)
            VALUES ($1, $2, NULL, 'agent', 'Mine', '')`,
          [mine, owner],
        )
        expect((await client.query<{ instructions: string }>(build, [owner, WORKSPACE_AGENT_NAME])).rows[0]).toMatchObject(
          { instructions: '' },
        )

        const charter = MIGRATIONS.find(({ version }) => version === 55)
        if (charter === undefined) throw new Error('Migration 55 is missing')
        for (const statement of charter.statements(schema)) await client.query(statement)

        // Only the global Build whose column is empty: another global agent keeps what it had.
        expect((await client.query<{ instructions: string }>(build, [owner, WORKSPACE_AGENT_NAME])).rows[0]).toMatchObject(
          { instructions: BUILD_AGENT_INSTRUCTIONS },
        )
        const untouched = await client.query<{ instructions: string }>(
          `SELECT instructions FROM ${tables.agents} WHERE id = $1`,
          [mine],
        )
        expect(untouched.rows[0]?.instructions).toBe('')

        // An edited charter is a decision, not a gap: re-running the statement cannot take it back.
        const seeded = (await client.query<{ id: string }>(build, [owner, WORKSPACE_AGENT_NAME])).rows[0]?.id
        await client.query(`UPDATE ${tables.agents} SET instructions = 'Ours.' WHERE id = $1`, [seeded])
        for (const statement of charter.statements(schema)) await client.query(statement)
        expect((await client.query<{ instructions: string }>(build, [owner, WORKSPACE_AGENT_NAME])).rows[0]).toMatchObject(
          { instructions: 'Ours.' },
        )
      } finally {
        await client.end()
        await pool.end()
      }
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
  }, 60_000)
}
