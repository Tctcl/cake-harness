import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from './index.js'
import { CURRENT_SCHEMA_VERSION, LEGACY_DEFAULT_SYSTEM_PROMPT, MIGRATIONS } from './schema.js'
import {
  DEFAULT_WORKSPACE_DESCRIPTION,
  LEGACY_DEFAULT_WORKSPACE_DESCRIPTION,
} from '../../workspaces/defaults.js'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('Postgres migrations (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const created: string[] = []

  describe('Postgres migrations', () => {
    it('applies every migration and drops the prompt catalog, grant tables and the old durable log', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const database = await openCakeDatabase(url, { prefix })
      const schema = createSchema(prefix)
      created.push(...Object.values(schema.tables))
      try {
        expect(CURRENT_SCHEMA_VERSION).toBe(34)
        const versions = await database.pool.query<{ version: number }>(
          `SELECT version FROM ${schema.tables.migrations} ORDER BY version`,
        )
        expect(versions.rows.at(-1)?.version).toBe(34)

        for (const table of [schema.tables.prompts, schema.tables.workspacePrompts, schema.tables.agentPrompts]) {
          const result = await database.pool.query<{ table_name: string | null }>(
            'SELECT to_regclass($1) AS table_name',
            [table],
          )
          expect(result.rows[0]?.table_name).toBeNull()
        }
        // The log moved to a Postgres schema of its own; nothing of the old layout may survive in this one.
        for (const name of [
          'metadata',
          'record_ids',
          'conversations',
          'entries',
          'tasks',
          'submissions',
          'documents',
          'document_revisions',
        ]) {
          const result = await database.pool.query<{ table_name: string | null }>(
            'SELECT to_regclass($1) AS table_name',
            [`${prefix}durable_${name}`],
          )
          expect(result.rows[0]?.table_name).toBeNull()
        }
        // And the tables Cake still keeps are there.
        const present = await database.pool.query<{ table_name: string | null }>(
          'SELECT to_regclass($1) AS table_name',
          [schema.tables.chatThreads],
        )
        expect(present.rows[0]?.table_name).not.toBeNull()
        // The pinned block's table arrives with migration 30.
        const pinned = await database.pool.query<{ table_name: string | null }>(
          'SELECT to_regclass($1) AS table_name',
          [schema.tables.conversationState],
        )
        expect(pinned.rows[0]?.table_name).not.toBeNull()
        // The task list arrives with migration 31, and a delegation may name one of its items.
        const todoTable = await database.pool.query<{ table_name: string | null }>(
          'SELECT to_regclass($1) AS table_name',
          [schema.tables.conversationTodoItems],
        )
        expect(todoTable.rows[0]?.table_name).not.toBeNull()
        const todoColumn = await database.pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
            WHERE table_name = $1 AND column_name = 'todo_item_id'`,
          [schema.tables.delegations.replaceAll('"', '')],
        )
        expect(todoColumn.rows.map((row) => row.column_name)).toEqual(['todo_item_id'])
        // Projects arrive with migration 33, after the stop reasons, and a conversation may name the project it is about.
        const projectTable = await database.pool.query<{ table_name: string | null }>(
          'SELECT to_regclass($1) AS table_name',
          [schema.tables.projects],
        )
        expect(projectTable.rows[0]?.table_name).not.toBeNull()
        const projectColumn = await database.pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
            WHERE table_name = $1 AND column_name IN ('project_id', 'area_id') ORDER BY column_name`,
          [schema.tables.chatThreads.replaceAll('"', '')],
        )
        expect(projectColumn.rows.map((row) => row.column_name)).toEqual(['area_id', 'project_id'])
      } finally {
        await database.close()
      }
    })

    it('marks existing titles as user-authored and empty titles as automatic', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      const table = schema.tables.chatThreads
      created.push(table)
      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        await client.query(`CREATE TABLE ${table} (id integer PRIMARY KEY, title text)`)
        await client.query(`INSERT INTO ${table} (id, title) VALUES (1, 'Mine'), (2, NULL)`)
        const migration = MIGRATIONS.find(({ version }) => version === 27)
        if (migration === undefined) throw new Error('Migration 27 is missing')
        for (const statement of migration.statements(schema)) await client.query(statement)

        const rows = await client.query<{ id: number; title_source: string; auto_title_entry_id: string | null }>(
          `SELECT id, title_source, auto_title_entry_id FROM ${table} ORDER BY id`,
        )
        expect(rows.rows).toEqual([
          { id: 1, title_source: 'user', auto_title_entry_id: null },
          { id: 2, title_source: 'auto', auto_title_entry_id: null },
        ])
      } finally {
        await client.end()
      }
    })

    it('updates only General’s unchanged legacy description', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      const table = schema.tables.workspaces
      created.push(table)
      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        await client.query(`CREATE TABLE ${table} (
          id integer PRIMARY KEY,
          description text NOT NULL,
          is_default boolean NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now()
        )`)
        await client.query(`INSERT INTO ${table} (id, description, is_default) VALUES
          (1, $1, true), (2, 'A user-authored description', true), (3, $1, false)`,
        [LEGACY_DEFAULT_WORKSPACE_DESCRIPTION])
        const migration = MIGRATIONS.find(({ version }) => version === 22)
        if (migration === undefined) throw new Error('Migration 22 is missing')
        for (const statement of migration.statements(schema)) await client.query(statement)

        const rows = await client.query<{ id: number; description: string }>(
          `SELECT id, description FROM ${table} ORDER BY id`,
        )
        expect(rows.rows).toEqual([
          { id: 1, description: DEFAULT_WORKSPACE_DESCRIPTION },
          { id: 2, description: 'A user-authored description' },
          { id: 3, description: LEGACY_DEFAULT_WORKSPACE_DESCRIPTION },
        ])
      } finally {
        await client.end()
      }
    })

    it('renames the agent prompt column and clears only the frozen starter text', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      const table = schema.tables.agents
      created.push(table)
      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        await client.query(`CREATE TABLE ${table} (id integer PRIMARY KEY, system_prompt text NOT NULL)`)
        await client.query(`INSERT INTO ${table} (id, system_prompt) VALUES
          (1, $1), (2, $2), (3, '')`, [LEGACY_DEFAULT_SYSTEM_PROMPT, 'A user-authored prompt'])
        const migration = MIGRATIONS.find(({ version }) => version === 21)
        if (migration === undefined) throw new Error('Migration 21 is missing')
        for (const statement of migration.statements(schema)) await client.query(statement)

        const rows = await client.query<{ id: number; system_prompt_append: string }>(
          `SELECT id, system_prompt_append FROM ${table} ORDER BY id`,
        )
        expect(rows.rows).toEqual([
          { id: 1, system_prompt_append: '' },
          { id: 2, system_prompt_append: 'A user-authored prompt' },
          { id: 3, system_prompt_append: '' },
        ])
      } finally {
        await client.end()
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
  })
}
