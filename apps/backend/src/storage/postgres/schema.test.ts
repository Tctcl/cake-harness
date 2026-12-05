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
  PLAN_AGENT_DESCRIPTION,
  PLAN_AGENT_INSTRUCTIONS,
  WORKSPACE_AGENT_DESCRIPTION,
} from '../../agents/defaults.js'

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
        expect(CURRENT_SCHEMA_VERSION).toBe(48)
        const versions = await database.pool.query<{ version: number }>(
          `SELECT version FROM ${schema.tables.migrations} ORDER BY version`,
        )
        expect(versions.rows.at(-1)?.version).toBe(48)

        // Cake is single-user: the role tables arrive with migration 11 and are dropped again by 40.
        const retired = [schema.tables.roles, schema.tables.rolePermissions, schema.tables.userPermissionOverrides]
        for (const table of [...retired, schema.tables.prompts, schema.tables.workspacePrompts, schema.tables.agentPrompts]) {
          const result = await database.pool.query<{ table_name: string | null }>(
            'SELECT to_regclass($1) AS table_name',
            [table],
          )
          expect(result.rows[0]?.table_name).toBeNull()
        }
        // 48: the two credential columns are gone, and an OAuth flow's account now disappears with the account.
        const droppedColumns = await database.pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = ANY($1::text[]) AND column_name = 'credential_id'`,
          [[schema.tables.agents, schema.tables.chatThreads]],
        )
        expect(droppedColumns.rows).toEqual([])
        const oauthCascade = await database.pool.query<{ delete_rule: string }>(
          `SELECT rc.delete_rule FROM information_schema.referential_constraints rc
            WHERE rc.constraint_name = $1`,
          [`${schema.prefix}oauth_flows_account_id_fkey`],
        )
        expect(oauthCascade.rows).toEqual([{ delete_rule: 'CASCADE' }])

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

    it('converts the untouched per-workspace Build and Plan into the global pair and keeps edited ones', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      const { tables } = schema
      created.push(...Object.values(tables))
      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        // The shape a released Cake has just before this migration: agents belong to a workspace and carry no owner.
        await client.query(`CREATE TABLE ${tables.users} (id uuid PRIMARY KEY, display_name text NOT NULL DEFAULT '')`)
        await client.query(`CREATE TABLE ${tables.workspaces} (
          id uuid PRIMARY KEY, owner_id uuid NOT NULL, is_default boolean NOT NULL DEFAULT false)`)
        await client.query(`CREATE TABLE ${tables.agents} (
          id uuid PRIMARY KEY,
          workspace_id uuid NOT NULL,
          kind text NOT NULL DEFAULT 'agent',
          name text NOT NULL,
          description text NOT NULL DEFAULT '',
          is_default boolean NOT NULL DEFAULT false,
          allow_all boolean NOT NULL DEFAULT false,
          system_prompt_append text NOT NULL DEFAULT '',
          instructions text NOT NULL DEFAULT '',
          model_id text,
          allowed_models text[],
          thinking_level text NOT NULL DEFAULT 'low',
          archived_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now())`)
        await client.query(`CREATE TABLE ${tables.tools} (
          id uuid PRIMARY KEY, owner_id uuid NOT NULL, name text NOT NULL, archived_at timestamptz,
          updated_at timestamptz NOT NULL DEFAULT now())`)
        await client.query(`CREATE TABLE ${tables.agentTools} (agent_id uuid NOT NULL, tool_id uuid NOT NULL)`)
        await client.query(`CREATE TABLE ${tables.agentSkills} (agent_id uuid NOT NULL, skill_id uuid NOT NULL)`)
        await client.query(`CREATE TABLE ${tables.agentMcpServers} (agent_id uuid NOT NULL)`)
        await client.query(`CREATE TABLE ${tables.chatThreads} (id uuid PRIMARY KEY, agent_id uuid)`)
        await client.query(`CREATE TABLE ${tables.subagentCallers} (
          subagent_id uuid NOT NULL, agent_id uuid NOT NULL, PRIMARY KEY (subagent_id, agent_id))`)
        await client.query(`CREATE TABLE ${tables.projectItems} (id uuid PRIMARY KEY, created_by_agent_id uuid)`)
        await client.query(`CREATE TABLE ${tables.usageCalls} (id bigserial PRIMARY KEY, agent_id uuid)`)
        // A database that has applied everything below this version: the migration under test is the pending one.
        await client.query(`CREATE TABLE ${tables.migrations} (
          version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
        await client.query(`INSERT INTO ${tables.migrations} (version) SELECT unnest($1::int[])`, [
          MIGRATIONS.filter((migration) => migration.version < 44).map((migration) => migration.version),
        ])

        const owner = '11111111-1111-4111-8111-111111111111'
        const general = '22222222-2222-4222-8222-222222222222'
        const platform = '33333333-3333-4333-8333-333333333333'
        const editedWorkspace = '44444444-4444-4444-8444-444444444444'
        await client.query(`INSERT INTO ${tables.users} (id) VALUES ($1)`, [owner])
        await client.query(
          `INSERT INTO ${tables.workspaces} (id, owner_id, is_default) VALUES
            ($1, $4, true), ($2, $4, false), ($3, $4, false)`,
          [general, platform, editedWorkspace, owner],
        )

        const toolId = (index: number): string =>
          `00000000-0000-4000-9000-${String(index + 1).padStart(12, '0')}`
        const planNames = [
          'read',
          'grep',
          'find',
          'ls',
          'git',
          'web_fetch',
          'ask_user',
          'todo_update',
          'project_read',
          'project_item_add',
          'project_link',
        ]
        // One extra tool exists so an edited Plan can carry a grant the seed never wrote.
        const allNames = [...planNames, 'todo_complete']
        for (const [index, name] of allNames.entries()) {
          await client.query(`INSERT INTO ${tables.tools} (id, owner_id, name) VALUES ($1, $2, $3)`, [
            toolId(index),
            owner,
            name,
          ])
        }

        const agent = async (input: {
          id: string
          workspaceId: string
          name: string
          description: string
          isDefault: boolean
          allowAll: boolean
          instructions?: string
        }): Promise<void> => {
          await client.query(
            `INSERT INTO ${tables.agents} (id, workspace_id, name, description, is_default, allow_all, instructions)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              input.id,
              input.workspaceId,
              input.name,
              input.description,
              input.isDefault,
              input.allowAll,
              input.instructions ?? '',
            ],
          )
        }
        const grant = async (agentId: string, names: readonly string[]): Promise<void> => {
          for (const name of names) {
            await client.query(`INSERT INTO ${tables.agentTools} (agent_id, tool_id) VALUES ($1, $2)`, [
              agentId,
              toolId(allNames.indexOf(name)),
            ])
          }
        }

        const build = '55555555-5555-4555-8555-555555555555'
        const plan = '66666666-6666-4666-8666-666666666666'
        const editedBuild = '77777777-7777-4777-8777-777777777777'
        const editedPlan = '88888888-8888-4888-8888-888888888888'
        const generalAgent = '99999999-9999-4999-8999-999999999999'
        // The untouched pair, exactly as `WorkspaceRepository.create` wrote it.
        await agent({
          id: build,
          workspaceId: platform,
          name: 'Build',
          description: WORKSPACE_AGENT_DESCRIPTION,
          isDefault: true,
          allowAll: true,
        })
        await agent({
          id: plan,
          workspaceId: platform,
          name: 'Plan',
          description: PLAN_AGENT_DESCRIPTION,
          isDefault: false,
          allowAll: false,
          instructions: PLAN_AGENT_INSTRUCTIONS,
        })
        await grant(plan, planNames)
        // A Build and a Plan someone edited stay this workspace's own.
        await agent({
          id: editedBuild,
          workspaceId: editedWorkspace,
          name: 'Build',
          description: 'Our own builder',
          isDefault: true,
          allowAll: true,
        })
        await agent({
          id: editedPlan,
          workspaceId: editedWorkspace,
          name: 'Plan',
          description: PLAN_AGENT_DESCRIPTION,
          isDefault: false,
          allowAll: false,
          instructions: PLAN_AGENT_INSTRUCTIONS,
        })
        await grant(editedPlan, [...planNames, 'todo_complete'])
        // General keeps its own default.
        await agent({
          id: generalAgent,
          workspaceId: general,
          name: 'General',
          description: '',
          isDefault: true,
          allowAll: true,
        })

        const threadIds = [
          'aaaaaaaa-0000-4000-8000-000000000001',
          'aaaaaaaa-0000-4000-8000-000000000002',
          'aaaaaaaa-0000-4000-8000-000000000003',
          'aaaaaaaa-0000-4000-8000-000000000004',
          'aaaaaaaa-0000-4000-8000-000000000005',
        ]
        const threadAgents = [build, plan, editedBuild, editedPlan, generalAgent]
        for (const [index, threadId] of threadIds.entries()) {
          await client.query(`INSERT INTO ${tables.chatThreads} (id, agent_id) VALUES ($1, $2)`, [
            threadId,
            threadAgents[index],
          ])
        }
        await client.query(`INSERT INTO ${tables.subagentCallers} (subagent_id, agent_id) VALUES ($1, $2)`, [
          'bbbbbbbb-0000-4000-8000-000000000001',
          build,
        ])
        await client.query(`INSERT INTO ${tables.projectItems} (id, created_by_agent_id) VALUES ($1, $2)`, [
          'cccccccc-0000-4000-8000-000000000001',
          plan,
        ])
        await client.query(`INSERT INTO ${tables.usageCalls} (agent_id) VALUES ($1)`, [build])

        const migration = MIGRATIONS.find(({ version }) => version === 44)
        if (migration === undefined) throw new Error('Migration 44 is missing')
        for (const statement of migration.statements(schema)) await client.query(statement)

        const globals = await client.query<{
          id: string
          name: string
          kind: string
          is_default: boolean
          callable_by_all: boolean
        }>(
          `SELECT id, name, kind, is_default, callable_by_all FROM ${tables.agents}
            WHERE workspace_id IS NULL ORDER BY name`,
        )
        expect(globals.rows.map((row) => row.name)).toEqual(['Build', 'Explore', 'Plan'])
        const globalBuild = globals.rows.find((row) => row.name === 'Build')
        const globalPlan = globals.rows.find((row) => row.name === 'Plan')
        expect(globalBuild).toMatchObject({ is_default: true, kind: 'agent' })
        expect(globalPlan).toMatchObject({ is_default: false, kind: 'agent' })
        expect(globals.rows.find((row) => row.name === 'Explore')).toMatchObject({
          callable_by_all: true,
          kind: 'subagent',
        })

        // The untouched pair is gone; the edited one and General's own agent are not.
        const remaining = await client.query<{ id: string }>(
          `SELECT id FROM ${tables.agents} WHERE workspace_id IS NOT NULL ORDER BY id`,
        )
        expect(remaining.rows.map((row) => row.id).sort()).toEqual([editedBuild, editedPlan, generalAgent].sort())

        const threads = await client.query<{ agent_id: string }>(
          `SELECT agent_id FROM ${tables.chatThreads} ORDER BY id`,
        )
        expect(threads.rows.map((row) => row.agent_id)).toEqual([
          globalBuild?.id,
          globalPlan?.id,
          editedBuild,
          editedPlan,
          generalAgent,
        ])
        // Attribution and history move with the profile rather than being nulled by the delete.
        const items = await client.query<{ id: string }>(
          `SELECT created_by_agent_id AS id FROM ${tables.projectItems}`,
        )
        expect(items.rows).toEqual([{ id: globalPlan?.id }])
        const calls = await client.query<{ id: string }>(`SELECT agent_id AS id FROM ${tables.usageCalls}`)
        expect(calls.rows).toEqual([{ id: globalBuild?.id }])
        const callers = await client.query<{ id: string }>(`SELECT agent_id AS id FROM ${tables.subagentCallers}`)
        expect(callers.rows).toEqual([{ id: globalBuild?.id }])
        // Every row now has an owner, taken from the workspace it came from.
        const owners = await client.query<{ count: string }>(
          `SELECT count(*) FROM ${tables.agents} WHERE owner_id = $1`,
          [owner],
        )
        expect(owners.rows[0]?.count).toBe('6')
      } finally {
        await client.end()
      }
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
