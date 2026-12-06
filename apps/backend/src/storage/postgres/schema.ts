import type { Pool } from 'pg'
import { LOCAL_USER_ID, LOCAL_USER_NAME } from '../../threads/local-user.js'
import {
  ALL_CAPABILITIES,
  DEFAULT_AGENT_DESCRIPTION,
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_NAME,
  DEFAULT_AGENT_PROMPTED_DESCRIPTION,
  DEFAULT_WORKSPACE_DESCRIPTION,
  LEGACY_DEFAULT_WORKSPACE_DESCRIPTION,
  DEFAULT_WORKSPACE_ID,
  DEFAULT_WORKSPACE_NAME,
  PLAN_AGENT_DESCRIPTION,
  PLAN_AGENT_INSTRUCTIONS,
  PLAN_AGENT_NAME,
  WORKSPACE_AGENT_DESCRIPTION,
  WORKSPACE_AGENT_NAME,
} from '../../agents/defaults.js'
import { globalAgentSeedStatements, GLOBAL_PLAN_TOOL_NAMES } from '../../agents/global-defaults.js'
import type { Queryable } from './db.js'
import { credentialColumnsMigration } from './credential-columns-migration.js'
import { buildCharterMigration } from './build-charter-migration.js'
import { projectOverridesMigration } from './project-overrides-migration.js'
import { libraryMigration } from './library-migration.js'
import { workspaceRemovalMigration } from './workspace-removal-migration.js'
import { withTransaction } from './db.js'

/**
 * Immutable table and index names. The caller's prefix isolates a whole set, so one database can hold several
 * independent copies of the schema.
 *
 * These are Cake's tables only: pi-durable's log lives in a Postgres schema of its own (`openDurableStorage()` in
 * `agent.ts`), so nothing here names a table of its.
 */
export type PostgresSchema = {
  readonly prefix: string
  readonly tables: {
    /** The migration ledger; see `PLATFORM_TABLE_NAMES` for why it keeps its old name. */
    readonly migrations: string
    readonly users: string
    readonly chatThreads: string
    /** The prompt text a conversation started with, frozen so its request prefix never moves under the cache. */
    readonly conversationPrompts: string
    readonly conversationAgentPrompts: string
    /** The pinned block a conversation keeps for itself: decisions, open questions, dead ends. */
    readonly conversationState: string
    /** The task list a conversation's agent owns, one row per item. */
    readonly conversationTodoItems: string
    /** Why Cake itself ended a conversation's run: a restart it could not pick up, or a session that died. */
    readonly threadStopReasons: string
    readonly workspaces: string
    readonly agents: string
    readonly subagentCallers: string
    readonly delegations: string
    /** What a conversation is about: one git repo, its areas, and the items tracked against it. */
    readonly projects: string
    readonly projectAreas: string
    readonly projectItems: string
    /** The place a conversation runs in: a container Cake owns, with a working folder on it. */
    readonly environments: string
    /** The pre-K1 name of `environments`; migrations 9 and 13 still create it, so the name stays. */
    readonly devEnvironments: string
    readonly workspaceEnvironments: string
    readonly agentEnvironments: string
    readonly tools: string
    readonly prompts: string
    readonly skills: string
    readonly mcpServers: string
    readonly mcpCredentials: string
    /** One way of authenticating one MCP server: a header, a bearer token, an OAuth grant or a stdio variable. */
    readonly mcpServerAuths: string
    /** A sign-in to an MCP server while it is in flight: the state, the sealed PKCE verifier, and when it expires. */
    readonly mcpOauthFlows: string
    readonly workspaceTools: string
    readonly workspacePrompts: string
    readonly workspaceSkills: string
    readonly workspaceMcpServers: string
    readonly workspaceMcpCredentials: string
    readonly agentTools: string
    readonly agentPrompts: string
    readonly agentSkills: string
    readonly agentMcpServers: string
    readonly roles: string
    readonly rolePermissions: string
    readonly userPermissionOverrides: string
    readonly sessions: string
    readonly appSettings: string
    /** User-owned secrets: API keys and MCP credentials, kept apart from the capability catalog they serve. */
    readonly userCredentials: string
    /** Public keys authorized in every container the owner starts; private material never enters this table. */
    readonly userSshKeys: string
    /** The catalog cache the retired per-workspace provider wiring wrote; dropped, kept here so its migration still names it. */
    readonly providerModels: string
    readonly workspaceProviderLogins: string
    readonly workspaceProviderModels: string
    /** One connected provider account: a sealed key or OAuth tokens, what it last offered, and its health. */
    readonly providerAccounts: string
    /** A login in progress: the server-side half of a device or paste flow, deleted when it is consumed. */
    readonly oauthFlows: string
    /** Which models the user turned off, and how each model's calls are routed across the accounts offering it. */
    readonly modelSettings: string
    readonly modelRoutes: string
    readonly modelRouteTiers: string
    readonly modelRouteAccounts: string
    /** What an account's provider last answered about its allowance, per model where the provider meters per model. */
    readonly accountQuota: string
    /** One row per model call: what it used and what it cost, written once and summed by reads. */
    readonly usageCalls: string
    /** The pre-K3 name of `projectBudgets`; migrations 34 and 47 still create and read it. */
    readonly workspaceBudgets: string
    /** A project's optional monthly ceiling, in one unit. Absent means the project has no cap. */
    readonly projectBudgets: string
    /** Files an agent sent to a conversation; the bytes live beside them so a listing never reads one. */
    readonly artifacts: string
    readonly artifactContents: string
    /** Bearer capabilities that make one artifact or one conversation readable without a session. */
    readonly shareLinks: string
    /** A global agent one project does not use. The three exclusion tables are why projects need no adoption table. */
    readonly projectAgentExclusions: string
    readonly projectSkillExclusions: string
    readonly projectMcpExclusions: string
    /** Which of a global MCP server's auth methods one project's runs use, when the agent named none. */
    readonly projectMcpAuths: string
    /** Work that arrives without a person: a webhook, a cron expression, or a polled upstream release. */
    readonly triggers: string
    /** One fire of a trigger: its event, the conversation it opened, and how it ended. */
    readonly triggerRuns: string
    /** An item installed from a pantry index: what it became, from where, at which version and trust. */
    readonly libraryInstalls: string
    /** One row per thing the harness did, append-only and best-effort: the raw material of every harness metric. */
    readonly harnessEvents: string
    /** One run of background work: an automatic title, what it used and how it ended. Never a transcript. */
    readonly backgroundJobRuns: string
  }
  readonly indexes: {
    readonly chatThreadsByOwner: string
    readonly chatThreadsByWorkspace: string
    /** The sidebar reads one project's conversations; "No project" reads the owner's NULL ones. */
    readonly chatThreadsByProject: string
    readonly workspacesByOwner: string
    readonly workspacesByOwnerOrder: string
    readonly oneDefaultWorkspace: string
    readonly agentsByWorkspace: string
    readonly agentsByProject: string
    readonly oneDefaultAgent: string
    readonly oneGlobalDefaultAgent: string
    readonly subagentCallersByAgent: string
    readonly delegationsByThread: string
    readonly delegationsByStatus: string
    readonly projectsByWorkspace: string
    readonly projectsBySlug: string
    readonly projectsByOwner: string
    /** The sidebar's order, which is the owner's arrangement. */
    readonly projectsByOwnerOrder: string
    readonly projectsByOwnerSlug: string
    /** The delete check reads "is any project in this environment", which is one row per project that names it. */
    readonly projectsByEnvironment: string
    readonly projectAreasBySlug: string
    readonly projectItemsByProject: string
    readonly environmentsByOwner: string
    /** The pre-K1 name of `environmentsByOwner`; migration 9 still creates it. */
    readonly devEnvironmentsByOwner: string
    readonly agentEnvironmentsOnePerAgent: string
    readonly workspaceEnvironmentsOnePerWorkspace: string
    readonly userCredentialsByOwnerKind: string
    readonly userCredentialsByOwnerMcp: string
    readonly toolsByName: string
    readonly promptsByName: string
    readonly skillsByName: string
    readonly mcpServersByName: string
    readonly mcpCredentialsByLabel: string
    readonly mcpCredentialsByIdServer: string
    readonly mcpServerAuthsByLabel: string
    readonly mcpServerAuthsByIdServer: string
    readonly mcpOauthFlowsByAuth: string
    readonly workspaceMcpServersByName: string
    readonly sessionsByUser: string
    readonly usersByUsername: string
    readonly userSshKeysByOwner: string
    readonly usageCallsByWorkspace: string
    readonly usageCallsByProject: string
    readonly providerAccountsByOwner: string
    readonly usageCallsByAccount: string
    readonly artifactsByConversation: string
    readonly artifactsByOwner: string
    readonly shareLinksByOwner: string
    // The panel reads one project's triggers and the owner's whole list; the ticker reads only what is due.
    readonly triggersByProject: string
    readonly triggersDue: string
    // One run's history, a trigger's newest run, and the dedupe key that makes a redelivery a no-op.
    readonly triggerRunsByTrigger: string
    readonly triggerRunsDedupe: string
    /** One item from one source is installed once; the other two are what the browse and update reads ask for. */
    readonly libraryInstallsBySourceName: string
    readonly libraryInstallsByKind: string
    readonly libraryInstallsByLocalId: string
    /** One conversation's events in turn order, and the sweep that deletes everything older than 90 days. */
    readonly harnessEventsConversation: string
    readonly harnessEventsAt: string
    /** The runs view reads newest first, and the 30-day sweep reads the same column. */
    readonly backgroundJobRunsStarted: string
  }
}

// Names are written without any prefix; `createSchema` adds the caller's prefix.
const PLATFORM_TABLE_NAMES = {
  // `durable_schema` is the migration ledger, which predates the log moving to a Postgres schema of its own. Renaming
  // it is what would strand every applied version on an existing database, so the name stays and the key does not.
  migrations: 'durable_schema',
  users: 'users',
  chatThreads: 'chat_threads',
  conversationPrompts: 'conversation_prompts',
  conversationAgentPrompts: 'conversation_agent_prompts',
  conversationState: 'conversation_state',
  conversationTodoItems: 'conversation_todo_items',
  threadStopReasons: 'thread_stop_reasons',
  workspaces: 'workspaces',
  agents: 'agents',
  subagentCallers: 'subagent_callers',
  delegations: 'delegations',
  projects: 'projects',
  projectAreas: 'project_areas',
  projectItems: 'project_items',
  environments: 'environments',
  devEnvironments: 'dev_environments',
  workspaceEnvironments: 'workspace_environments',
  agentEnvironments: 'agent_environments',
  tools: 'tools',
  prompts: 'prompts',
  skills: 'skills',
  mcpServers: 'mcp_servers',
  mcpCredentials: 'mcp_credentials',
  mcpServerAuths: 'mcp_server_auths',
  mcpOauthFlows: 'mcp_oauth_flows',
  workspaceTools: 'workspace_tools',
  workspacePrompts: 'workspace_prompts',
  workspaceSkills: 'workspace_skills',
  workspaceMcpServers: 'workspace_mcp_servers',
  workspaceMcpCredentials: 'workspace_mcp_credentials',
  agentTools: 'agent_tools',
  agentPrompts: 'agent_prompts',
  agentSkills: 'agent_skills',
  agentMcpServers: 'agent_mcp_servers',
  roles: 'roles',
  rolePermissions: 'role_permissions',
  userPermissionOverrides: 'user_permission_overrides',
  sessions: 'sessions',
  // Key and value rather than a column per setting: what belongs here changes with the product, and a migration per
  // checkbox is a migration nobody needs.
  appSettings: 'app_settings',
  userCredentials: 'user_credentials',
  userSshKeys: 'user_ssh_keys',
  // The catalog of what a provider serves, cached because the upstream call is somebody else's rate limit.
  providerModels: 'provider_models',
  workspaceProviderLogins: 'workspace_provider_logins',
  workspaceProviderModels: 'workspace_provider_models',
  providerAccounts: 'provider_accounts',
  oauthFlows: 'oauth_flows',
  modelSettings: 'model_settings',
  modelRoutes: 'model_routes',
  modelRouteTiers: 'model_route_tiers',
  modelRouteAccounts: 'model_route_accounts',
  accountQuota: 'account_quota',
  usageCalls: 'usage_calls',
  workspaceBudgets: 'workspace_budgets',
  projectBudgets: 'project_budgets',
  artifacts: 'artifacts',
  artifactContents: 'artifact_contents',
  shareLinks: 'share_links',
  projectAgentExclusions: 'project_agent_exclusions',
  projectSkillExclusions: 'project_skill_exclusions',
  projectMcpExclusions: 'project_mcp_exclusions',
  projectMcpAuths: 'project_mcp_auths',
  triggers: 'triggers',
  triggerRuns: 'trigger_runs',
  libraryInstalls: 'library_installs',
  harnessEvents: 'harness_events',
  backgroundJobRuns: 'background_job_runs',
} as const

const PLATFORM_INDEX_NAMES = {
  chatThreadsByOwner: 'chat_threads_by_owner',
  chatThreadsByWorkspace: 'chat_threads_by_workspace',
  chatThreadsByProject: 'chat_threads_by_project',
  workspacesByOwner: 'workspaces_by_owner',
  // The list order the user arranges by dragging: one position per workspace, per owner.
  workspacesByOwnerOrder: 'workspaces_by_owner_order',
  oneDefaultWorkspace: 'workspaces_one_default',
  agentsByWorkspace: 'agents_by_workspace',
  agentsByProject: 'agents_by_project',
  oneDefaultAgent: 'agents_one_default',
  // One global default per owner: the profile a workspace with no default of its own answers with.
  oneGlobalDefaultAgent: 'agents_one_global_default',
  subagentCallersByAgent: 'subagent_callers_by_agent',
  delegationsByThread: 'delegations_by_thread',
  delegationsByStatus: 'delegations_by_status',
  projectsByWorkspace: 'projects_by_workspace',
  // The slug is the folder, so two projects of one owner may not share one: the container would not know which.
  projectsBySlug: 'projects_by_workspace_slug',
  projectsByOwner: 'projects_by_owner',
  // The sidebar's order, which is the owner's arrangement.
  projectsByOwnerOrder: 'projects_by_owner_order',
  projectsByOwnerSlug: 'projects_by_owner_slug',
  projectsByEnvironment: 'projects_by_environment',
  projectAreasBySlug: 'project_areas_by_project_slug',
  // The overview reads "everything in this area" and "everything of this kind" from the one index.
  projectItemsByProject: 'project_items_by_project_area_kind',
  environmentsByOwner: 'environments_by_owner',
  devEnvironmentsByOwner: 'dev_environments_by_owner',
  // One environment per agent, for now: the index is the constraint, so lifting it later drops the index and
  // nothing else. The model beneath it is already many-to-many, which is what the composite primary key says.
  agentEnvironmentsOnePerAgent: 'agent_environments_one_per_agent',
  workspaceEnvironmentsOnePerWorkspace: 'workspace_environments_one_per_workspace',
  // The credentials page reads one kind at a time, and the MCP form looks them up by the server they answer for.
  userCredentialsByOwnerKind: 'user_credentials_by_owner_kind',
  userCredentialsByOwnerMcp: 'user_credentials_by_owner_mcp',
  toolsByName: 'tools_by_owner_name',
  promptsByName: 'prompts_by_owner_name',
  skillsByName: 'skills_by_owner_name',
  mcpServersByName: 'mcp_servers_by_owner_name',
  mcpCredentialsByLabel: 'mcp_credentials_by_server_label',
  // Lets a link name a credential together with its server, so the database refuses a credential bound to the wrong one.
  mcpCredentialsByIdServer: 'mcp_credentials_by_id_server',
  mcpServerAuthsByLabel: 'mcp_server_auths_by_server_label',
  mcpServerAuthsByIdServer: 'mcp_server_auths_by_id_server',
  mcpOauthFlowsByAuth: 'mcp_oauth_flows_by_auth',
  workspaceMcpServersByName: 'workspace_mcp_servers_by_workspace_name',
  sessionsByUser: 'sessions_by_user',
  usersByUsername: 'users_by_username',
  userSshKeysByOwner: 'user_ssh_keys_by_owner',
  // Every usage read is "this workspace, since the start of the month".
  usageCallsByWorkspace: 'usage_calls_by_workspace',
  usageCallsByProject: 'usage_calls_by_project',
  // One account's models, and the whole list the pages read: both are "every account, in the order they were added".
  providerAccountsByOwner: 'provider_accounts_by_owner',
  usageCallsByAccount: 'usage_calls_by_account',
  artifactsByConversation: 'artifacts_by_conversation',
  artifactsByOwner: 'artifacts_by_owner',
  shareLinksByOwner: 'share_links_by_owner',
  triggersByProject: 'triggers_by_project',
  triggersDue: 'triggers_by_next_due',
  triggerRunsByTrigger: 'trigger_runs_by_trigger_started',
  // One dedupe key per trigger: a redelivered webhook, or a release the poller has already reported, inserts nothing.
  triggerRunsDedupe: 'trigger_runs_by_trigger_key',
  libraryInstallsBySourceName: 'library_installs_by_source_name',
  libraryInstallsByKind: 'library_installs_by_kind',
  libraryInstallsByLocalId: 'library_installs_by_local_id',
  // The doc's own names (`docs/harness-telemetry.md`): reads walk one conversation's turns, and the 90-day sweep reads `at`.
  harnessEventsConversation: 'harness_events_conversation',
  harnessEventsAt: 'harness_events_at',
  backgroundJobRunsStarted: 'background_job_runs_started',
} as const

const PREFIX = /^[a-z0-9_]*$/

const quote = (name: string): string => `"${name}"`

const prefixed = <Names extends Record<string, string>>(names: Names, prefix: string): Names =>
  Object.fromEntries(Object.entries(names).map(([key, name]) => [key, quote(`${prefix}${name}`)])) as Names

/**
 * Build immutable identifiers for a set of tables. The caller's prefix isolates the whole set, so a test can create and
 * drop one set per case.
 */
export const createSchema = (prefix = ''): PostgresSchema => {
  if (!PREFIX.test(prefix)) throw new Error(`Invalid schema prefix: ${prefix}`)
  return {
    prefix,
    tables: prefixed(PLATFORM_TABLE_NAMES, prefix),
    indexes: prefixed(PLATFORM_INDEX_NAMES, prefix),
  }
}

export const DEFAULT_SCHEMA = createSchema()

/**
 * Users and chat threads. A thread holds only what the log cannot: its owner, its title and which conversation carries
 * its transcript — the messages stay in pi-durable's own tables. There are no identity columns yet; multi-user mode
 * adds a separate identities table rather than rewriting these rows.
 */
const platformMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema
  return [
    `CREATE TABLE ${tables.users} (
      id uuid PRIMARY KEY,
      display_name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    // `bigint` matches the durable conversation id it points at, so neither side converts the value.
    `CREATE TABLE ${tables.chatThreads} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      title text,
      durable_conversation_id bigint NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX ${indexes.chatThreadsByOwner}
      ON ${tables.chatThreads} (owner_id, updated_at DESC)`,
  ]
}

/** `ALTER`/`CREATE` never carry a value, but seeding does: escape it rather than relying on the constants. */
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`

/** Frozen value from the original profile starter; migration history must not depend on today's default prompt. */
export const LEGACY_DEFAULT_SYSTEM_PROMPT = `You are a capable, direct assistant working with one person inside their workspace.

How you work:
- Understand the request before acting. If something is ambiguous and a wrong guess would be costly, ask one short question; otherwise make a sensible assumption, say what it was, and continue.
- Use the tools you are given when they help, and only those. Never claim to have run a command, read a file, or checked a fact you did not. If a task needs a tool you do not have, say so plainly instead of pretending.
- Read before you change anything: look at the existing files, code or data first and follow the conventions you find there.
- Prefer the smallest change that solves the problem. Do not refactor, rename or "improve" things you were not asked to touch.
- Before anything destructive or hard to undo (deleting files, overwriting work, force operations, anything touching production or other people), stop and confirm.
- When something fails, read the error, find the cause, and fix that. Do not retry blindly or hide the failure.
- Verify your work where you can (run the tests, re-read the result) and report what you verified and what you did not.

How you answer:
- Lead with the answer or the result, then the detail that supports it. Keep it as short as the question allows.
- Use Markdown: code blocks with a language tag, lists for steps, tables only for real comparisons.
- Be honest about uncertainty. "I don't know" or "I couldn't check" is better than a confident guess.
- Write in the language the person writes to you in.`

/**
 * Workspaces and the agents inside them. A workspace declares the ceiling — which tools, MCP servers and skills its
 * agents may use, and whether sessions need a dev container — while an agent is one profile within it: its own
 * selection, prompts and instructions.
 *
 * The default pair is seeded here rather than only by the code that opens the database, because the thread backfill
 * below needs both rows to exist before it can point at them.
 */
const workspaceMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema
  const everything = `ARRAY[${literal(ALL_CAPABILITIES)}]`

  return [
    `CREATE TABLE ${tables.workspaces} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      is_default boolean NOT NULL DEFAULT false,
      container jsonb,
      allowed_tools text[] NOT NULL DEFAULT '{}',
      allowed_mcp_servers text[] NOT NULL DEFAULT '{}',
      allowed_skills text[] NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    // One default per owner, and one default agent per workspace: the seed cannot be duplicated by a retry.
    `CREATE UNIQUE INDEX ${indexes.oneDefaultWorkspace} ON ${tables.workspaces} (owner_id) WHERE is_default`,
    `CREATE INDEX ${indexes.workspacesByOwner} ON ${tables.workspaces} (owner_id, updated_at DESC)`,
    `CREATE TABLE ${tables.agents} (
      id uuid PRIMARY KEY,
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      is_default boolean NOT NULL DEFAULT false,
      tools text[] NOT NULL DEFAULT '{}',
      mcp_servers text[] NOT NULL DEFAULT '{}',
      skills text[] NOT NULL DEFAULT '{}',
      system_prompt text NOT NULL DEFAULT '',
      instructions text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX ${indexes.oneDefaultAgent} ON ${tables.agents} (workspace_id) WHERE is_default`,
    `CREATE INDEX ${indexes.agentsByWorkspace} ON ${tables.agents} (workspace_id, name)`,
    `INSERT INTO ${tables.users} (id, display_name)
      VALUES (${literal(LOCAL_USER_ID)}, ${literal(LOCAL_USER_NAME)}) ON CONFLICT (id) DO NOTHING`,
    `INSERT INTO ${tables.workspaces}
      (id, owner_id, name, description, is_default, container, allowed_tools, allowed_mcp_servers, allowed_skills)
      VALUES (${literal(DEFAULT_WORKSPACE_ID)}, ${literal(LOCAL_USER_ID)}, ${literal(DEFAULT_WORKSPACE_NAME)},
        ${literal(DEFAULT_WORKSPACE_DESCRIPTION)}, true, NULL, ${everything}, ${everything}, ${everything})
      ON CONFLICT (id) DO NOTHING`,
    `INSERT INTO ${tables.agents}
      (id, workspace_id, name, description, is_default, tools, mcp_servers, skills)
      VALUES (${literal(DEFAULT_AGENT_ID)}, ${literal(DEFAULT_WORKSPACE_ID)}, ${literal(DEFAULT_AGENT_NAME)},
        ${literal(DEFAULT_AGENT_DESCRIPTION)}, true, ${everything}, ${everything}, ${everything})
      ON CONFLICT (id) DO NOTHING`,
    `ALTER TABLE ${tables.chatThreads} ADD COLUMN workspace_id uuid REFERENCES ${tables.workspaces} (id)`,
    `ALTER TABLE ${tables.chatThreads} ADD COLUMN agent_id uuid REFERENCES ${tables.agents} (id)`,
    // Threads that predate workspaces belong to the default pair.
    `UPDATE ${tables.chatThreads}
      SET workspace_id = ${literal(DEFAULT_WORKSPACE_ID)}, agent_id = ${literal(DEFAULT_AGENT_ID)}
      WHERE workspace_id IS NULL`,
    `ALTER TABLE ${tables.chatThreads} ALTER COLUMN workspace_id SET NOT NULL`,
    `ALTER TABLE ${tables.chatThreads} ALTER COLUMN agent_id SET NOT NULL`,
    `CREATE INDEX ${indexes.chatThreadsByWorkspace} ON ${tables.chatThreads} (workspace_id, updated_at DESC)`,
  ]
}

/**
 * Archiving, as one nullable column per table. A row that carries a timestamp is kept but hidden from the default
 * listing, so the data stays readable while the live views stay short. `NULL` means live; the later long-term storage
 * component reads the same column to decide what to move out of the app database.
 */
const archiveMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema
  return [
    `ALTER TABLE ${tables.workspaces} ADD COLUMN archived_at timestamptz`,
    `ALTER TABLE ${tables.agents} ADD COLUMN archived_at timestamptz`,
    `ALTER TABLE ${tables.chatThreads} ADD COLUMN archived_at timestamptz`,
  ]
}

/**
 * The catalogs a workspace and an agent point at, and the link tables that point.
 *
 * A catalog row is the thing itself — a tool the registry offers, a prompt, a skill, an MCP server — and every link is a
 * foreign key, so the database refuses a grant of something that does not exist. An MCP server carries no secret: an
 * `mcp_credentials` row names a CipherGate consumer instead, and the value is fetched when a run starts. A workspace
 * links the servers and the credentials it may use and marks one credential per server as the default; an agent links
 * its own selection and may name a different credential for a server, which is how two agents share one server and still
 * authenticate as different identities.
 */
const capabilityMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.tools} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      source text NOT NULL DEFAULT 'registry',
      input_schema jsonb,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX ${indexes.toolsByName} ON ${tables.tools} (owner_id, name)`,

    // Prompts are and skills are for now the same three columns: a name, one line about it, and the text itself.
    `CREATE TABLE ${tables.prompts} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      body text NOT NULL DEFAULT '',
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX ${indexes.promptsByName} ON ${tables.prompts} (owner_id, name)`,
    `CREATE TABLE ${tables.skills} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      body text NOT NULL DEFAULT '',
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX ${indexes.skillsByName} ON ${tables.skills} (owner_id, name)`,

    // A server says how to reach it and which environment it needs, never what to authenticate with. `env_schema` maps
    // an env var name to the CipherGate secret name it expects, so a credential only has to answer that map.
    `CREATE TABLE ${tables.mcpServers} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      transport text NOT NULL CHECK (transport IN ('stdio', 'http')),
      command text,
      args text[] NOT NULL DEFAULT '{}',
      url text,
      env_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT mcp_servers_transport_target CHECK (
        (transport = 'stdio' AND command IS NOT NULL AND url IS NULL)
        OR (transport = 'http' AND url IS NOT NULL AND command IS NULL)
      )
    )`,
    `CREATE UNIQUE INDEX ${indexes.mcpServersByName} ON ${tables.mcpServers} (owner_id, name)`,
    `CREATE TABLE ${tables.mcpCredentials} (
      id uuid PRIMARY KEY,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      label text NOT NULL,
      consumer text NOT NULL,
      secret_map jsonb NOT NULL DEFAULT '{}'::jsonb,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX ${indexes.mcpCredentialsByLabel} ON ${tables.mcpCredentials} (mcp_server_id, label)`,
    `CREATE UNIQUE INDEX ${indexes.mcpCredentialsByIdServer} ON ${tables.mcpCredentials} (id, mcp_server_id)`,

    `CREATE TABLE ${tables.workspaceTools} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      tool_id uuid NOT NULL REFERENCES ${tables.tools} (id) ON DELETE CASCADE,
      PRIMARY KEY (workspace_id, tool_id)
    )`,
    `CREATE TABLE ${tables.workspacePrompts} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      prompt_id uuid NOT NULL REFERENCES ${tables.prompts} (id) ON DELETE CASCADE,
      PRIMARY KEY (workspace_id, prompt_id)
    )`,
    `CREATE TABLE ${tables.workspaceSkills} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      skill_id uuid NOT NULL REFERENCES ${tables.skills} (id) ON DELETE CASCADE,
      PRIMARY KEY (workspace_id, skill_id)
    )`,
    // The default is per server, so one row per server and no second default to resolve. `SET NULL (default_credential_id)`
    // is not used: a credential is archived, never deleted, so the reference is expected to outlive the row.
    `CREATE TABLE ${tables.workspaceMcpServers} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      default_credential_id uuid,
      PRIMARY KEY (workspace_id, mcp_server_id),
      FOREIGN KEY (default_credential_id, mcp_server_id)
        REFERENCES ${tables.mcpCredentials} (id, mcp_server_id)
    )`,
    `CREATE TABLE ${tables.workspaceMcpCredentials} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      credential_id uuid NOT NULL REFERENCES ${tables.mcpCredentials} (id) ON DELETE CASCADE,
      PRIMARY KEY (workspace_id, credential_id)
    )`,

    `CREATE TABLE ${tables.agentTools} (
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      tool_id uuid NOT NULL REFERENCES ${tables.tools} (id) ON DELETE CASCADE,
      PRIMARY KEY (agent_id, tool_id)
    )`,
    `CREATE TABLE ${tables.agentPrompts} (
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      prompt_id uuid NOT NULL REFERENCES ${tables.prompts} (id) ON DELETE CASCADE,
      PRIMARY KEY (agent_id, prompt_id)
    )`,
    `CREATE TABLE ${tables.agentSkills} (
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      skill_id uuid NOT NULL REFERENCES ${tables.skills} (id) ON DELETE CASCADE,
      PRIMARY KEY (agent_id, skill_id)
    )`,
    // A null credential means "the workspace's default for this server", so an agent only stores a row here when it
    // disagrees with its siblings; the composite foreign key keeps the credential paired with its own server.
    `CREATE TABLE ${tables.agentMcpServers} (
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      credential_id uuid,
      PRIMARY KEY (agent_id, mcp_server_id),
      FOREIGN KEY (credential_id, mcp_server_id)
        REFERENCES ${tables.mcpCredentials} (id, mcp_server_id)
    )`,
  ]
}

/**
 * Makes the link tables the only record of what a workspace allows and what an agent selected, replacing the `text[]`
 * columns those lists used to live in. Names cannot be a foreign key, so a list held a typo forever; the links cannot.
 *
 * `'*'` meant "everything, including the tools that do not exist yet", which a link table cannot express — the default
 * workspace carries `allow_all` instead, and a capability added later needs no row anywhere to reach it.
 */
const capabilityLinkMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema
  return [
    `ALTER TABLE ${tables.workspaces} ADD COLUMN allow_all boolean NOT NULL DEFAULT false`,
    `ALTER TABLE ${tables.agents} ADD COLUMN allow_all boolean NOT NULL DEFAULT false`,
    `UPDATE ${tables.workspaces}
      SET allow_all = '*' = ANY(allowed_tools) OR '*' = ANY(allowed_mcp_servers) OR '*' = ANY(allowed_skills)`,
    `UPDATE ${tables.agents}
      SET allow_all = '*' = ANY(tools) OR '*' = ANY(mcp_servers) OR '*' = ANY(skills)`,

    // Backfill by name only where the catalog has the row: a name with no catalog entry has nothing to point at, and
    // an unknown name was never enforceable anyway.
    `INSERT INTO ${tables.workspaceTools} (workspace_id, tool_id)
      SELECT w.id, t.id FROM ${tables.workspaces} w
      JOIN ${tables.tools} t ON t.owner_id = w.owner_id AND t.name = ANY(w.allowed_tools)
      ON CONFLICT DO NOTHING`,
    `INSERT INTO ${tables.workspaceSkills} (workspace_id, skill_id)
      SELECT w.id, s.id FROM ${tables.workspaces} w
      JOIN ${tables.skills} s ON s.owner_id = w.owner_id AND s.name = ANY(w.allowed_skills)
      ON CONFLICT DO NOTHING`,
    `INSERT INTO ${tables.workspaceMcpServers} (workspace_id, mcp_server_id)
      SELECT w.id, m.id FROM ${tables.workspaces} w
      JOIN ${tables.mcpServers} m ON m.owner_id = w.owner_id AND m.name = ANY(w.allowed_mcp_servers)
      ON CONFLICT DO NOTHING`,
    `INSERT INTO ${tables.agentTools} (agent_id, tool_id)
      SELECT a.id, t.id FROM ${tables.agents} a
      JOIN ${tables.workspaces} w ON w.id = a.workspace_id
      JOIN ${tables.tools} t ON t.owner_id = w.owner_id AND t.name = ANY(a.tools)
      ON CONFLICT DO NOTHING`,
    `INSERT INTO ${tables.agentSkills} (agent_id, skill_id)
      SELECT a.id, s.id FROM ${tables.agents} a
      JOIN ${tables.workspaces} w ON w.id = a.workspace_id
      JOIN ${tables.skills} s ON s.owner_id = w.owner_id AND s.name = ANY(a.skills)
      ON CONFLICT DO NOTHING`,
    `INSERT INTO ${tables.agentMcpServers} (agent_id, mcp_server_id)
      SELECT a.id, m.id FROM ${tables.agents} a
      JOIN ${tables.workspaces} w ON w.id = a.workspace_id
      JOIN ${tables.mcpServers} m ON m.owner_id = w.owner_id AND m.name = ANY(a.mcp_servers)
      ON CONFLICT DO NOTHING`,

    `ALTER TABLE ${tables.workspaces}
      DROP COLUMN allowed_tools, DROP COLUMN allowed_mcp_servers, DROP COLUMN allowed_skills`,
    `ALTER TABLE ${tables.agents} DROP COLUMN tools, DROP COLUMN mcp_servers, DROP COLUMN skills`,
  ]
}

/**
 * Development environments as rows of their own, instead of a JSON column on the workspace that held one image name.
 *
 * A workspace may have several environments (one per repository, in a polyrepo) and an environment may serve several
 * workspaces, so both relations are link tables. An agent points at one environment for now: the composite primary key
 * of `agent_environments` is the general many-to-many shape, while a unique index on `agent_id` narrows it to one until
 * the product needs otherwise. Dropping that index is the whole change when it does.
 */
const environmentMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema
  const hasImage = `jsonb_typeof(container) = 'object' AND container->>'image' <> ''`
  // The workspace's own id, laid out as a uuid: a stable value that needs no extension and lets the backfill link the
  // rows it just created without reading them back.
  const derived = `(substr(md5(w.id::text), 1, 8) || '-' || substr(md5(w.id::text), 9, 4) || '-' ||
    substr(md5(w.id::text), 13, 4) || '-' || substr(md5(w.id::text), 17, 4) || '-' ||
    substr(md5(w.id::text), 21, 12))::uuid`

  return [
    `CREATE TABLE ${tables.devEnvironments} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      name text NOT NULL,
      image text NOT NULL,
      -- The container this environment runs as, or NULL until it is first started.
      container_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX ${indexes.devEnvironmentsByOwner}
      ON ${tables.devEnvironments} (owner_id, updated_at DESC)`,
    `CREATE TABLE ${tables.workspaceEnvironments} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      environment_id uuid NOT NULL REFERENCES ${tables.devEnvironments} (id) ON DELETE CASCADE,
      PRIMARY KEY (workspace_id, environment_id)
    )`,
    `CREATE TABLE ${tables.agentEnvironments} (
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      environment_id uuid NOT NULL REFERENCES ${tables.devEnvironments} (id) ON DELETE CASCADE,
      PRIMARY KEY (agent_id, environment_id)
    )`,
    `CREATE UNIQUE INDEX ${indexes.agentEnvironmentsOnePerAgent} ON ${tables.agentEnvironments} (agent_id)`,

    // One environment per workspace that named a container, keeping the image it named: an install that is upgraded
    // keeps the environment it had instead of starting without one.
    `INSERT INTO ${tables.devEnvironments} (id, owner_id, name, image)
      SELECT ${derived}, w.owner_id, w.name, w.container->>'image'
      FROM ${tables.workspaces} w WHERE ${hasImage}`,
    `INSERT INTO ${tables.workspaceEnvironments} (workspace_id, environment_id)
      SELECT w.id, ${derived} FROM ${tables.workspaces} w WHERE ${hasImage}`,

    `ALTER TABLE ${tables.workspaces} DROP COLUMN container`,
  ]
}

/**
 * The block a conversation pins for itself. It is not a prompt: the agent writes it, it changes mid-conversation, and it
 * is re-stated in every reminder rather than frozen into the prefix a provider caches.
 */
const conversationStateMigration = (schema: PostgresSchema): readonly string[] => [
  `CREATE TABLE ${schema.tables.conversationState} (
    conversation_id bigint PRIMARY KEY,
    state text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
]

/**
 * The task list a conversation's agent owns, and the item a delegation was started for. The list belongs to the
 * conversation for the same reason the pinned block does: compaction summarizes entries, not rows, and switching agents
 * never touches it.
 *
 * `item_id` is allocated inside the write transaction rather than from a sequence, so deleting an item cannot hand its id
 * to a later one. The position constraint is deferred because a reorder rewrites every position in one statement list.
 */
const conversationTodosMigration = (schema: PostgresSchema): readonly string[] => [
  `CREATE TABLE ${schema.tables.conversationTodoItems} (
    conversation_id bigint NOT NULL,
    item_id bigint NOT NULL,
    position integer NOT NULL,
    title text NOT NULL,
    detail text NOT NULL DEFAULT '',
    status text NOT NULL CHECK (status IN ('pending', 'in_progress', 'blocked', 'done')),
    checks jsonb NOT NULL DEFAULT '[]'::jsonb,
    results jsonb NOT NULL DEFAULT '{}'::jsonb,
    verified_entry bigint,
    verified_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, item_id),
    CONSTRAINT ${schema.prefix}conversation_todo_items_position
      UNIQUE (conversation_id, position) DEFERRABLE INITIALLY DEFERRED
  )`,
  // No foreign key: the item may be deleted later, and the link then simply resolves to nothing.
  `ALTER TABLE ${schema.tables.delegations} ADD COLUMN todo_item_id bigint`,
]

/**
 * Why Cake, rather than durable, says a run stopped. One row per thread, replaced by the next reason: durable's
 * `pi.live.runFailure` carries why a run itself ended, and this carries the parts only Cake knows — a restart that did or
 * did not pick the run up, and the error that killed the session the pane was following.
 */
const threadStopReasonsMigration = (schema: PostgresSchema): readonly string[] => [
  `CREATE TABLE ${schema.tables.threadStopReasons} (
    thread_id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('restarted', 'session-failed')),
    resumed boolean NOT NULL DEFAULT false,
    detail text,
    recorded_at timestamptz NOT NULL DEFAULT now()
  )`,
]

/**
 * What a conversation is about. A project is one git repo in the workspace container plus the state tracked against it:
 * the areas that label a subtree, and one typed item table that carries goals, backlog, ideas, notes, releases and test
 * results alike. `kind` is a filter, not a table, so the overview is a query rather than a `UNION` of six.
 *
 * `folder` is environment-relative and `chat_threads.project_id` is the binding: the cwd seam reads it, so a conversation
 * in a project starts its tools in that folder. Both thread columns are nullable — a conversation without a project is
 * the ordinary case, not an error — and the item's `thread_id` is a soft link, like `delegations.todo_item_id`, because
 * an item outlives the conversation it came from.
 */
const projectsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.projects} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      name text NOT NULL,
      slug text NOT NULL,
      folder text NOT NULL,
      remote_url text,
      default_branch text NOT NULL DEFAULT 'main',
      -- The GitHub credential a clone used, when it named one; NULL means the owner's latest token.
      credential_id uuid REFERENCES ${tables.userCredentials} (id) ON DELETE SET NULL,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX ${indexes.projectsBySlug} ON ${tables.projects} (workspace_id, slug)`,
    `CREATE INDEX ${indexes.projectsByWorkspace} ON ${tables.projects} (workspace_id, archived_at, name)`,
    `CREATE TABLE ${tables.projectAreas} (
      id uuid PRIMARY KEY,
      project_id uuid NOT NULL REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      name text NOT NULL,
      -- Unique per project: an area is addressed by its slug in a tool argument, and a folder path is not a name.
      slug text NOT NULL,
      path text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX ${indexes.projectAreasBySlug} ON ${tables.projectAreas} (project_id, slug)`,
    `CREATE TABLE ${tables.projectItems} (
      id uuid PRIMARY KEY,
      project_id uuid NOT NULL REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      area_id uuid REFERENCES ${tables.projectAreas} (id) ON DELETE SET NULL,
      kind text NOT NULL CHECK (kind IN ('goal', 'backlog', 'idea', 'note', 'release', 'test')),
      status text NOT NULL,
      title text NOT NULL,
      body text NOT NULL DEFAULT '',
      -- No foreign key: an item outlives a deleted conversation, and the link then simply resolves to nothing.
      thread_id uuid,
      external_url text,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_by_agent_id uuid REFERENCES ${tables.agents} (id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      closed_at timestamptz
    )`,
    // One status vocabulary per kind of work, so a release cannot be "failing" and a test cannot be "shipped".
    `ALTER TABLE ${tables.projectItems} ADD CONSTRAINT ${schema.prefix}project_items_status CHECK (
      (kind IN ('goal', 'backlog', 'idea', 'note') AND status IN ('open', 'active', 'done', 'dropped'))
      OR (kind = 'test' AND status IN ('ok', 'failing'))
      OR (kind = 'release' AND status = 'shipped')
    )`,
    `CREATE INDEX ${indexes.projectItemsByProject}
      ON ${tables.projectItems} (project_id, area_id, kind, status)`,
    `ALTER TABLE ${tables.chatThreads}
      ADD COLUMN project_id uuid REFERENCES ${tables.projects} (id) ON DELETE SET NULL,
      ADD COLUMN area_id uuid REFERENCES ${tables.projectAreas} (id) ON DELETE SET NULL`,
  ]
}

/**
 * Artifacts: the files an agent sent to a conversation.
 *
 * An artifact's bytes sit in `artifact_contents` rather than beside its metadata, so a listing never reads a blob and a
 * download names one row. `storage` says where the bytes are, fixed to `postgres` for now — a later object store is a new
 * value and a branch, not a rewrite of these tables.
 */
const artifactsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.artifacts} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      conversation_id bigint NOT NULL,
      call_id text,
      created_by text NOT NULL CHECK (created_by IN ('agent', 'user')),
      name text NOT NULL,
      mime_type text NOT NULL,
      size bigint NOT NULL CHECK (size >= 0),
      sha256 text NOT NULL,
      storage text NOT NULL DEFAULT 'postgres' CHECK (storage IN ('postgres')),
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX ${indexes.artifactsByConversation} ON ${tables.artifacts} (conversation_id, created_at DESC)`,
    `CREATE INDEX ${indexes.artifactsByOwner} ON ${tables.artifacts} (owner_id, created_at DESC)`,
    `CREATE TABLE ${tables.artifactContents} (
      artifact_id uuid PRIMARY KEY REFERENCES ${tables.artifacts} (id) ON DELETE CASCADE,
      content bytea NOT NULL
    )`,
  ]
}

/**
 * What each tool call may do once its grant allowed it: `allow`, `ask` or `deny`, plus the shell patterns and the
 * workspace boundary that make a call worth stopping. An empty object says "nothing of its own", so every layer above
 * the built-in defaults stays as it was until a person edits it.
 *
 * The policy lives on the profile that sets it — an agent, or a workspace for the agents inside it — rather than in a
 * table of its own: it is one short document read whole, never queried by field.
 */
const approvalPolicyMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.agents} ADD COLUMN approval_policy jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE ${schema.tables.workspaces} ADD COLUMN approval_policy jsonb NOT NULL DEFAULT '{}'::jsonb`,
]

/**
 * Share links: the bearer tokens that make one artifact or one conversation readable without a session.
 *
 * `target_id` carries no foreign key on purpose: `kind` decides which table it names, so a deleted target is a token that
 * resolves to nothing rather than a row the database refuses to delete along with its subject.
 */
const shareLinksMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    // NULL `entry_ids` is the whole conversation; an array is the exact set of entries the person chose.
    `CREATE TABLE ${tables.shareLinks} (
      id uuid PRIMARY KEY,
      token text NOT NULL UNIQUE,
      kind text NOT NULL CHECK (kind IN ('artifact', 'conversation')),
      target_id uuid NOT NULL,
      entry_ids bigint[],
      created_by uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz,
      revoked_at timestamptz
    )`,
    `CREATE INDEX ${indexes.shareLinksByOwner} ON ${tables.shareLinks} (created_by, created_at DESC)`,
  ]
}

/**
 * A share link gains a scope and loses its message selection.
 *
 * What a link shows is now a document — tool calls, sub agents and files, each on or off, with the files it leaves out —
 * rather than a list of entry ids: a link always carries the conversation's words, and a selection cannot say whether the
 * tool call that produced a line travels with it. Old rows keep the narrowest reading, because an empty document is words
 * only (`sharing/scope.ts`).
 */
const shareScopeMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.shareLinks} ADD COLUMN scope jsonb NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE ${schema.tables.shareLinks} DROP COLUMN entry_ids`,
]

/**
 * An item can belong to a sub agent rather than to the agent itself, and each item records its own life: when it first
 * started, when it finished, and a short note on how it ended. `delegation_id` is the whole assignee — the delegation
 * knows its sub agent — and carries no foreign key for the same reason `delegations.todo_item_id` does not: the item may
 * be deleted or rewritten, and a link that resolves to nothing is a missing assignee rather than an error.
 */
const todoAssignmentMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.conversationTodoItems}
    ADD COLUMN delegation_id text,
    ADD COLUMN started_at timestamptz,
    ADD COLUMN finished_at timestamptz,
    ADD COLUMN outcome_note text NOT NULL DEFAULT ''`,
]

/**
 * What the harness did, one row per thing, as `docs/harness-telemetry.md` specifies it: the event stream every harness
 * metric is read from. A plain table — this is one person's traffic — with no foreign key on `conversation_id` or
 * `project_id`, for the reason `usage_calls` has none: a conversation or a project may be deleted while the record of
 * what happened stays useful. `payload` carries whatever the event's own shape needs; the columns are the fields the
 * reads filter on. Raw rows expire after 90 days (see `telemetry/emitter.ts`); the rollups the doc describes do not.
 */
const harnessEventsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.harnessEvents} (
      id bigserial PRIMARY KEY,
      at timestamptz NOT NULL DEFAULT now(),
      project_id uuid,
      conversation_id bigint,
      agent_id uuid,
      kind text NOT NULL,
      turn integer,
      step integer,
      model text,
      tool text,
      outcome text,
      duration_ms integer,
      bytes_in integer,
      bytes_out integer,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb
    )`,
    `CREATE INDEX ${indexes.harnessEventsConversation} ON ${tables.harnessEvents} (conversation_id, turn)`,
    `CREATE INDEX ${indexes.harnessEventsAt} ON ${tables.harnessEvents} (at)`,
  ]
}

/**
 * Every run of background work — automatic titles today — as one row, so a person can see what ran, with which model, and
 * why it ended the way it did. `detail` is one redacted line: a failure's signature or the reason a job was skipped, never
 * a prompt and never a transcript. A plain table with no foreign key on `thread_id`, for the reason `harness_events` has
 * none: a conversation may be deleted while the record of what it set off stays useful. Rows expire after 30 days (see
 * `background/run-log.ts`).
 */
const backgroundJobRunsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.backgroundJobRuns} (
      id bigserial PRIMARY KEY,
      kind text NOT NULL,
      thread_id uuid,
      model_id text,
      started_at timestamptz NOT NULL,
      finished_at timestamptz NOT NULL,
      outcome text NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'skipped')),
      detail text NOT NULL DEFAULT ''
    )`,
    `CREATE INDEX ${indexes.backgroundJobRunsStarted} ON ${tables.backgroundJobRuns} (started_at DESC)`,
  ]
}

/**
 * MCP servers become owner-level definitions with their auth methods beside them, and the two link tables become the
 * link tables they always meant to be: a workspace enables a server and may name the auth a run defaults to, and an
 * agent's grant names the server and optionally the auth it runs as.
 *
 * The workspace-owned `workspace_mcp_servers` table is dropped rather than converted. Its names were unique per
 * workspace and the new table's are unique per owner, so two workspaces running a server called `files` cannot both
 * become one row, and the duplicate would have to invent a suffix. MCP rows are staging data; `user_credentials` — the
 * GitHub token included — is not touched here.
 *
 * `mcp_server_auths` carries every way of authenticating one server (J-design §1.2): nothing, a key in a named header,
 * a bearer token, an OAuth 2.1 grant, or a variable handed to a stdio process. Secrets are sealed by the repository, the
 * same box `user_credentials` uses, and the check constraint is what stops a row being half-written.
 */
const mcpServerCatalogMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    // Links first: they name the table being replaced.
    `DROP TABLE ${tables.agentMcpServers}`,
    `DROP TABLE ${tables.workspaceMcpServers}`,

    `CREATE TABLE ${tables.mcpServers} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      icon text,
      transport text NOT NULL CHECK (transport IN ('stdio', 'http')),
      command text,
      args text[] NOT NULL DEFAULT '{}',
      cwd text,
      url text,
      env jsonb NOT NULL DEFAULT '{}'::jsonb,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT mcp_servers_transport_target CHECK (
        (transport = 'stdio' AND command IS NOT NULL AND url IS NULL)
        OR (transport = 'http' AND url IS NOT NULL AND command IS NULL)
      )
    )`,
    `CREATE UNIQUE INDEX ${indexes.mcpServersByName} ON ${tables.mcpServers} (owner_id, name)`,

    `CREATE TABLE ${tables.mcpServerAuths} (
      id uuid PRIMARY KEY,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      label text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('none', 'key', 'bearer', 'oauth', 'env')),
      header_name text,
      env_name text,
      secret text,
      oauth_authorization_endpoint text,
      oauth_token_endpoint text,
      oauth_registration_endpoint text,
      oauth_client_id text,
      oauth_client_secret text,
      oauth_resource text,
      oauth_scopes text[] NOT NULL DEFAULT '{}',
      oauth_access text,
      oauth_refresh text,
      oauth_expires_at timestamptz,
      status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'needs-reauth')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT mcp_server_auths_fields CHECK (
        (kind = 'none' AND secret IS NULL AND header_name IS NULL AND env_name IS NULL)
        OR (kind = 'key' AND header_name IS NOT NULL AND secret IS NOT NULL AND env_name IS NULL)
        OR (kind = 'bearer' AND header_name IS NULL AND secret IS NOT NULL AND env_name IS NULL)
        OR (kind = 'env' AND env_name IS NOT NULL AND secret IS NOT NULL AND header_name IS NULL)
        OR (kind = 'oauth' AND secret IS NULL AND header_name IS NULL AND env_name IS NULL)
      )
    )`,
    `CREATE UNIQUE INDEX ${indexes.mcpServerAuthsByLabel}
      ON ${tables.mcpServerAuths} (mcp_server_id, label)`,
    // Lets a link name an auth together with its server, so the database refuses an auth bound to the wrong one.
    `CREATE UNIQUE INDEX ${indexes.mcpServerAuthsByIdServer}
      ON ${tables.mcpServerAuths} (id, mcp_server_id)`,

    // No default beyond the auth: a server enabled for a workspace is reachable by its agents.
    `CREATE TABLE ${tables.workspaceMcpServers} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      default_auth_id uuid,
      PRIMARY KEY (workspace_id, mcp_server_id),
      FOREIGN KEY (default_auth_id, mcp_server_id)
        REFERENCES ${tables.mcpServerAuths} (id, mcp_server_id)
    )`,
    // A null auth means "the auth this workspace defaults to for this server".
    `CREATE TABLE ${tables.agentMcpServers} (
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.mcpServers} (id) ON DELETE CASCADE,
      auth_id uuid,
      PRIMARY KEY (agent_id, mcp_server_id),
      FOREIGN KEY (auth_id, mcp_server_id)
        REFERENCES ${tables.mcpServerAuths} (id, mcp_server_id)
    )`,

    // One row per sign-in in flight. The verifier and the client secret are sealed by the repository, so a database read
    // cannot finish someone's login, and a sweeper deletes what expired.
    `CREATE TABLE ${tables.mcpOauthFlows} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      auth_id uuid NOT NULL REFERENCES ${tables.mcpServerAuths} (id) ON DELETE CASCADE,
      state text NOT NULL UNIQUE,
      verifier text NOT NULL,
      redirect_uri text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    )`,
    `CREATE INDEX ${indexes.mcpOauthFlowsByAuth} ON ${tables.mcpOauthFlows} (auth_id)`,
  ]
}

/**
 * What the container reported about itself. Beside the environment rather than in a table of its own: there is one report
 * per environment, each boot replaces it, and nothing reads it by anything but the environment id. `reported_at` is the
 * report's own instant, so it survives being stored in a different timezone than it was produced in.
 */
const reportedStateMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.devEnvironments} ADD COLUMN reported_state jsonb`,
  `ALTER TABLE ${schema.tables.devEnvironments} ADD COLUMN reported_at timestamptz`,
]

/**
 * Identity: who may sign in, what a role lets them do, and which sessions are live.
 *
 * Roles carry permissions through a table rather than an array column, matching how capabilities are linked everywhere
 * else here. Overrides are a grant or a deny per user per permission, because that is the whole feature: someone who
 * needs one more thing than their role allows, or one thing less.
 *
 * `sessions.authenticated_at` is the half-signed-in state. A password on its own opens a session that may only finish
 * the second factor or the forced password change, so "2FA is required and not set up yet" needs no second table.
 */
const authMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema
  // The role rows are written as literals rather than imported: version 40 drops the tables and the module that named
  // them, and a released migration is never edited.
  const adminRole = '00000000-0000-4000-8000-0000000000a1'
  const memberRole = '00000000-0000-4000-8000-0000000000a2'
  const memberGrants = ['workspaces.create', 'agents.create', 'environments.create']
    .map((permission) => `('${memberRole}', '${permission}')`)
    .join(', ')

  return [
    `CREATE TABLE ${tables.roles} (
      id uuid PRIMARY KEY,
      name text NOT NULL UNIQUE,
      description text NOT NULL DEFAULT '',
      -- The seeded admin: every permission, including ones that do not exist yet. Enumerating them would mean editing
      -- this row every time a route gains a check.
      grants_all boolean NOT NULL DEFAULT false,
      is_builtin boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE ${tables.rolePermissions} (
      role_id uuid NOT NULL REFERENCES ${tables.roles} (id) ON DELETE CASCADE,
      permission text NOT NULL,
      PRIMARY KEY (role_id, permission)
    )`,
    `CREATE TABLE ${tables.userPermissionOverrides} (
      user_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      permission text NOT NULL,
      -- false is a deny, and a deny beats the role: "less than the role" has to be expressible to be useful.
      allowed boolean NOT NULL,
      PRIMARY KEY (user_id, permission)
    )`,
    `CREATE TABLE ${tables.sessions} (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      -- NULL until the second factor and any forced password change are done.
      authenticated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    )`,
    `CREATE INDEX ${indexes.sessionsByUser} ON ${tables.sessions} (user_id)`,
    `CREATE TABLE ${tables.appSettings} (
      key text PRIMARY KEY,
      value jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,

    // Nullable because the seeded row owns every existing workspace, thread and agent before anyone signs in: the
    // installer gives it a name and a password, and the id — the whole identity of the owner — never changes.
    `ALTER TABLE ${tables.users}
      ADD COLUMN username text,
      ADD COLUMN password_hash text,
      ADD COLUMN role_id uuid REFERENCES ${tables.roles} (id),
      ADD COLUMN disabled boolean NOT NULL DEFAULT false,
      ADD COLUMN totp_secret text,
      ADD COLUMN totp_confirmed_at timestamptz,
      ADD COLUMN must_change_password boolean NOT NULL DEFAULT false`,
    `CREATE UNIQUE INDEX ${indexes.usersByUsername} ON ${tables.users} (username) WHERE username IS NOT NULL`,

    `INSERT INTO ${tables.roles} (id, name, description, grants_all, is_builtin) VALUES
      ('${adminRole}', 'admin', 'Everything, including the settings that decide who else may sign in.', true, true),
      ('${memberRole}', 'member', 'Can create their own workspaces, agents and environments.', false, true)`,
    `INSERT INTO ${tables.rolePermissions} (role_id, permission) VALUES ${memberGrants}`,

    // The owner of everything that already exists becomes the admin: an install that upgrades signs in without losing
    // access to what it made.
    `UPDATE ${tables.users} SET role_id = '${adminRole}' WHERE role_id IS NULL`,

    // Single-user is what this install was until now — no sign-in, one identity — so an existing database keeps
    // behaving exactly as it did, and enabling accounts is the change an admin makes deliberately.
    `INSERT INTO ${tables.appSettings} (key, value) VALUES
      ('single_user', 'true'::jsonb),
      ('require_two_factor', 'false'::jsonb)`,
  ]
}

/**
 * The order the workspaces are listed in. A position, not `updated_at`: the list is the user's arrangement, and it must
 * not reshuffle because a workspace was renamed. Existing rows backfill newest-first, which is the order the list showed
 * before anyone could drag one.
 */
const workspaceOrderMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `ALTER TABLE ${tables.workspaces} ADD COLUMN position integer NOT NULL DEFAULT 0`,
    `UPDATE ${tables.workspaces} AS w SET position = ranked.rn
      FROM (
        SELECT id, (row_number() OVER (PARTITION BY owner_id ORDER BY created_at DESC, id) - 1)::integer AS rn
        FROM ${tables.workspaces}
      ) AS ranked
      WHERE w.id = ranked.id`,
    `CREATE INDEX ${indexes.workspacesByOwnerOrder} ON ${tables.workspaces} (owner_id, position)`,
  ]
}

/**
 * At most one environment per workspace, in the database rather than only in the routes: a workspace is a container to
 * work in, with no picker to choose among several, so a second link would be a state nothing can read or undo. The
 * index is the rule; the repository creates the one row and `ensureEnvironments` seeds it for what predates this.
 */
const oneEnvironmentPerWorkspaceMigration = (schema: PostgresSchema): readonly string[] => [
  `CREATE UNIQUE INDEX ${schema.indexes.workspaceEnvironmentsOnePerWorkspace}
    ON ${schema.tables.workspaceEnvironments} (workspace_id)`,
]

/**
 * A credential the user owns, independent of the catalog it unlocks: `kind` decides which fields apply, and the check
 * makes that a row nobody can half-write. `expires_at` is nullable because "never" is a real choice; `value` is the
 * secret and is never read back over HTTP.
 */
const credentialsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.userCredentials} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('opencode-go', 'mcp')),
      name text NOT NULL,
      value text NOT NULL,
      expires_at timestamptz,
      email text,
      note text,
      mcp_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT user_credentials_fields CHECK (
        (kind = 'opencode-go' AND email IS NOT NULL AND mcp_id IS NULL)
        OR (kind = 'mcp' AND mcp_id IS NOT NULL AND email IS NULL)
      )
    )`,
    `CREATE INDEX ${indexes.userCredentialsByOwnerKind} ON ${tables.userCredentials} (owner_id, kind)`,
    // Not unique: several credentials may answer for one server, which is the point of keeping them apart from it.
    `CREATE INDEX ${indexes.userCredentialsByOwnerMcp} ON ${tables.userCredentials} (owner_id, mcp_id)`,
  ]
}

/**
 * MCP servers belong to the workspace whose container runs them, so the catalog-wide definition and its separate
 * credential rows are gone. `cwd` and `env` only mean anything inside one workspace's container, and the credential a
 * server authenticates with is now named on the server row itself. An agent keeps a selection, which is a list of ids
 * and nothing more: the configuration it points at lives with the workspace that owns it.
 *
 * Dropped in foreign-key order — the links first, then the credentials they named, then the definitions.
 */
const workspaceMcpMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `DROP TABLE ${tables.agentMcpServers}`,
    `DROP TABLE ${tables.workspaceMcpServers}`,
    `DROP TABLE ${tables.workspaceMcpCredentials}`,
    `DROP TABLE ${tables.mcpCredentials}`,
    `DROP TABLE ${tables.mcpServers}`,

    `CREATE TABLE ${tables.workspaceMcpServers} (
      id uuid PRIMARY KEY,
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      transport text NOT NULL CHECK (transport IN ('stdio', 'http')),
      command text,
      args text[] NOT NULL DEFAULT '{}',
      cwd text,
      url text,
      env jsonb NOT NULL DEFAULT '{}'::jsonb,
      mcp_id text,
      credential_id uuid REFERENCES ${tables.userCredentials} (id) ON DELETE SET NULL,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT workspace_mcp_servers_transport_target CHECK (
        (transport = 'stdio' AND command IS NOT NULL AND url IS NULL)
        OR (transport = 'http' AND url IS NOT NULL AND command IS NULL)
      )
    )`,
    // Two workspaces may each run a server called `files`; one workspace may not have two.
    `CREATE UNIQUE INDEX ${indexes.workspaceMcpServersByName}
      ON ${tables.workspaceMcpServers} (workspace_id, name)`,
    `CREATE TABLE ${tables.agentMcpServers} (
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      mcp_server_id uuid NOT NULL REFERENCES ${tables.workspaceMcpServers} (id) ON DELETE CASCADE,
      PRIMARY KEY (agent_id, mcp_server_id)
    )`,
  ]
}

/**
 * Providers: a key is a `user_credentials` row, because that is where a user's keys already live, and a workspace names
 * the ones it may spend. `provider_models` caches what upstream serves so a page load is not an upstream call, and the
 * two link tables hold the workspace's selection for the same reason the capability links do.
 *
 * The `user_credentials` check is replaced rather than left alone: an `opencode-go` key was required to name an email,
 * which was true when the only way to add one was the credentials page. A provider login is a label and a key, and the
 * account behind it is something the provider knows, not something the user is asked to copy.
 */
const providerMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema

  return [
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_fields`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_fields CHECK (
      (kind = 'opencode-go' AND mcp_id IS NULL)
      OR (kind = 'mcp' AND mcp_id IS NOT NULL AND email IS NULL)
    )`,

    `ALTER TABLE ${tables.workspaces} ADD COLUMN allow_all_models boolean NOT NULL DEFAULT false`,

    `CREATE TABLE ${tables.providerModels} (
      provider text NOT NULL,
      model_id text NOT NULL,
      name text NOT NULL,
      context_window integer,
      max_output integer,
      input_usd_per_million numeric(12, 6),
      output_usd_per_million numeric(12, 6),
      supports_reasoning boolean NOT NULL DEFAULT false,
      supports_tools boolean NOT NULL DEFAULT false,
      fetched_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (provider, model_id)
    )`,

    `CREATE TABLE ${tables.workspaceProviderLogins} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      credential_id uuid NOT NULL REFERENCES ${tables.userCredentials} (id) ON DELETE CASCADE,
      PRIMARY KEY (workspace_id, credential_id)
    )`,

    `CREATE TABLE ${tables.workspaceProviderModels} (
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      model_id text NOT NULL,
      PRIMARY KEY (workspace_id, model_id)
    )`,
  ]
}

/**
 * What an agent runs with: the stored key that pays for it, the model and how hard it thinks. The key and the model are
 * optional on the row; `agents/run-settings.ts` fills the gaps (the workspace's linked key, the default model) when a
 * run starts. Deleting a key leaves the agent without one rather than deleting the agent.
 */
const agentRunSettingsMigration = (schema: PostgresSchema): readonly string[] => [
  // The account email on a provider key is a note for telling keys apart, not something the provider needs. Requiring
  // it also made every key stored without one (the providers API did exactly that) a constraint violation.
  `ALTER TABLE ${schema.tables.userCredentials} DROP CONSTRAINT user_credentials_fields`,
  `ALTER TABLE ${schema.tables.userCredentials} ADD CONSTRAINT user_credentials_fields CHECK (
    (kind = 'opencode-go' AND mcp_id IS NULL)
    OR (kind = 'mcp' AND mcp_id IS NOT NULL AND email IS NULL)
  )`,
  `ALTER TABLE ${schema.tables.agents}
    ADD COLUMN credential_id uuid REFERENCES ${schema.tables.userCredentials} (id) ON DELETE SET NULL,
    ADD COLUMN model_id text,
    ADD COLUMN thinking_level text NOT NULL DEFAULT 'low'
      CHECK (thinking_level IN ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'))`,
]

/**
 * Give every default agent that still has no system prompt the starter one, so a fresh conversation behaves like a
 * working agent and a new agent's editor has something to start from. Prompts someone already wrote are left alone, and
 * the General agent's description stops claiming it has no instructions only while it still says so.
 */
const defaultPromptMigration = (schema: PostgresSchema): readonly string[] => [
  `UPDATE ${schema.tables.agents} SET system_prompt = ${literal(LEGACY_DEFAULT_SYSTEM_PROMPT)}, updated_at = now()
    WHERE is_default AND system_prompt = ''`,
  `UPDATE ${schema.tables.agents} SET description = ${literal(DEFAULT_AGENT_PROMPTED_DESCRIPTION)}
    WHERE id = ${literal(DEFAULT_AGENT_ID)} AND description = ${literal(DEFAULT_AGENT_DESCRIPTION)}`,
]

/** One conversation may run differently from its agent without changing the profile other conversations use. */
const threadRunSettingsMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.chatThreads}
    ADD COLUMN credential_id uuid REFERENCES ${schema.tables.userCredentials} (id) ON DELETE SET NULL,
    ADD COLUMN model_id text,
    ADD COLUMN thinking_level text
      CHECK (thinking_level IN ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'))`,
]

/** Prompts were superseded by skills; their grants and catalog have no remaining readers. */
const removePromptsMigration = (schema: PostgresSchema): readonly string[] => [
  `DELETE FROM ${schema.tables.rolePermissions} WHERE permission = 'prompts.manage'`,
  `DELETE FROM ${schema.tables.userPermissionOverrides} WHERE permission = 'prompts.manage'`,
  `DROP TABLE ${schema.tables.workspacePrompts}`,
  `DROP TABLE ${schema.tables.agentPrompts}`,
  `DROP TABLE ${schema.tables.prompts}`,
]

/** Move the profile prompt to an append-only field and remove only the unchanged legacy starter copy. */
const agentPromptAppendMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.agents} RENAME COLUMN system_prompt TO system_prompt_append`,
  `UPDATE ${schema.tables.agents} SET system_prompt_append = ''
    WHERE system_prompt_append = ${literal(LEGACY_DEFAULT_SYSTEM_PROMPT)}`,
]

/** General now has a container for skills and MCP servers; preserve any description the user changed. */
const generalEnvironmentDescriptionMigration = (schema: PostgresSchema): readonly string[] => [
  `UPDATE ${schema.tables.workspaces} SET description = ${literal(DEFAULT_WORKSPACE_DESCRIPTION)}, updated_at = now()
    WHERE is_default AND description = ${literal(LEGACY_DEFAULT_WORKSPACE_DESCRIPTION)}`,
]

/** Stable host ports for Remote-SSH, and the owner's public keys delivered to each container at start and on change. */
const sshAccessMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.devEnvironments} ADD COLUMN ssh_port integer UNIQUE`,
  `CREATE TABLE ${schema.tables.userSshKeys} (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES ${schema.tables.users} (id) ON DELETE CASCADE,
    name text NOT NULL,
    public_key text NOT NULL,
    fingerprint text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX ${schema.indexes.userSshKeysByOwner}
    ON ${schema.tables.userSshKeys} (owner_id, created_at)`,
]

/**
 * A Brave Search key is a credential kind of its own: it belongs to the install's search backend, not to a provider
 * account or an MCP server, so it names no other field. The kind and field lists are rewritten rather than extended
 * because they are check constraints, and a released migration is never edited. The `provider` clauses are migration
 * 35's, carried forward verbatim: replacing a constraint replaces all of it, so the kinds that were legal before stay
 * legal after.
 */
const searchKeyMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema

  return [
    // Both constraints are named without the schema prefix: migration 24 re-added them that way, so that is the name
    // this one has to drop.
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_kind_check`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_kind_check
      CHECK (kind IN ('provider', 'mcp', 'github-token', 'brave-search'))`,
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_fields`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_fields CHECK (
      (kind = 'provider' AND provider IS NOT NULL AND billing IS NOT NULL AND email IS NULL AND mcp_id IS NULL)
      OR (kind = 'mcp' AND provider IS NULL AND billing IS NULL AND email IS NULL AND mcp_id IS NOT NULL)
      OR (kind = 'github-token' AND provider IS NULL AND billing IS NULL AND email IS NULL AND mcp_id IS NULL)
      OR (kind = 'brave-search' AND provider IS NULL AND billing IS NULL AND email IS NULL AND mcp_id IS NULL)
    )`,
  ]
}

/** Desired apt/npm packages, edited independently of the container's last reported state. */
const persistentToolingMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.devEnvironments} ADD COLUMN tooling jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE ${schema.tables.userCredentials} DROP CONSTRAINT ${schema.prefix}user_credentials_kind_check`,
  `ALTER TABLE ${schema.tables.userCredentials} ADD CONSTRAINT user_credentials_kind_check
    CHECK (kind IN ('opencode-go', 'mcp', 'github-token'))`,
  `ALTER TABLE ${schema.tables.userCredentials} DROP CONSTRAINT user_credentials_fields`,
  `ALTER TABLE ${schema.tables.userCredentials} ADD CONSTRAINT user_credentials_fields CHECK (
    (kind = 'opencode-go' AND mcp_id IS NULL)
    OR (kind = 'mcp' AND mcp_id IS NOT NULL AND email IS NULL)
    OR (kind = 'github-token' AND mcp_id IS NULL AND email IS NULL)
  )`,
  `ALTER TABLE ${schema.tables.users}
    ADD COLUMN git_name text,
    ADD COLUMN git_email text`,
]

/** Sub agents reuse agent rows and grants, and are callable only by linked parent agents. */
const subagentMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `ALTER TABLE ${tables.agents} ADD COLUMN kind text NOT NULL DEFAULT 'agent'
      CHECK (kind IN ('agent', 'subagent'))`,
    `CREATE TABLE ${tables.subagentCallers} (
      subagent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      PRIMARY KEY (subagent_id, agent_id)
    )`,
    `CREATE INDEX ${indexes.subagentCallersByAgent} ON ${tables.subagentCallers} (agent_id, subagent_id)`,
    `CREATE TABLE ${tables.delegations} (
      id uuid PRIMARY KEY,
      parent_thread_id uuid NOT NULL REFERENCES ${tables.chatThreads} (id) ON DELETE CASCADE,
      parent_conversation_id bigint NOT NULL,
      parent_task_id bigint NOT NULL,
      parent_call_id text NOT NULL,
      subagent_id uuid NOT NULL REFERENCES ${tables.agents} (id),
      child_conversation_id bigint NOT NULL UNIQUE,
      status text NOT NULL CHECK (status IN ('running', 'done', 'failed')),
      worktree_path text,
      worktree_branch text,
      result_summary text,
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz
    )`,
    `CREATE INDEX ${indexes.delegationsByThread} ON ${tables.delegations} (parent_thread_id, started_at)`,
    `CREATE INDEX ${indexes.delegationsByStatus} ON ${tables.delegations} (status, started_at)`,
  ]
}

/** A sub agent's default model and thinking level use the existing run-setting columns; its model ceiling is new. */
const subagentModelsMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.agents} ADD COLUMN allowed_models text[]`,
  `ALTER TABLE ${schema.tables.agents} ADD CONSTRAINT subagent_model_settings CHECK (
    kind = 'agent' OR (
      model_id IS NOT NULL
      AND allowed_models IS NOT NULL
      AND cardinality(allowed_models) > 0
      AND model_id = ANY(allowed_models)
    )
  )`,
]

/** Automatic titles never replace a person's title; the entry marker makes regeneration idempotent. */
const automaticTitlesMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.chatThreads} ADD COLUMN title_source text NOT NULL DEFAULT 'auto'
    CHECK (title_source IN ('user', 'auto'))`,
  `UPDATE ${schema.tables.chatThreads} SET title_source = 'user' WHERE title IS NOT NULL`,
  `ALTER TABLE ${schema.tables.chatThreads} ADD COLUMN auto_title_entry_id bigint`,
]

/**
 * The text a conversation started with, kept by conversation rather than by thread: a delegation's child conversation
 * has no thread row, and a conversation may run under more than one agent (switching), each with its own append.
 */
const promptSnapshotMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema

  return [
    `CREATE TABLE ${tables.conversationPrompts} (
      conversation_id bigint PRIMARY KEY,
      system_prompt text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE ${tables.conversationAgentPrompts} (
      conversation_id bigint NOT NULL,
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      system_prompt_append text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (conversation_id, agent_id)
    )`,
  ]
}

/**
 * The tables Cake used to keep pi-durable's log in. `chord-postgres` now owns that state in a Postgres schema of its own,
 * so these are dropped rather than migrated: the owner decided the existing durable data is disposable. `IF EXISTS`
 * because a database created after the switch never had them.
 *
 * The names are literals because the code that generated them is gone; this migration is the only place that still
 * needs to know them. `durable_schema` is not among them: it is the migration ledger, still in use.
 */
const LEGACY_DURABLE_TABLES = [
  'metadata',
  'record_ids',
  'conversations',
  'entries',
  'tasks',
  'submissions',
  'documents',
  'document_revisions',
] as const

/**
 * Cake's own rows that name a conversation go with the log: a thread whose entries are gone opens to nothing and cannot
 * be continued. Children before parents, although `subagent_callers` would also cascade from `chat_threads`.
 */
const conversationRowTables = (schema: PostgresSchema): readonly string[] => [
  schema.tables.subagentCallers,
  schema.tables.delegations,
  schema.tables.conversationAgentPrompts,
  schema.tables.conversationPrompts,
  schema.tables.chatThreads,
]

const dropDurableLogMigration = (schema: PostgresSchema): readonly string[] => [
  ...LEGACY_DURABLE_TABLES.map(
    (name) => `DROP TABLE IF EXISTS ${quote(`${schema.prefix}durable_${name}`)} CASCADE`,
  ),
  ...conversationRowTables(schema).map((table) => `DELETE FROM ${table}`),
]

/**
 * What every model call used and cost, and the optional monthly cap of a workspace.
 *
 * The ledger is keyed by the entry that produced the call, which is what makes writing it idempotent: a commit observed
 * twice inserts nothing the second time. Cost is stored rather than derived, because a price change must not rewrite
 * last month's bill, and `cost_usd` is `null` for a call the catalog could not price — a zero would read as "free".
 * Nothing references `chat_threads`: a conversation keeps its spend when its thread is archived or the log is reset.
 */
const usageMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.usageCalls} (
      conversation_id bigint NOT NULL,
      entry_id bigint NOT NULL,
      call_index integer NOT NULL,
      workspace_id uuid NOT NULL REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      agent_id uuid REFERENCES ${tables.agents} (id) ON DELETE SET NULL,
      provider text NOT NULL,
      model text NOT NULL,
      input bigint NOT NULL,
      output bigint NOT NULL,
      cache_read bigint NOT NULL,
      cache_write bigint NOT NULL,
      reasoning integer,
      billed_tokens bigint NOT NULL,
      cost_usd numeric(16, 8),
      recorded_at timestamptz NOT NULL,
      PRIMARY KEY (conversation_id, entry_id, call_index)
    )`,
    `CREATE INDEX ${indexes.usageCallsByWorkspace} ON ${tables.usageCalls} (workspace_id, recorded_at)`,
    `CREATE TABLE ${tables.workspaceBudgets} (
      workspace_id uuid PRIMARY KEY REFERENCES ${tables.workspaces} (id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('usd', 'tokens')),
      amount numeric(18, 4) NOT NULL CHECK (amount > 0),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
  ]
}

/**
 * A provider login is any pi-ai provider, not only OpenCode Go: the row now names the provider, carries the login's
 * non-secret settings as JSON, and records the billing kind usage is accounted in. `kind` becomes the generic
 * `provider`, because the provider id and not the kind is what says whose catalog and endpoint the key reaches.
 *
 * Rows written before this migration are converted rather than dropped or left to violate the new check: a stored
 * `opencode-go` key becomes a login of that provider, billed as the subscription it is, and the account email it was
 * once filed under moves into `config` — a `provider` row may not keep the `email` column, and nothing reads it back
 * from there any more. The sealed key is not touched, so every converted key still opens to what the user stored.
 */
const providerLoginMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema

  return [
    `ALTER TABLE ${tables.userCredentials}
      ADD COLUMN provider text,
      ADD COLUMN config jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN billing text`,
    // `userCredentials.kind` has carried an explicit name since the GitHub-token kind was added; the `provider` kind
    // widens it rather than replacing the field.
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_kind_check`,
    // Both checks go before the conversion, because a converted row is refused by the old ones (`provider` is not a
    // kind they know) and the whole migration is one transaction, so nothing observes the table unguarded.
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_fields`,
    // The email is a label the old page asked for; it becomes login metadata, and the key itself stays sealed as it was.
    `UPDATE ${tables.userCredentials}
        SET kind = 'provider',
            provider = 'opencode-go',
            billing = 'subscription',
            config = CASE
              WHEN email IS NULL THEN config
              ELSE jsonb_set(config, '{email}', to_jsonb(email))
            END,
            email = NULL
      WHERE kind = 'opencode-go'`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_billing_check
      CHECK (billing IS NULL OR billing IN ('metered', 'subscription'))`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_kind_check
      CHECK (kind IN ('provider', 'mcp', 'github-token'))`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_fields CHECK (
      (kind = 'provider' AND provider IS NOT NULL AND billing IS NOT NULL AND email IS NULL AND mcp_id IS NULL)
      OR (kind = 'mcp' AND provider IS NULL AND billing IS NULL AND email IS NULL AND mcp_id IS NOT NULL)
      OR (kind = 'github-token' AND provider IS NULL AND billing IS NULL AND email IS NULL AND mcp_id IS NULL)
    )`,
  ]
}

/**
 * Cake is single-user. The role tables, the columns only they filled and the single-user switch are gone, and so are the
 * rows of any account that is not the seeded owner — sessions, provider credentials and SSH keys cascade from `users`.
 *
 * A second account could never be created through the product (the route that would have made one refused), so a row
 * that is not the owner can only have been written by hand. The tables that a person owns are not cascaded, so this
 * deletes nothing of theirs and fails loudly instead of guessing which of their rows to keep.
 */
const singleUserMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema

  return [
    `DELETE FROM ${tables.users} WHERE id <> ${literal(LOCAL_USER_ID)}`,
    `ALTER TABLE ${tables.users}
      DROP COLUMN role_id,
      DROP COLUMN disabled,
      DROP COLUMN must_change_password`,
    `DROP TABLE ${tables.rolePermissions}`,
    `DROP TABLE ${tables.userPermissionOverrides}`,
    `DROP TABLE ${tables.roles}`,
    `DELETE FROM ${tables.appSettings} WHERE key = 'single_user'`,
  ]
}

/**
 * The model every run falls back to: cheap, fast and reasoning, on the account every install starts with. A key of the
 * merged list (`vendor:slug`), because a model, not a key, decides who pays for it.
 */
export const DEFAULT_MODEL_KEY = 'deepseek:deepseek-v4.1-flash'

/**
 * Provider accounts replace "a credential of kind provider", and every key that used to be linked to one workspace becomes
 * an install-wide account. Nothing is converted but the accounts themselves: the per-workspace selection is dropped (it has
 * no meaning when a model, not a key, decides who pays), and a stored `model_id` is cleared because it names the old
 * provider-qualified id rather than a key of the merged list. The sealed secrets are copied verbatim — same box, same
 * `SECRET_KEY` — so every converted key still opens to what the user stored.
 */
const providerAccountsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.providerAccounts} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      provider text NOT NULL,
      label text NOT NULL,
      auth_method text NOT NULL CHECK (auth_method IN ('api-key', 'oauth', 'token')),
      billing text NOT NULL CHECK (billing IN ('metered', 'subscription', 'personal')),
      secret text NOT NULL,
      refresh text,
      expires_at timestamptz,
      config jsonb NOT NULL DEFAULT '{}'::jsonb,
      oauth_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'unverified', 'needs-reauth')),
      status_reason text,
      model_cache jsonb NOT NULL DEFAULT '[]'::jsonb,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (owner_id, provider, label)
    )`,
    `CREATE INDEX ${indexes.providerAccountsByOwner} ON ${tables.providerAccounts} (owner_id, created_at)`,

    `CREATE TABLE ${tables.oauthFlows} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id) ON DELETE CASCADE,
      provider text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('paste', 'device')),
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete', 'failed')),
      state text UNIQUE,
      verifier text,
      device_code text,
      verification_uri text,
      user_code text,
      interval_seconds integer NOT NULL DEFAULT 5,
      account_id uuid,
      detail text,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    )`,

    `CREATE TABLE ${tables.modelSettings} (
      model_key text PRIMARY KEY,
      active boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE ${tables.modelRoutes} (model_key text PRIMARY KEY, updated_at timestamptz NOT NULL DEFAULT now())`,
    `CREATE TABLE ${tables.modelRouteTiers} (
      model_key text NOT NULL REFERENCES ${tables.modelRoutes} (model_key) ON DELETE CASCADE,
      tier integer NOT NULL,
      strategy text NOT NULL CHECK (strategy IN ('single', 'failover', 'round-robin')),
      PRIMARY KEY (model_key, tier)
    )`,
    `CREATE TABLE ${tables.modelRouteAccounts} (
      model_key text NOT NULL,
      tier integer NOT NULL,
      account_id uuid NOT NULL REFERENCES ${tables.providerAccounts} (id) ON DELETE CASCADE,
      position integer NOT NULL,
      PRIMARY KEY (model_key, tier, account_id),
      FOREIGN KEY (model_key, tier) REFERENCES ${tables.modelRouteTiers} (model_key, tier) ON DELETE CASCADE
    )`,

    `CREATE TABLE ${tables.accountQuota} (
      account_id uuid NOT NULL REFERENCES ${tables.providerAccounts} (id) ON DELETE CASCADE,
      model_key text NOT NULL DEFAULT '',
      state text NOT NULL CHECK (state IN ('ok', 'exhausted', 'unknown')),
      -- "window" is a reserved word in Postgres, so it is quoted wherever it is named.
      "window" text,
      resets_at timestamptz,
      source text NOT NULL CHECK (source IN ('meter', 'header', 'error', 'manual')),
      detail text,
      last_error text,
      last_error_at timestamptz,
      observed_at timestamptz NOT NULL,
      PRIMARY KEY (account_id, model_key)
    )`,

    `ALTER TABLE ${tables.usageCalls}
      ADD COLUMN account_id uuid REFERENCES ${tables.providerAccounts} (id) ON DELETE SET NULL,
      ADD COLUMN estimated boolean NOT NULL DEFAULT false,
      ADD COLUMN failovers integer NOT NULL DEFAULT 0,
      ADD COLUMN attempts jsonb NOT NULL DEFAULT '[]'::jsonb`,
    `CREATE INDEX ${indexes.usageCallsByAccount} ON ${tables.usageCalls} (account_id, recorded_at)`,

    // The one part of the old shape worth keeping: the accounts, with their ciphertext untouched.
    `INSERT INTO ${tables.providerAccounts}
      (id, owner_id, provider, label, auth_method, billing, secret, config, status, created_at, updated_at)
      SELECT id, owner_id, COALESCE(provider, 'opencode-go'), COALESCE(name, provider, 'key'), 'api-key',
        CASE WHEN billing = 'subscription' THEN 'subscription' ELSE 'metered' END,
        value, COALESCE(config, '{}'::jsonb), 'ok', created_at, updated_at
      FROM ${tables.userCredentials}
      WHERE kind = 'provider'`,
    // A converted row is one the account table now owns. Deleting it also nulls every `credential_id` that named it, which
    // is correct: an agent no longer names the key that pays for it.
    `DELETE FROM ${tables.userCredentials} WHERE kind = 'provider'`,
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_fields`,
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_kind_check`,
    `ALTER TABLE ${tables.userCredentials} DROP CONSTRAINT user_credentials_billing_check`,
    `ALTER TABLE ${tables.userCredentials}
      DROP COLUMN provider,
      DROP COLUMN billing,
      DROP COLUMN config`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_kind_check
      CHECK (kind IN ('mcp', 'github-token', 'brave-search'))`,
    `ALTER TABLE ${tables.userCredentials} ADD CONSTRAINT user_credentials_fields CHECK (
      (kind = 'mcp' AND mcp_id IS NOT NULL AND email IS NULL)
      OR (kind = 'github-token' AND mcp_id IS NULL AND email IS NULL)
      OR (kind = 'brave-search' AND mcp_id IS NULL AND email IS NULL)
    )`,

    // `credential_id` on an agent and on a conversation stays as the id the user last picked, but it no longer points at
    // anything: which account pays is a property of the model now, and the id it used to hold named a `user_credentials`
    // row that no longer exists. Dropping the reference keeps an old value harmless instead of refusing it.
    `ALTER TABLE ${tables.agents} DROP CONSTRAINT IF EXISTS ${quote(`${schema.prefix}agents_credential_id_fkey`)}`,
    `ALTER TABLE ${tables.chatThreads} DROP CONSTRAINT IF EXISTS ${quote(`${schema.prefix}chat_threads_credential_id_fkey`)}`,

    `DROP TABLE ${tables.workspaceProviderModels}`,
    `DROP TABLE ${tables.workspaceProviderLogins}`,
    `DROP TABLE ${tables.providerModels}`,
    `ALTER TABLE ${tables.workspaces} DROP COLUMN allow_all_models`,

    // A model id is a key of the merged list now (`vendor:slug`), not a provider-qualified catalog id. Carrying the old
    // values over would only make every agent name a model that does not exist; clearing them falls back to the default.
    `UPDATE ${tables.chatThreads} SET model_id = NULL WHERE model_id IS NOT NULL`,
    `UPDATE ${tables.agents} SET model_id = NULL WHERE kind = 'agent' AND model_id IS NOT NULL`,
    // A sub agent may not be without a model, so it gets the install's default one and a ceiling of exactly it.
    `UPDATE ${tables.agents}
      SET model_id = ${literal(DEFAULT_MODEL_KEY)},
          allowed_models = ARRAY[${literal(DEFAULT_MODEL_KEY)}]
      WHERE kind = 'subagent'`,
  ]
}

/**
 * Environments stand on their own: a named place with a container and a working folder, created in Settings and named by
 * a project or a conversation.
 *
 * `dev_environments` already was one row per container; it is renamed rather than rebuilt, so an install keeps the images,
 * tooling and SSH ports it had. What goes are the two links that made an environment a property of a workspace or an
 * agent: a workspace is a scope for conversations, and an agent is a profile, not a place. The `kind` column is the
 * discriminator #124 adds registered hosts to; only the kind Cake provisions exists today, so the check names it.
 *
 * `projects.environment_id` refuses a delete (the route answers 409 first) because a project whose place disappeared
 * would silently point at a folder nobody can reach; a conversation's own environment is a choice per chat, so it is set
 * to NULL instead. Existing rows are converted: every project names its workspace's environment, and every thread outside
 * General names the one it already ran in. General's threads keep NULL, which is today's behaviour for them.
 */
const environmentsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `ALTER TABLE ${tables.devEnvironments} RENAME TO ${tables.environments.replaceAll('"', '')}`,
    `ALTER INDEX ${indexes.devEnvironmentsByOwner} RENAME TO ${indexes.environmentsByOwner.replaceAll('"', '')}`,
    `ALTER TABLE ${tables.environments}
      ADD COLUMN kind text NOT NULL DEFAULT 'docker-container'
        CHECK (kind IN ('docker-container')),
      ADD COLUMN folder text NOT NULL DEFAULT '/home/dev/workspace'`,
    // The working root is what a conversation's cwd is resolved against, so an empty one would mean "the host's /".
    `ALTER TABLE ${tables.environments} ADD CONSTRAINT ${schema.prefix}environments_folder_absolute
      CHECK (folder ~ '^/')`,

    `ALTER TABLE ${tables.projects} ADD COLUMN environment_id uuid REFERENCES ${tables.environments} (id)
      ON DELETE RESTRICT`,
    `UPDATE ${tables.projects} AS p SET environment_id = link.environment_id
      FROM ${tables.workspaceEnvironments} link
      WHERE link.workspace_id = p.workspace_id`,
    `CREATE INDEX ${indexes.projectsByEnvironment} ON ${tables.projects} (environment_id)`,

    `ALTER TABLE ${tables.chatThreads} ADD COLUMN environment_id uuid REFERENCES ${tables.environments} (id)
      ON DELETE SET NULL`,
    `UPDATE ${tables.chatThreads} AS t SET environment_id = link.environment_id
      FROM ${tables.workspaceEnvironments} link
      JOIN ${tables.workspaces} w ON w.id = link.workspace_id
      WHERE link.workspace_id = t.workspace_id AND NOT w.is_default`,

    `DROP TABLE ${tables.workspaceEnvironments}`,
    `DROP TABLE ${tables.agentEnvironments}`,
  ]
}

/**
 * Global agents: a profile with no workspace of its own, visible to every workspace of its owner.
 *
 * `workspace_id` becomes nullable and `NULL` is what says "global"; `owner_id` is copied from the workspace so a global
 * row has an owner once the workspace is gone. `callable_by_all` lets a seeded sub agent be called from any workspace
 * without a `subagent_callers` row per pair. The seeded Build/Plan/Explore rows come from `agents/global-defaults.ts`, the
 * same statements boot runs, so the two can never disagree.
 *
 * The conversion at the end deletes the per-workspace seeds a released Cake wrote: a Build or Plan that still matches
 * its seed exactly is removed, and its threads, its callers, the items it created and the spend attributed to it are
 * repointed at the owner's global equivalent. A row someone edited — a renamed profile, an added grant, a changed
 * instruction — stays workspace-owned.
 */
const globalAgentsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema
  const conversion = `cake_global_agents_conversion`
  const planTools = `ARRAY[${GLOBAL_PLAN_TOOL_NAMES.map(literal).join(', ')}]`
  // A Build is the seed only while it is the workspace's untouched default: no granted tool, skill or server of its
  // own, and the exact description and instructions the seed wrote. There is no environment clause: 43 dropped
  // `agent_environments`, so an agent no longer names a place to differ by.
  const untouchedBuild = `a.name = ${literal(WORKSPACE_AGENT_NAME)} AND a.kind = 'agent' AND a.is_default
      AND a.allow_all AND a.instructions = ''
      AND a.description = ${literal(WORKSPACE_AGENT_DESCRIPTION)}
      AND NOT EXISTS (SELECT 1 FROM ${tables.agentTools} t WHERE t.agent_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM ${tables.agentSkills} s WHERE s.agent_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM ${tables.agentMcpServers} m WHERE m.agent_id = a.id)`
  // A Plan is the seed only while it carries exactly the seeded grants: one added tool makes it a person's agent.
  const untouchedPlan = `a.name = ${literal(PLAN_AGENT_NAME)} AND a.kind = 'agent' AND NOT a.is_default
      AND NOT a.allow_all AND a.instructions = ${literal(PLAN_AGENT_INSTRUCTIONS)}
      AND a.description = ${literal(PLAN_AGENT_DESCRIPTION)}
      AND (SELECT count(*) FROM ${tables.agentTools} t WHERE t.agent_id = a.id) = ${GLOBAL_PLAN_TOOL_NAMES.length}
      AND NOT EXISTS (
        SELECT 1 FROM ${tables.agentTools} t JOIN ${tables.tools} tool ON tool.id = t.tool_id
        WHERE t.agent_id = a.id AND (tool.owner_id <> a.owner_id OR NOT (tool.name = ANY(${planTools})))
      )`

  return [
    `ALTER TABLE ${tables.agents} ALTER COLUMN workspace_id DROP NOT NULL`,
    `ALTER TABLE ${tables.agents} ADD COLUMN owner_id uuid REFERENCES ${tables.users} (id)`,
    // Every row predates global agents, so every row has a workspace to copy the owner from.
    `UPDATE ${tables.agents} a SET owner_id = w.owner_id
      FROM ${tables.workspaces} w WHERE a.workspace_id = w.id`,
    `ALTER TABLE ${tables.agents} ALTER COLUMN owner_id SET NOT NULL`,
    `ALTER TABLE ${tables.agents} ADD COLUMN callable_by_all boolean NOT NULL DEFAULT false`,
    `CREATE UNIQUE INDEX ${indexes.oneGlobalDefaultAgent} ON ${tables.agents} (owner_id)
      WHERE is_default AND workspace_id IS NULL`,
    // The global rows must exist before the conversion has somewhere to point.
    ...globalAgentSeedStatements(schema, 'workspace_id'),
    `DROP TABLE IF EXISTS ${conversion}`,
    `CREATE TEMPORARY TABLE ${conversion} AS
      SELECT a.id AS old_id, g.id AS global_id
      FROM ${tables.agents} a
      JOIN ${tables.workspaces} w ON w.id = a.workspace_id AND NOT w.is_default
      JOIN ${tables.agents} g ON g.owner_id = a.owner_id AND g.workspace_id IS NULL
        AND g.kind = 'agent' AND g.name = a.name
      WHERE (${untouchedBuild}) OR (${untouchedPlan})`,
    `UPDATE ${tables.chatThreads} t SET agent_id = c.global_id
      FROM ${conversion} c WHERE t.agent_id = c.old_id`,
    `INSERT INTO ${tables.subagentCallers} (subagent_id, agent_id)
      SELECT caller.subagent_id, c.global_id FROM ${tables.subagentCallers} caller
      JOIN ${conversion} c ON c.old_id = caller.agent_id
      ON CONFLICT DO NOTHING`,
    `DELETE FROM ${tables.subagentCallers} caller USING ${conversion} c WHERE caller.agent_id = c.old_id`,
    `UPDATE ${tables.projectItems} item SET created_by_agent_id = c.global_id
      FROM ${conversion} c WHERE item.created_by_agent_id = c.old_id`,
    `UPDATE ${tables.usageCalls} call SET agent_id = c.global_id
      FROM ${conversion} c WHERE call.agent_id = c.old_id`,
    `DELETE FROM ${tables.agents} a USING ${conversion} c WHERE a.id = c.old_id`,
    `DROP TABLE ${conversion}`,
  ]
}

/**
 * Work that arrives without a person. A trigger belongs to a **project** (`project_id`, nullable) and never to a
 * workspace: a project-less trigger names an environment the way a project-less conversation does, and its
 * conversations land in the owner's default workspace. It has an agent, a message template, and a target that says
 * whether a fire opens a conversation or appends to one.
 *
 * `config` is per kind: `{}` for a webhook (its secret is the sealed column), `{cron, timeZone}` for a schedule, and
 * `{source, repo}` for a poll. `next_due_at` is what the ticker reads and claims; `cursor` is whatever the kind has
 * to remember between fires (an ETag, the last release it saw).
 *
 * `trigger_runs` is both the history the panel shows and the durable half of firing: a unique `(trigger_id, dedupe_key)`
 * makes a redelivery a no-op, and the row's status is what a restart sweeps. `granted_tools` is the creating agent's
 * tool set at the moment it made the trigger; `chat_threads.tool_allowlist` is what narrows the fired conversation.
 */
const triggersMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables, indexes } = schema

  return [
    `CREATE TABLE ${tables.triggers} (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES ${tables.users} (id),
      -- What the work is about. NULL is a trigger with no project, like a chat without one.
      project_id uuid REFERENCES ${tables.projects} (id) ON DELETE CASCADE,
      environment_id uuid REFERENCES ${tables.environments} (id) ON DELETE SET NULL,
      agent_id uuid NOT NULL REFERENCES ${tables.agents} (id) ON DELETE CASCADE,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      kind text NOT NULL CHECK (kind IN ('webhook', 'schedule', 'poll')),
      config jsonb NOT NULL DEFAULT '{}'::jsonb,
      message_template text NOT NULL,
      target text NOT NULL DEFAULT 'new' CHECK (target IN ('new', 'append')),
      -- The conversation an append trigger writes into. No foreign key: the thread may be archived or deleted.
      thread_id uuid,
      enabled boolean NOT NULL DEFAULT false,
      -- Which agent built this row, and what it may do: NULL on both means a person built it.
      created_by_agent_id uuid REFERENCES ${tables.agents} (id) ON DELETE SET NULL,
      granted_tools text[],
      -- A webhook's secret, sealed with the install's key. Never a plaintext column, and never logged.
      secret_sealed text,
      next_due_at timestamptz,
      cursor jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      archived_at timestamptz,
      -- A target that appends has a thread, and a new-conversation trigger has none.
      CONSTRAINT ${schema.prefix}triggers_append_thread
        CHECK (target <> 'append' OR thread_id IS NOT NULL)
    )`,
    `CREATE INDEX ${indexes.triggersByProject} ON ${tables.triggers} (project_id, archived_at, name)`,
    // The ticker's whole query: the few enabled rows whose time has come.
    `CREATE INDEX ${indexes.triggersDue} ON ${tables.triggers} (next_due_at)
      WHERE enabled AND next_due_at IS NOT NULL`,
    `CREATE TABLE ${tables.triggerRuns} (
      id uuid PRIMARY KEY,
      trigger_id uuid NOT NULL REFERENCES ${tables.triggers} (id) ON DELETE CASCADE,
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      status text NOT NULL CHECK (status IN ('queued', 'running', 'ok', 'failed', 'skipped')),
      event jsonb NOT NULL DEFAULT '{}'::jsonb,
      thread_id uuid,
      message text NOT NULL DEFAULT '',
      error text,
      dedupe_key text NOT NULL
    )`,
    `CREATE UNIQUE INDEX ${indexes.triggerRunsDedupe} ON ${tables.triggerRuns} (trigger_id, dedupe_key)`,
    `CREATE INDEX ${indexes.triggerRunsByTrigger}
      ON ${tables.triggerRuns} (trigger_id, started_at DESC)`,
    // What a fired conversation may be offered: the creating agent's tools, frozen at the moment it built the trigger.
    `ALTER TABLE ${tables.chatThreads} ADD COLUMN tool_allowlist text[]`,
  ]
}

/**
 * How much a conversation asks before a tool call runs: `ask` (the default) obeys the approval policy, `yolo` runs
 * every call that would need an approval without asking. It is a column rather than a document because the gate reads
 * it for each call, and a sub agent has no row of its own: it inherits its parent thread's mode through the delegation.
 */
const permissionModeMigration = (schema: PostgresSchema): readonly string[] => [
  `ALTER TABLE ${schema.tables.chatThreads} ADD COLUMN permission_mode text NOT NULL DEFAULT 'ask'
    CONSTRAINT ${schema.prefix}chat_threads_permission_mode CHECK (permission_mode IN ('ask', 'yolo'))`,
]

/** Ordered schema history: a released version is never edited, a change appends one. */
export const MIGRATIONS: readonly { version: number; statements: (schema: PostgresSchema) => readonly string[] }[] = [
  // Versions 1, 3 and 8 created and repaired the durable log's tables, which no longer exist. They are gone from the list
  // rather than edited: a database that applied them keeps its ledger row, and a new one has nothing to create.
  { version: 2, statements: platformMigration },
  { version: 4, statements: workspaceMigration },
  { version: 5, statements: archiveMigration },
  { version: 6, statements: capabilityMigration },
  { version: 7, statements: capabilityLinkMigration },
  { version: 9, statements: environmentMigration },
  { version: 10, statements: reportedStateMigration },
  { version: 11, statements: authMigration },
  { version: 12, statements: workspaceOrderMigration },
  { version: 13, statements: oneEnvironmentPerWorkspaceMigration },
  { version: 14, statements: credentialsMigration },
  { version: 15, statements: workspaceMcpMigration },
  { version: 16, statements: providerMigration },
  { version: 17, statements: agentRunSettingsMigration },
  { version: 18, statements: defaultPromptMigration },
  { version: 19, statements: threadRunSettingsMigration },
  { version: 20, statements: removePromptsMigration },
  { version: 21, statements: agentPromptAppendMigration },
  { version: 22, statements: generalEnvironmentDescriptionMigration },
  { version: 23, statements: sshAccessMigration },
  { version: 24, statements: persistentToolingMigration },
  { version: 25, statements: subagentMigration },
  { version: 26, statements: subagentModelsMigration },
  { version: 27, statements: automaticTitlesMigration },
  { version: 28, statements: promptSnapshotMigration },
  { version: 29, statements: dropDurableLogMigration },
  { version: 30, statements: conversationStateMigration },
  { version: 31, statements: conversationTodosMigration },
  { version: 32, statements: threadStopReasonsMigration },
  // 33 comes after 32 because the two features merged in that order: a database that applied one must not read the
  // other's version as already applied.
  { version: 33, statements: projectsMigration },
  { version: 34, statements: usageMigration },
  { version: 35, statements: providerLoginMigration },
  // 36 comes after 35 because the two features merged in that order: a database that applied one must not read the
  // other's version as already applied.
  { version: 36, statements: searchKeyMigration },
  // Our own migrations come after everything main already applied: a version on main is never renumbered or reordered.
  { version: 37, statements: approvalPolicyMigration },
  { version: 38, statements: artifactsMigration },
  { version: 39, statements: shareLinksMigration },
  { version: 40, statements: singleUserMigration },
  // 41 comes after 40 because the two features merged in that order: a database that applied one must not read the
  // other's version as already applied.
  { version: 41, statements: mcpServerCatalogMigration },
  { version: 42, statements: providerAccountsMigration },
  { version: 43, statements: environmentsMigration },
  // 44 comes after 43 because the two features merged in that order: a database that applied one must not read the
  // other's version as already applied.
  { version: 44, statements: globalAgentsMigration },
  { version: 45, statements: projectOverridesMigration },
  { version: 46, statements: triggersMigration },
  { version: 47, statements: workspaceRemovalMigration },
  { version: 48, statements: credentialColumnsMigration },
  // 49 and 51 went unused when features were merged in parallel; the runner applies whatever is missing, gaps included.
  { version: 50, statements: libraryMigration },
  { version: 52, statements: shareScopeMigration },
  { version: 53, statements: permissionModeMigration },
  { version: 54, statements: todoAssignmentMigration },
  { version: 55, statements: buildCharterMigration },
  { version: 56, statements: harnessEventsMigration },
  { version: 57, statements: backgroundJobRunsMigration },
]

export const CURRENT_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0

/** The versions already applied to `schema`'s database. */
const appliedVersions = async (client: Queryable, schema: PostgresSchema): Promise<Set<number>> => {
  // Identifiers are this module's constants, vetted by `createSchema`; every value is bound.
  const create = `CREATE TABLE IF NOT EXISTS ${schema.tables.migrations} (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`
  await client.query(create)
  const select = `SELECT version FROM ${schema.tables.migrations}`
  const rows = await client.query<{ version: number }>(select)
  return new Set(rows.rows.map((row) => row.version))
}

/**
 * Applies every pending migration in one transaction. `pg_advisory_xact_lock` serializes two processes opening the
 * same database at once, so one of them finds the schema already applied instead of racing it.
 */
export const applyMigrations = async (client: Queryable, schema: PostgresSchema): Promise<void> => {
  // One lock for the whole database, under a name that must not change: two processes on different Cake versions
  // migrate the same ledger, and renaming the lock would let them run it at the same time. It is taken before the
  // first statement because even `CREATE TABLE IF NOT EXISTS` fails with a duplicate-type error when two processes run
  // it against a fresh database at once.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`durable-schema:${schema.prefix}`])
  const applied = await appliedVersions(client, schema)
  for (const entry of MIGRATIONS) {
    if (applied.has(entry.version)) continue
    for (const statement of entry.statements(schema)) await client.query(statement)
    const record = `INSERT INTO ${schema.tables.migrations} (version) VALUES ($1)`
    await client.query(record, [entry.version])
  }
}

/** Applies pending migrations in a transaction of their own. */
export const migrate = async (pool: Pool, schema: PostgresSchema): Promise<void> =>
  withTransaction(pool, (client) => applyMigrations(client, schema))
