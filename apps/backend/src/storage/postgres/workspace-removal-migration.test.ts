import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema } from './index.js'
import { MIGRATIONS } from './schema.js'
import { LOCAL_USER_ID } from '../../threads/local-user.js'
import { DEFAULT_WORKSPACE_ID } from '../../workspaces/defaults.js'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('Workspace removal migration (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const created: string[] = []

  describe('Workspace removal migration', () => {
    /** Everything main applied, ledger rows included, so migration 47 is the only one pending. */
    const upTo46 = async (client: Client, schema: ReturnType<typeof createSchema>): Promise<void> => {
      await client.query(`CREATE TABLE ${schema.tables.migrations} (
        version integer PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`)
      for (const entry of MIGRATIONS.filter((migration) => migration.version < 47)) {
        for (const statement of entry.statements(schema)) await client.query(statement)
        await client.query(`INSERT INTO ${schema.tables.migrations} (version) VALUES ($1)`, [entry.version])
      }
    }

    it('turns a workspace into a project and leaves the account rows alone', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      const { tables } = schema
      created.push(...Object.values(tables))
      const client = new Client({ connectionString: url })
      await client.connect()

      // The schema seeds the single user and their default workspace; General is that workspace.
      const owner = LOCAL_USER_ID
      const general = DEFAULT_WORKSPACE_ID
      const environment = '11111111-1111-4111-8111-111111111111'
      const platform = '33333333-3333-4333-8333-333333333333'
      const lab = '44444444-4444-4444-8444-444444444444'
      const site = '55555555-5555-4555-8555-555555555555'
      const apiKey = '66666666-6666-4666-8666-666666666666'
      const githubToken = '77777777-7777-4777-8777-777777777777'
      const server = '88888888-8888-4888-8888-888888888888'
      const serverAuth = '99999999-9999-4999-8999-999999999999'

      try {
        await upTo46(client, schema)

        await client.query(`INSERT INTO ${tables.users} (id, display_name) VALUES ($1, 'Luke') ON CONFLICT DO NOTHING`, [owner])
        await client.query(
          `INSERT INTO ${tables.environments} (id, owner_id, name, image) VALUES ($1, $2, 'Local', 'image')`,
          [environment, owner],
        )
        // General is the default workspace; Platform has no project yet; Lab already holds one.
        await client.query(
          `INSERT INTO ${tables.workspaces} (id, owner_id, name, is_default, position) VALUES
            ($1, $3, 'Platform', false, 1), ($2, $3, 'Lab', false, 2)`,
          [platform, lab, owner],
        )
        await client.query(
          `INSERT INTO ${tables.projects} (id, owner_id, workspace_id, name, slug, folder, environment_id)
            VALUES ($1, $2, $3, 'Site', 'site', 'site', $4)`,
          [site, owner, lab, environment],
        )
        const seeded = await client.query<{ id: string }>(`SELECT id FROM ${tables.agents} ORDER BY id LIMIT 1`)
        const agent = seeded.rows[0]?.id
        if (agent === undefined) throw new Error('The schema seeded no agent')
        // One thread in General, one in Platform, one in Lab naming its project.
        await client.query(
          `INSERT INTO ${tables.chatThreads}
            (id, owner_id, agent_id, title, durable_conversation_id, workspace_id, project_id, environment_id) VALUES
            ($1, $4, $10, 'General talk', 1, $5, NULL, NULL),
            ($2, $4, $10, 'Platform talk', 2, $6, NULL, $7),
            ($3, $4, $10, 'Lab talk', 3, $8, $9, $7)`,
          [
            'aaaaaaaa-0000-4000-8000-000000000001',
            'aaaaaaaa-0000-4000-8000-000000000002',
            'aaaaaaaa-0000-4000-8000-000000000003',
            owner,
            general,
            platform,
            environment,
            lab,
            site,
            agent,
          ],
        )
        await client.query(
          `INSERT INTO ${tables.workspaceBudgets} (workspace_id, kind, amount) VALUES ($1, 'usd', 50)`,
          [platform],
        )
        await client.query(
          `INSERT INTO ${tables.mcpServers} (id, owner_id, name, transport, url)
            VALUES ($1, $2, 'linear', 'http', 'https://example.test/mcp')`,
          [server, owner],
        )
        await client.query(
          `INSERT INTO ${tables.mcpServerAuths} (id, mcp_server_id, owner_id, label, kind, secret)
            VALUES ($1, $2, $3, 'Work', 'bearer', 'secret')`,
          [serverAuth, server, owner],
        )
        await client.query(
          `INSERT INTO ${tables.workspaceMcpServers} (workspace_id, mcp_server_id, default_auth_id)
            VALUES ($1, $2, $3)`,
          [platform, server, serverAuth],
        )
        // What must survive untouched: a provider key and the GitHub token.
        await client.query(
          `INSERT INTO ${tables.providerAccounts}
            (id, owner_id, provider, label, auth_method, billing, secret) VALUES
            ($1, $2, 'anthropic', 'Work', 'api-key', 'metered', 'key-secret')`,
          [apiKey, owner],
        )
        await client.query(
          `INSERT INTO ${tables.userCredentials} (id, owner_id, kind, name, value, mcp_id)
            VALUES ($1, $2, 'mcp', 'GitHub', 'github-token', 'github')`,
          [githubToken, owner],
        )

        const migration = MIGRATIONS.find(({ version }) => version === 47)
        if (migration === undefined) throw new Error('Migration 47 is missing')
        for (const statement of migration.statements(schema)) await client.query(statement)

        // The workspace row and everything that hung off it are gone.
        const gone = await client.query<{ name: string | null }>(
          `SELECT to_regclass($1) AS name`,
          [tables.workspaces],
        )
        expect(gone.rows[0]?.name).toBeNull()

        const projects = await client.query<{
          id: string
          name: string
          slug: string
          folder: string
          position: number
          environment_id: string | null
        }>(`SELECT id, name, slug, folder, position, environment_id FROM ${tables.projects} ORDER BY position, name`)
        expect(projects.rows).toHaveLength(2)
        // The project that existed keeps its folder and its row; the converted one takes the workspace's name and the
        // environment root, because the workspace's container was that root.
        expect(projects.rows.find((row) => row.name === 'Site')).toMatchObject({
          id: site,
          slug: 'site',
          folder: 'site',
          position: 0,
          environment_id: environment,
        })
        const converted = projects.rows.find((row) => row.name === 'Platform')
        expect(converted).toMatchObject({ slug: 'platform', folder: '', position: 1, environment_id: environment })

        const threads = await client.query<{ title: string; project_id: string | null }>(
          `SELECT title, project_id FROM ${tables.chatThreads} ORDER BY title`,
        )
        expect(threads.rows).toEqual([
          { title: 'General talk', project_id: null },
          { title: 'Lab talk', project_id: site },
          { title: 'Platform talk', project_id: converted?.id },
        ])

        // Budgets and the MCP auth choice follow the project; the link tables themselves are gone.
        const budgets = await client.query<{ project_id: string; amount: string }>(
          `SELECT project_id, amount FROM ${tables.projectBudgets}`,
        )
        expect(budgets.rows).toEqual([{ project_id: converted?.id, amount: '50.0000' }])
        const auths = await client.query<{ project_id: string; auth_id: string }>(
          `SELECT project_id, auth_id FROM ${tables.projectMcpAuths}`,
        )
        expect(auths.rows).toEqual([{ project_id: converted?.id, auth_id: serverAuth }])

        // The account rows are untouched: same ids, same secrets.
        const accounts = await client.query<{ id: string; secret: string }>(
          `SELECT id, secret FROM ${tables.providerAccounts} ORDER BY id`,
        )
        expect(accounts.rows).toEqual([{ id: apiKey, secret: 'key-secret' }])
        const credentials = await client.query<{ id: string; value: string }>(
          `SELECT id, value FROM ${tables.userCredentials} ORDER BY id`,
        )
        expect(credentials.rows).toEqual([{ id: githubToken, value: 'github-token' }])

        // No workspace column survives anywhere a feature could still key by it.
        const columns = await client.query<{ table_name: string; column_name: string }>(
          `SELECT table_name, column_name FROM information_schema.columns
            WHERE table_schema = current_schema() AND column_name = 'workspace_id' AND table_name LIKE $1`,
          [`${prefix}%`],
        )
        expect(columns.rows).toEqual([])
        const links = await client.query<{ table_name: string }>(
          `SELECT table_name FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name LIKE $1 AND table_name LIKE '%workspace%'`,
          [`${prefix}%`],
        )
        expect(links.rows).toEqual([])
      } finally {
        await client.end()
      }
    })

    it('numbers a converted slug that the owner already has', async () => {
      const prefix = `migration_${Math.random().toString(36).slice(2, 8)}_`
      const schema = createSchema(prefix)
      const { tables } = schema
      created.push(...Object.values(tables))
      const client = new Client({ connectionString: url })
      await client.connect()

      const owner = '00000000-0000-4000-8000-000000000002'
      const workspace = '11111111-1111-4111-8111-222222222222'
      try {
        await upTo46(client, schema)
        await client.query(`INSERT INTO ${tables.users} (id, display_name) VALUES ($1, 'Luke') ON CONFLICT DO NOTHING`, [owner])
        await client.query(
          `INSERT INTO ${tables.workspaces} (id, owner_id, name, is_default, position) VALUES
            ($1, $2, 'General', true, 0), ($3, $2, 'Website', false, 1)`,
          [workspace, owner, '33333333-3333-4333-8333-333333333333'],
        )
        // A project of another workspace already claimed the slug the converted project would take.
        const other = '44444444-4444-4444-8444-444444444444'
        await client.query(
          `INSERT INTO ${tables.workspaces} (id, owner_id, name, is_default, position) VALUES ($1, $2, 'Old', false, 2)`,
          [other, owner],
        )
        await client.query(
          `INSERT INTO ${tables.projects} (id, owner_id, workspace_id, name, slug, folder)
            VALUES ($1, $2, $3, 'Website', 'website', 'website')`,
          ['55555555-5555-4555-8555-555555555555', owner, other],
        )

        const migration = MIGRATIONS.find(({ version }) => version === 47)
        if (migration === undefined) throw new Error('Migration 47 is missing')
        for (const statement of migration.statements(schema)) await client.query(statement)

        const slugs = await client.query<{ slug: string }>(`SELECT slug FROM ${tables.projects} ORDER BY slug`)
        expect(slugs.rows.map((row) => row.slug)).toEqual(['website', 'website-1'])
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
  })
}
