import { createModels } from '@earendil-works/pi-ai/models'
import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createPool } from './db.js'
import { createSchema, openCakeDatabase } from './index.js'
import { CURRENT_SCHEMA_VERSION, LEGACY_DEFAULT_SYSTEM_PROMPT, MIGRATIONS, migrate } from './schema.js'
import { providerIdFor } from '../../agents/run-settings.js'
import { createSecretBox } from '../../auth/secret-box.js'
import { AccountRepository, accountCredentials, registerAccountProvider } from '../../providers/accounts.js'
import { oauthRefresh } from '../../providers/oauth.js'
import { ensureLocalUser } from '../../threads/local-user.js'
import {
  DEFAULT_AGENT_ID,
  DEFAULT_WORKSPACE_DESCRIPTION,
  DEFAULT_WORKSPACE_ID,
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
        expect(CURRENT_SCHEMA_VERSION).toBe(43)
        const versions = await database.pool.query<{ version: number }>(
          `SELECT version FROM ${schema.tables.migrations} ORDER BY version`,
        )
        expect(versions.rows.at(-1)?.version).toBe(43)

        // Cake is single-user: the role tables arrive with migration 11 and are dropped again by 40.
        const retired = [schema.tables.roles, schema.tables.rolePermissions, schema.tables.userPermissionOverrides]
        for (const table of [...retired, schema.tables.prompts, schema.tables.workspacePrompts, schema.tables.agentPrompts]) {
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

    it('turns the workspace’s environment into a place its projects and conversations name', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      created.push(...Object.values(schema.tables))
      const pool = createPool(url)
      const ownerId = '00000000-0000-4000-8000-000000000001'
      const generalEnvironment = '11111111-1111-4111-8111-111111111111'
      const projectEnvironment = '22222222-2222-4222-8222-222222222222'
      try {
        // Everything main applied, ledger rows included, so the migration under test is the only one pending.
        await pool.query(`CREATE TABLE ${schema.tables.migrations} (
          version integer PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`)
        for (const entry of MIGRATIONS.filter((migration) => migration.version < 43)) {
          for (const statement of entry.statements(schema)) await pool.query(statement)
          await pool.query(`INSERT INTO ${schema.tables.migrations} (version) VALUES ($1)`, [entry.version])
        }

        // The shape migration 42 leaves: two environments, each attached to one workspace, General among them.
        await pool.query(
          `INSERT INTO ${schema.tables.users} (id, display_name) VALUES ($1, 'Luke') ON CONFLICT DO NOTHING`,
          [ownerId],
        )
        await pool.query(
          `INSERT INTO ${schema.tables.devEnvironments} (id, owner_id, name, image)
            VALUES ($1, $2, 'General', 'image'), ($3, $2, 'Platform', 'image')`,
          [generalEnvironment, ownerId, projectEnvironment],
        )
        await pool.query(
          `INSERT INTO ${schema.tables.workspaces} (id, owner_id, name)
            VALUES ($1, $2, 'Platform')`,
          ['33333333-3333-4333-8333-333333333333', ownerId],
        )
        await pool.query(
          `INSERT INTO ${schema.tables.workspaceEnvironments} (workspace_id, environment_id)
            VALUES ($1, $2), ($3, $4)`,
          [DEFAULT_WORKSPACE_ID, generalEnvironment, '33333333-3333-4333-8333-333333333333', projectEnvironment],
        )
        await pool.query(
          `INSERT INTO ${schema.tables.projects} (id, owner_id, workspace_id, name, slug, folder)
            VALUES ('44444444-4444-4444-8444-444444444444', $1, $2, 'Chord', 'chord', 'chord')`,
          [ownerId, '33333333-3333-4333-8333-333333333333'],
        )
        await pool.query(
          `INSERT INTO ${schema.tables.chatThreads}
            (id, owner_id, workspace_id, agent_id, durable_conversation_id)
            VALUES ('55555555-5555-4555-8555-555555555555', $1, $2, $3, 1),
              ('66666666-6666-4666-8666-666666666666', $1, $4, $3, 2)`,
          [ownerId, DEFAULT_WORKSPACE_ID, DEFAULT_AGENT_ID, '33333333-3333-4333-8333-333333333333'],
        )

        await migrate(pool, schema)

        // The environment row is the place now, with the kind and the working root a conversation resolves against.
        const environments = await pool.query<{ name: string; kind: string; folder: string }>(
          `SELECT name, kind, folder FROM ${schema.tables.environments} ORDER BY name`,
        )
        expect(environments.rows).toEqual([
          { name: 'General', kind: 'docker-container', folder: '/home/dev/workspace' },
          { name: 'Platform', kind: 'docker-container', folder: '/home/dev/workspace' },
        ])

        const project = await pool.query<{ environment_id: string | null }>(
          `SELECT environment_id FROM ${schema.tables.projects}`,
        )
        expect(project.rows).toEqual([{ environment_id: projectEnvironment }])

        // Every thread of a non-default workspace keeps running where it did; General's stay nowhere, as they are today.
        const threads = await pool.query<{ id: string; environment_id: string | null }>(
          `SELECT id, environment_id FROM ${schema.tables.chatThreads} ORDER BY durable_conversation_id`,
        )
        expect(threads.rows).toEqual([
          { id: '55555555-5555-4555-8555-555555555555', environment_id: null },
          { id: '66666666-6666-4666-8666-666666666666', environment_id: projectEnvironment },
        ])

        // The two link tables are gone: an agent is a profile, and a workspace no longer owns a container.
        for (const table of [schema.tables.workspaceEnvironments, schema.tables.agentEnvironments]) {
          const gone = await pool.query<{ table_name: string | null }>('SELECT to_regclass($1) AS table_name', [table])
          expect(gone.rows[0]?.table_name).toBeNull()
        }
      } finally {
        await pool.end()
      }
    })

    it('converts an OpenCode Go key stored before logins were generic into a working login', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      created.push(...Object.values(schema.tables))
      const secrets = createSecretBox('a-test-secret-key')
      const pool = createPool(url)
      const credentialId = '11111111-1111-4111-8111-111111111111'
      try {
        // Everything a released Cake would have applied, ledger rows included, so the migration under test is the only
        // one pending when boot's own `migrate` runs.
        await pool.query(`CREATE TABLE ${schema.tables.migrations} (
          version integer PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`)
        for (const entry of MIGRATIONS.filter((migration) => migration.version < 35)) {
          for (const statement of entry.statements(schema)) await pool.query(statement)
          await pool.query(`INSERT INTO ${schema.tables.migrations} (version) VALUES ($1)`, [entry.version])
        }

        const ownerId = await ensureLocalUser(pool, schema)
        // The old shape: the only provider kind there was, with the account email in its own column and the key sealed.
        await pool.query(
          `INSERT INTO ${schema.tables.userCredentials} (id, owner_id, kind, name, value, email)
           VALUES ($1, $2, 'opencode-go', $3, $4, $5)`,
          [credentialId, ownerId, 'work laptop', secrets.seal('go-plan-key'), 'luke@example.com'],
        )

        await migrate(pool, schema)

        // The old key is an install-wide account now, with its label and its ciphertext carried over untouched.
        const accounts = new AccountRepository(pool, schema, secrets)
        const [account] = await accounts.list(ownerId)
        expect(account).toMatchObject({
          id: credentialId,
          provider: 'opencode-go',
          label: 'work laptop',
          authMethod: 'api-key',
          billing: 'subscription',
        })

        // Read back the way a run reads it: the sealed key still opens, and it is served under this account.
        const runtimeId = providerIdFor('opencode-go', credentialId)
        const models = createModels({
          credentials: accountCredentials(accounts, ownerId, (provider, credential) => oauthRefresh(provider, credential)),
          authContext: { env: async () => undefined, fileExists: async () => false },
        })
        if (account === undefined) throw new Error('the converted account was not read back')
        registerAccountProvider(models, account)

        const model = models.getModel(runtimeId, 'deepseek-v4.1-flash')
        expect(model?.provider).toBe(runtimeId)
        if (model === undefined) throw new Error('the converted account serves no model')
        await expect(models.getAuth(model)).resolves.toMatchObject({ auth: { apiKey: 'go-plan-key' } })

        // The old per-workspace wiring has no reader left, and neither has the provider kind of `user_credentials`.
        for (const table of [schema.tables.workspaceProviderLogins, schema.tables.workspaceProviderModels, schema.tables.providerModels]) {
          const gone = await pool.query<{ table_name: string | null }>('SELECT to_regclass($1) AS table_name', [table])
          expect(gone.rows[0]?.table_name).toBeNull()
        }
      } finally {
        await pool.end()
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
