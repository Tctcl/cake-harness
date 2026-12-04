# backend

Fastify HTTP service for Cake.

**Status: chat and workspace tools.** The service boots from a validated environment, logs
through Fastify's logger, answers `GET /health`, signs people in, serves chat threads over a
pi-durable session in Postgres, files those threads under a workspace and an agent, executes granted
coding tools through pi-env in the workspace container, and renders errors as
`{ error: { code, message } }`. Sign-in is a username and password behind a session cookie,
with an optional TOTP second factor; a role holds the permissions a route checks, and
ownership is row data rather than a permission ([`docs/auth.md`](../../docs/auth.md)).
`singleUser` keeps an install to the one seeded identity, which is the only case where a
request runs without signing in.

```text
src/index.ts          entry point: load config, open the agent, build, listen, close
src/bootstrap-admin.ts one-off: give the seeded owner a username and password, turn accounts on
src/server.ts         buildServer(config, { agent }) — the importable factory tests use
src/config.ts         zod schema for process.env, loadConfig(), ConfigError
src/errors.ts         AppError: statusCode + stable code for errors that cross HTTP
src/error-handler.ts  error and not-found handlers (registered on the root instance)
src/plugins/index.ts  single plugin registration point
src/routes/health.ts  GET /health
src/routes/events.ts  GET /events: the invalidation stream every signed-in client keeps open
src/events/bus.ts     the in-process bus those events are published to
src/routes/auth.ts    /auth/login, /auth/logout, /auth/session and the second-factor check
src/routes/account.ts the signed-in person's own password and second factor
src/routes/roles.ts   GET /roles
src/routes/users.ts   /users: list, create, reset, re-role, disable
src/routes/settings.ts /settings, /settings/public, the switches on an install and the commit co-author
src/routes/credentials.ts /credentials: list, create, delete
src/routes/terminals.ts the terminals of one environment, and the websocket that attaches to one
src/routes/agent-runs.ts the agent's shell runs of one conversation, and the websocket that watches one
src/shells/           one bash call in a pty: the stream reducer, the run registry, the pty path
src/plugins/actor.ts  who is calling: the session cookie, the single-user fallback, the public routes
src/auth/             password hashing, TOTP, sessions, roles, permissions, the commit co-author and the sealed
                      secret box
src/credentials/      user_credentials rows: a name, a kind and a sealed value
src/secrets/          CipherGate: read a value by name, with a timeout and no fallback
src/terminal/         PTY sessions: spawn, size, replay, reap
src/routes/me.ts      GET /me, the identity the sessions belong to
src/routes/threads.ts /threads, /threads/:threadId/messages, /threads/:threadId/agent,
                      /threads/:threadId/context, /threads/:threadId/insights,
                      /threads/:threadId/snapshots, /threads/:threadId/todos and
                      /threads/:threadId/resume
src/threads/resume-runs.ts the pass at startup that resumes the runs a restart cut off, or ends them with a reason
src/threads/stop-reason.ts why a conversation is not moving, derived per frame: durable's `runFailure`, a parked
                      call, a failing check, and the reason Cake recorded itself
src/snapshots/        the shadow git store: one commit per turn, the reminder's change line, restore, a
                      turn's diff and reverting a file or one hunk of it
src/capabilities/snapshots.ts the `snapshots` tool: list a turn or put one back
src/threads/conversation-todos.ts the per-conversation task list and its checks
src/capabilities/todos.ts the `todo_update` and `todo_complete` tools
src/capabilities/todo-checks.ts the harness-side check runner
src/capabilities/todo-entry.ts the `cake.todo-check` entry and its transcript text
src/context-usage.ts  what a thread's next request is made of, in estimated tokens
src/insights.ts       a thread's context and spend over time, derived from its transcript
src/routes/workspaces.ts /workspaces and /workspaces/:workspaceId/agents
src/routes/capabilities.ts /tools, /skills, /workspaces/:workspaceId/mcp/servers and the grants of a workspace
                      or an agent
src/routes/providers.ts   the provider catalog, /providers/logins, /providers/models and what each workspace may spend
src/agent.ts          harness, one conversation per thread, the model it runs
src/threads/          users/chat_threads rows: local-user bootstrap and repository
src/capabilities/     the catalogs (tools synced from the registry, skills, the MCP servers of a workspace), the
                      link tables that grant them, and the ceiling check
src/providers/        the pi-ai provider catalog, key probes, the model cache and the logins a workspace may spend
src/environments/     dev environment rows, Docker runtime, pi-env daemon delivery and stdio bridge
src/workspaces/       workspaces rows and the seeded defaults (fixed ids, `allow_all`, no container)
src/agents/           agents rows, the container ceiling no longer lives here
src/storage/postgres/ Cake's own tables, their migration history and the pool they share
```

### Capability storage

Migration 6 adds the catalogs and the links between them and a workspace or an agent.
`tools` is written only by `ToolRepository.sync()` from what the installed registry
extensions offer (a row is a pointer at code, so the UI cannot invent one), at every
startup for every owner; a tool that stops being offered is archived, not deleted.
`skills` hold a name, description and body (`TextRepository`). Prompts were removed in
migration 20: skills cover them. `workspace_mcp_servers` says how to
reach a server, in which working directory and with which environment: a server
belongs to the workspace whose container runs it, so `cwd` and `env` describe that
container and nothing else. It stores no secret. `credential_id` names a row of
`user_credentials` (kind `mcp`), which is where the value lives and which is owned
by a user rather than by the workspace.

Tools are granted to agents only (`agent_tools`); the workspace is no longer a tool
ceiling, a tool simply has to be runnable there (env tools need a container). Skills
are granted in `workspace_skills` and `agent_skills`. Every link is a foreign key, so a grant of a row that
does not exist is refused by the database. MCP servers are the exception: they are
not granted, because the workspace already owns them and a grant would only be a
list of its own rows. An agent selects among them with `agent_mcp_servers.mcp_server_id`,
and `createCapabilityApi().setAgentGrants()` refuses an id the agent's workspace
does not own and, through `WorkspaceMcpServerRepository.delete()`, refuses to delete
a server an agent still names.

Tool grants are read when a conversation is created and before every submission.
The workspace grant set is the ceiling and the agent selection is intersected with
it. `read`, `write`, `edit` and `bash` run only in a non-default workspace with an
environment; the env-free `web_fetch` and `web_search` can run in General too.
`web_search` is additionally offered only while a search backend is configured
(`capabilities/web-search.ts`), so a grant naming it is inert without one. MCP
and skill grants are still stored without a runtime consumer.

Migration 7 dropped the `text[]` columns (`workspaces.allowed_*`, `agents.tools`,
`mcp_servers`, `skills`) that used to hold the same information, so the link tables
are now the only place a capability selection lives. `workspaces.allow_all` and
`agents.allow_all` remain as the "everything, including what does not exist yet"
switch, and a workspace with `allow_all` grants without enumerating anything.

The routes in `src/routes/capabilities.ts` are the whole surface:

| Route | What it does |
| --- | --- |
| `GET /tools`, `POST /tools/sync` | list the catalog, or refill it from the registry |
| `GET/POST /skills`, `PATCH /skills/:id`, `POST /skills/:id/{archive,restore}`, `DELETE /skills/:id` | skills |
| `GET/POST /workspaces/:workspaceId/mcp/servers`, `PATCH /workspaces/:workspaceId/mcp/servers/:id`, `POST /workspaces/:workspaceId/mcp/servers/:id/{archive,restore}`, `DELETE /workspaces/:workspaceId/mcp/servers/:id` | the servers one workspace owns |
| `GET/PUT /workspaces/:workspaceId/grants` | the workspace's selection plus `allowAll` |
| `GET/PUT /agents/:agentId/grants` | the agent's selection, checked against its workspace |

`buildServer()` takes an explicit `Config` and never reads `process.env`, so
tests can build any environment without touching the real one.

Logging follows `NODE_ENV`: `development` pretty-prints through `pino-pretty`
(colour, `SYS:standard` timestamps, no `pid`/`hostname`), `production` emits pino's
JSON for a log collector, and `test` turns the logger off. `LOG_LEVEL` applies in
both cases that log.

## Scripts

| Script | Command | Notes |
| --- | --- | --- |
| `dev` | `tsx watch src/index.ts` | watches `src/` for changes |
| `build` | `tsc -p tsconfig.json` | emits to `dist/` |
| `start` | `node dist/index.js` | requires a prior build |
| `typecheck` | `tsc -p tsconfig.test.json` | type-checks source and tests, no emit |
| `lint` | `oxlint` | shared config from `@cake-harness/oxlint-config/base.json` |
| `test` | `vitest run` | one-shot run, CI friendly |
| `test:watch` | `vitest` | watch mode |

## Running

```bash
pnpm dev:backend          # from the repo root
# or
pnpm --filter backend dev
```

```bash
curl -s http://127.0.0.1:8080/health
# {"status":"ok","uptime":1.54,"timestamp":"2026-11-22T02:47:26.447Z"}
```

An invalid environment exits with status 1 before the port is bound and lists
every problem at once:

```text
Invalid environment configuration:
  - NODE_ENV: Invalid option: expected one of "development"|"test"|"production"
  - PORT: must be a number
```

`SIGINT` and `SIGTERM` close the server; there is no connection draining or
worker shutdown yet.

## Configuration

Environment variables, validated once at startup by `src/config.ts`:

| Variable | Values | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | `development`, `test`, `production` | `development` | disables the logger in `test`, hides internal error messages in `production` |
| `HOST` | non-empty string | `127.0.0.1` | `listen()` host |
| `PORT` | integer 1–65535 | `8080` | `listen()` port |
| `LOG_LEVEL` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` | `info` | Fastify logger level |
| `DATABASE_URL` | `postgres://` or `postgresql://` URL | required | the durable log and Cake's tables |
| `DATABASE_POOL_SIZE` | integer 1–100 | `10` | Postgres pool ceiling, read only when `DATABASE_URL` is set |
| `DOCKER_HOST` | non-empty string | `unix:///var/run/docker.sock` | the daemon environments are created on |
| `WORKSPACE_IMAGE` | non-empty string | `cake-harness/dev-env:dev` | the image a workspace container is built from |
| `WORKSPACE_BACKEND_URL` | http(s) URL | none | how a container reaches this service for its documents; with `WORKSPACE_NETWORK`, both or neither |
| `WORKSPACE_NETWORK` | non-empty string | none | the network a container joins so it can resolve the backend |
| `CAKE_CHANNEL` | `production`, `staging` | `production` | which release channel the update check asks about |
| `CAKE_VERSION` | `X.Y.Z` | none | what this build is; absent in a checkout, so the check reports it cannot compare |
| `UPDATE_CHECK_INTERVAL_MS` | integer ≥ 0 | `900000` | how long a release answer is reused; `0` checks every time |
| `FRONTEND_DIR` | non-empty string | none | the compiled SPA to serve; absent means the service answers API routes only |
| `CIPHERGATE_URL` | http(s) URL | none | the secrets store; with `CIPHERGATE_TOKEN`, both or neither |
| `CIPHERGATE_TOKEN` | non-empty string | none | sent as `Authorization: Bearer` to the store |
| `SECRET_KEY` | string ≥ 16 characters | none | passphrase the secret box is keyed from; without it, no value can be sealed |
| `TRUST_PROXY` | `true`, `false` | `false` | believe `X-Forwarded-*`, which the secure-cookie check needs behind a proxy |
| `TERMINAL_MAX_SESSIONS` | integer 1–32 | `8` | terminals one environment may hold at once |
| `TERMINAL_SCROLLBACK_BYTES` | integer 0–4194304 | `262144` | output replayed to a client that reattaches |
| `TERMINAL_IDLE_TIMEOUT_MS` | integer ≥ 0 | `1800000` | reap a terminal with no client attached; `0` never reaps |

`process.loadEnvFile()` reads `apps/backend/.env` if it exists, so local
development needs no exports; elsewhere set the variables in the shell, compose
file or deployment environment. Anything not listed here is ignored, and a
missing `.env` is not an error.

Tool configuration:

- TypeScript: extends `@cake-harness/typescript-config/fastify.json`, sources in
  `src/`, output in `dist/`. `tsconfig.json` excludes `*.test.ts` from the build;
  `tsconfig.test.json` re-includes them for the no-emit typecheck.
- Lint: `.oxlintrc.json` extends `../../packages/oxlint-config/base.json`.
- Tests: `vitest.config.ts` extends `@cake-harness/vitest-config/base`.

## Agent

`src/agent.ts` opens a pi-durable `Harness` and serves one conversation per
thread:

- any provider `@earendil-works/pi-ai` ships (`src/providers/catalog.ts`); the
  default model is `opencode-go/deepseek-v4.1-flash` at thinking level `low`
- model ids are provider-qualified, and every stored login is registered as its
  own provider (`<provider>~<credential id>`) so a conversation names the key that
  pays for it (`src/providers/stored-credentials.ts`); a bare provider id answers
  the newest login on that provider, and `OPENCODE_API_KEY` is pi-ai's own
  fallback, read there and not by `src/config.ts`
- one harness serves every thread: a harness is a Session over the whole log, not
  one conversation, so a thread's conversation is looked up by id
- a `SessionFailed` discards the harness and the next request reopens it, which is
  durable's documented recovery; what was committed stays. The storage goes with it:
  `chord-postgres` fails closed, so the reopen builds a new one

### Storage

Postgres holds both the durable log and Cake's own tables, so
`DATABASE_URL` has no fallback: an unset or unreachable database is a startup
failure, not a degraded mode.

The log is not Cake's code. `chord-postgres/pi-durable` supplies pi-durable's
`Storage` on Postgres (`postgresStorage()`), and `src/agent.ts` opens one storage
per harness — `chord-postgres` fails closed, so a lost connection retires the
storage with the Session and the next request builds both again. Its tables live
in a Postgres schema of their own, `cake_durable`, named `cake:<table>`.

`src/storage/postgres/` is what is left: Cake's tables, the pool they share and the
migration history in `schema.ts`. The conformance suite runs against the storage
Cake actually uses, in `src/storage/postgres/chord-postgres.test.ts`, and skips when
`DATABASE_URL` is unset. `src/agent-durable.test.ts` boots `createAgent` to prove
the wiring:

```bash
DATABASE_URL='postgres://postgres:postgres@127.0.0.1:55432/cake' \
  pnpm --filter backend test
```

Each repository case runs under its own table prefix, so one case never sees
another's rows. Design notes: [`docs/postgres-adapter.md`](../../docs/postgres-adapter.md)
(history) and [`docs/durable.md`](../../docs/durable.md).

### Tables

One set of tables, all Cake's, in the database's default schema:

| Tables | Owner |
| --- | --- |
| `users`, `chat_threads`, `workspaces`, `agents`, the capability catalogs and their links, `dev_environments`, `sessions`, `app_settings`, the credential and provider tables | Cake |
| `cake_durable.*`, named `cake:conversations`, `cake:entries`, `cake:tasks`, … | pi-durable, through `chord-postgres` |

The log's schema is created by `chord-postgres` on first use, so nothing in
`schema.ts` names one of its tables. `MIGRATIONS` there is the ordered history of
Cake's own tables: version 2 creates them, version 4 adds workspaces and agents and
files every existing thread under the default pair, version 5 adds `archived_at` to
workspaces, agents and threads, version 11 adds `workspaces.position` — the list
order the user drags into place, backfilled newest-first — and version 29 drops the
tables Cake used to keep the log in, whose data is disposable. A release appends a
version and never edits one; the ledger is `durable_schema`, which keeps its old
name because renaming it would strand every applied version. Version 30 adds the
pinned block, and version 31 adds `conversation_todo_items` and
`delegations.todo_item_id`.

`chat_threads` holds only what the log cannot: `owner_id`, `workspace_id`,
`agent_id`, `title`, `durable_conversation_id` (`bigint`, unique), `archived_at` and
timestamps. Messages stay in the log's `entries`. `users` has one row — `ensureLocalUser()` seeds
a fixed id, so a restart finds it instead of adding a second.

`workspaces` and `agents` are one-to-many: a workspace declares the ceiling through
its grants (the `workspace_*` link tables, plus `allow_all` for "everything,
including what does not exist yet") and each agent narrows it with its own `agent_*`
links, a `system_prompt_append` and `instructions`. The app-owned base system prompt
comes from the application settings and is sent before either agent section.
`allow_all` on either side means a grant
needs no enumeration; `createCapabilityApi()` in `src/capabilities/api.ts` is what
refuses an agent grant the workspace does not reach, with `400
CAPABILITY_NOT_ALLOWED`. Migration v4 seeds exactly one workspace and one agent per
user, both immutable: they are what a new thread uses when it names neither, and a
thread in a workspace without a default agent is refused with `400 AGENT_REQUIRED`.
An agent's `system_prompt_append` and `instructions` are passed as separately labelled
parts of durable's `instructions` section. The process-wide `cake` extension adds the
current application base prompt in its `cake-system` section, and tool selection
includes that extension even when no tools are granted. Changes appear in durable
`pi.system` entries and are visible as expandable context rows in chat.

### Archiving

All three tables carry `archived_at`. Archiving hides a row from the default listing
(`?archived=true` lists the archived ones instead) and archives everything below it in
one transaction: a workspace takes its agents and threads, an agent takes its threads.
Restoring lifts the flag from that row alone, so nothing archived separately comes back
by surprise. Deleting is the second half of archiving and only applies to an archived
row; it is refused with `409 NOT_ARCHIVED` while the row is live, and with
`409 *_IN_USE` when a child was restored on its own.

### Routes

| Route | Body | Answer |
| --- | --- | --- |
| `GET /me` | — | `{ "id", "name" }`: the identity the session belongs to |
| `GET /events` | — | a `text/event-stream` of invalidations, one frame per change: `{ "type": "threads" }` or `{ "type": "workspaces" }`, plus a `ping` every 25 s |
| `POST /auth/login` | `{ "username", "password" }` | the actor and the session cookie, or `401` when the pair is wrong |
| `POST /auth/logout` | — | `204`, cookie cleared |
| `GET /auth/session` | — | `{ "id", "name", "username", "permissions", "pending", "singleUser" }` |
| `POST /auth/2fa/verify` | `{ "code" }` | the actor once the second factor is satisfied |
| `POST /auth/password/initial` | `{ "password" }` | `204`; `409 auth.no_step` unless a password change is waiting |
| `POST /auth/password/change` | `{ "current", "next" }` | `204` |
| `POST /auth/2fa/setup` | — | `{ "secret", "uri" }`, which is not enabled until a code proves it |
| `POST /auth/2fa/enable` | `{ "code" }` | `204` |
| `POST /auth/2fa/disable` | `{ "password" }` | `204` |
| `GET /roles` | — | `[role]`, each with `builtin`, `grantsAll` and its permissions; needs `users.manage` |
| `GET /users` | — | `[user]`: `id`, `username`, `name`, `roleId`, `disabled`, `totp`, `passwordChange` |
| `POST /users` | `{ "username", "roleId", "name"?, "password"? }` | `201` and `{ "user", "password" }`, the second field being the one-time password |
| `POST /users/:id/reset` | — | `{ "user", "password" }`, a fresh one-time password |
| `PUT /users/:id/role` | `{ "roleId" }` | `204` |
| `PUT /users/:id/disabled` | `{ "disabled" }` | `204` |
| `GET /settings`, `PUT /settings` | `{ "singleUser"?, "requireTwoFactor"? }` | the two switches on an install; needs `settings.manage` |
| `GET /settings/public` | — | `{ "singleUser" }`: the only unauthenticated read, so a client knows whether to draw a login screen |
| `GET /credentials` | — | `{ "credentials": [{ "id", "kind", "name", "expiresAt", "provider", "config", "billing", "note", "mcpId", "createdAt", "updatedAt" }] }`; the value never comes back |
| `POST /credentials` | `{ "kind", "name", "value", "expiresAt"?, "provider"?, "config"?, "note"?, "mcpId"? }` | `201` and the credential; a `provider` key needs `provider` and is proved against it first, so `400 PROVIDER_KEY_INVALID` / `400 PROVIDER_KEY_NOT_ENTITLED` / `502 PROVIDER_UNAVAILABLE` / `400 PROVIDER_UNSUPPORTED` / `400 PROVIDER_CONFIG_INVALID`; `mcp` needs `mcpId` |
| `DELETE /credentials/:credentialId` | — | `204`, or `409` while an MCP server still names it |
| `GET /workspaces/:workspaceId/environments/:environmentId/terminals` | — | `{ "terminals": [...] }`, oldest first |
| `POST /workspaces/:workspaceId/environments/:environmentId/terminals` | `{ "label"?, "size"?: { "cols", "rows" } }` | `201` and the session; `409 ENVIRONMENT_STOPPED` / `TERMINAL_LIMIT_REACHED` |
| `DELETE /workspaces/:workspaceId/environments/:environmentId/terminals/:terminalId` | — | `204` once the process is gone |
| `GET /workspaces/:workspaceId/environments/:environmentId/terminals/:terminalId/attach` | — | a websocket: binary frames are bytes, text frames are `ready` / `exit` / `error` / `resize` |
| `GET /threads/:threadId/agent-runs` | — | `{ "runs": [...] }`, newest first, including the runs of its delegations' child conversations; `404 THREAD_NOT_FOUND` |
| `GET /threads/:threadId/agent-runs/:runId/live` | — | a websocket: binary frames are the pty's bytes, text frames are `ready` / `exit` / `lagged` / `error`; the client sends nothing |
| `GET /threads?workspaceId=&archived=` | — | `{ "threads": [...] }`, most recently changed first, narrowed to one workspace when named |
| `POST /threads` | `{ "title"?, "workspaceId"?, "agentId"? }` | `201` and the thread |
| `POST /threads/:threadId/archive` | — | the thread, stamped |
| `POST /threads/:threadId/restore` | — | the thread, unstamped |
| `GET /threads/:threadId/messages` | — | `{ "messages": [{ "role", "text" }] }` |
| `GET /threads/:threadId/context` | — | `{ "provider", "modelId", "contextWindow", "used", "remaining", "categories": [{ "kind", "tokens" }] }`, every number estimated at `chars / 4` |
| `GET /threads/:threadId/insights` | — | `{ "context", "totals", "calls", "compactions", "lanes", "models", "agents", "tools", "truncated" }`: the context per model call, the spend split by model and by agent, the lanes of work, and what fills the context now |
| `GET /threads/:threadId/tool-calls/:callId` | — | complete arguments and result text for one recorded call |
| `GET /threads/:threadId/todos` | — | `{ "items", "done", "total", "failingChecks" }`: the conversation's task list, each check's output clipped to 4 KiB |
| `GET /threads/:threadId/todos/:itemId` | — | one item of that list, with its checks, results and output; `404 THREAD_NOT_FOUND` |
| `GET /threads/:threadId/snapshots` | — | `{ "snapshots": [{ "sha", "turn", "at", "answer", "diff": { "changed", "added", "deleted" } }] }`, newest first; `answer` is the entry the turn answered, which is the line its diff belongs under (`null` for an undo point); empty without a container |
| `POST /threads/:threadId/snapshots/:turn/restore` | `{ "paths"?: [workspacePath] }` | `{ "files", "sha", "undo" }`: what was put back, and the turn the pre-restore state was stored as (`null` when nothing changed); `400 SNAPSHOT_PATH_INVALID`, `404 SNAPSHOT_NOT_FOUND`, `409 SNAPSHOT_NO_CONTAINER` / `SNAPSHOT_RESTORE_FAILED` |
| `GET /threads/:threadId/snapshots/:turn/diff` | — | `{ "turn", "sha", "base", "truncated", "files": [{ "path", "status", "added", "deleted", "binary", "hunks": [{ "header", "lines" }] }] }`: the turn against its parent, capped at 256 KiB with `truncated` saying the tail is missing; `404 SNAPSHOT_NOT_FOUND`, `409 SNAPSHOT_NO_CONTAINER` / `SNAPSHOT_DIFF_FAILED` |
| `POST /threads/:threadId/snapshots/:turn/revert` | `{ "path", "hunk"? }` | `{ "path", "hunk", "undo" }`: what went back to the parent's version, and the turn the pre-revert state was stored as; the patch is rebuilt from the store, so a client never sends one. `409 SNAPSHOT_HUNK_NOT_FOUND` / `SNAPSHOT_REVERT_FAILED` |
| `GET/PUT /settings` | `{ "systemPrompt"?, "subagentSystemPrompt"?, "backgroundModel"?, "addCoAuthor"?, "coAuthorName"?, "coAuthorEmail"? }` | application settings and the built-in `defaultSystemPrompt`; the co-author pair is validated (`400 settings.invalid_co_author`) |
| `POST /threads/:threadId/messages` | `{ "message": "..." }` | `{ "reply": "..." }` |
| `POST /threads/:threadId/resume` | — | `202 { "resumed": true }`: a run on the context as it is, without a new message; `409 RUN_IN_PROGRESS` while a run is going, `409 THREAD_ARCHIVED` |
| `PATCH /threads/:threadId/agent` | `{ "agentId" }` | the thread from its next message on, plus `clearedOverrides` for any override the workspace no longer honours |
| `GET /workspaces?archived=` | — | `{ "workspaces": [...] }`, in the user's stored order |
| `PUT /workspaces/order` | `{ "order": [workspaceId, …] }` | the whole list renumbered; `400` unless the ids are exactly the live workspaces |
| `POST /workspaces` | `{ "name", "description"?, "allowAll"? }` | `201` and the workspace, at the top of the list, together with the one environment it runs in |
| `GET /workspaces/:workspaceId/environments` | — | `{ "environments": [...] }`: one, or none for the default workspace, which runs on the host |
| `POST /workspaces/:workspaceId/environments` | `{ "environmentId" }` | `204`; `409 ENVIRONMENT_ALREADY_ATTACHED` when the workspace already runs in another one |
| `DELETE /workspaces/:workspaceId/environments/:environmentId` | — | `204` for the default workspace; `409 ENVIRONMENT_REQUIRED` for any other, which may not lose its container |
| `GET /workspaces/:workspaceId` | — | the workspace |
| `PATCH /workspaces/:workspaceId` | any subset of the create body | the workspace |
| `POST /workspaces/:workspaceId/archive` | — | the workspace, stamped |
| `POST /workspaces/:workspaceId/restore` | — | the workspace, unstamped |
| `DELETE /workspaces/:workspaceId` | — | `204` |
| `GET /workspaces/:workspaceId/agents?archived=` | — | `{ "agents": [...] }`, by name |
| `POST /workspaces/:workspaceId/agents` | `{ "name", "description"?, "systemPromptAppend"?, "instructions"? }` | `201` and the agent |
| `PATCH /workspaces/:workspaceId/agents/:agentId` | any subset of the create body | the agent |
| `POST /workspaces/:workspaceId/agents/:agentId/archive` | — | the agent, stamped |
| `POST /workspaces/:workspaceId/agents/:agentId/restore` | — | the agent, unstamped |
| `DELETE /workspaces/:workspaceId/agents/:agentId` | — | `204` |
| `GET /providers` | — | `{ "providers": [{ "id", "name", "login", "oauth", "billing", "fields", "modelCount" }] }`: every provider pi-ai ships, unsupported ones carrying the reason; `oauth` is the sign-in pi-ai offers and Cake does not start yet |
| `GET /providers/logins` | — | `{ "logins": [{ "id", "provider", "label", "config", "billing", "createdAt" }] }`, newest first; the key itself never comes back |
| `GET /providers/models` | — | `{ "models": [...] }`, provider-qualified ids of every provider the owner has a login on |
| `POST /providers/refresh` | — | `204`, after re-reading the installed catalog of every provider with a login |
| `GET/PUT /workspaces/:workspaceId/providers` | `{ "loginIds", "allowedModels", "allowAllModels" }` | what the workspace may spend; `404 WORKSPACE_NOT_FOUND` |
| `GET /workspaces/:workspaceId/providers/usage` | — | `{ "usage": [{ "provider", "billing", "loginCount", "requests", "inputTokens", "outputTokens", "costUsd" }] }`, one row per provider and billing kind, the counters summed from the usage ledger |
| `GET /environments/:environmentId/ssh` | — | `{ "command", "host", "port", "user", "running" }` using the configured public host and stored port |
| `GET /environments/:environmentId/ports` | — | `{ "ports": [{ "port", "command" }] }` for listening TCP ports, excluding SSH |
| `GET /account/ssh-keys` | — | `{ "keys": [...] }`, public keys and fingerprints only |
| `POST /account/ssh-keys` | `{ "name", "publicKey" }` | `201` with the validated key |
| `POST /account/ssh-keys/generate` | `{ "name" }` | `201` with the public key and one-time OpenSSH private key |
| `DELETE /account/ssh-keys/:keyId` | — | `204`; updates running containers |

### The commit co-author

`addCoAuthor` is the instance-wide switch that makes the commits an agent makes carry a co-author trailer. It is off by
default, and it is the workspace image that acts on it, not this process: `runShell` puts the whole trailer value in
`CAKE_CO_AUTHOR` in the environment of the command it runs — the pty's, or the `exec`'s when the daemon cannot open one —
next to the `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0` trio that points git at the image's hook shims
(`core.hooksPath`, at the environment's scope so no repository's own config is touched), and a `prepare-commit-msg` shim
adds the line to every commit that shell makes.
`src/auth/co-author.ts` derives the value — `Cake
<364573380+Cake-harness@users.noreply.github.com>` until an admin fills in `coAuthorName` and `coAuthorEmail`, which
then replace it — and it is read per `bash` call, so an edit applies to the next command rather than the next container.
A person's own terminal has no such variable, so their commits are untouched.

The pair is optional and validated at the edge: a name without line breaks or `<>` (either would end the trailer or
start a second one) and a well-formed email, both together. An empty pair is how a custom co-author is turned off,
leaving the default address; the pair itself is kept while `addCoAuthor` is off, so turning the switch back on restores
it. `docs/workspaces.md` describes the hook and what it deliberately does not reach.

### Workspace environments

A workspace runs in exactly one environment, and the row is created with the workspace in the same transaction: the
workspace and the container it names become visible together, or neither does. The environment takes the workspace's
name and the `WORKSPACE_IMAGE` the process was started with — the image is configuration, so a migration cannot write it,
and `WorkspaceRepository.ensureEnvironments` fills in the workspaces that predate the rule on every boot (idempotent; it
writes nothing once every workspace has one).

General is repaired by the same startup pass: its container serves skills, MCP servers and user terminals, while its
agent still receives no environment-backed shell or file tools. No workspace may be detached from its environment.
`workspace_environments` carries a unique index on `workspace_id`, so a second link is a constraint violation rather
than something the routes have to remember; `DELETE /environments/:environmentId` answers `409 ENVIRONMENT_IN_USE`
while any workspace runs in it.

### Environments

An environment is one container, provisioned by `src/environments/container-runtime.ts` and named
`cake-env-<id>`. `POST /environments` records the row; `POST /environments/:environmentId/start` creates the
container if it is missing (pulling the image when the host has never seen it), starts it and records the id Docker
answered; `stop` keeps the row and the id, so the next start reuses the container instead of paying for another one;
`DELETE` removes the container before the row.

`GET /environments/:environmentId` answers the row plus a `status` read from Docker on the way out: `running`,
`stopped` or `missing`. It has to be read rather than stored — `containerId` records what a container was called, and
`docker system prune` or a host reinstall takes the container out from under it. The list carries no status on
purpose: that would be one `inspect` per row, and the collection stays a database read.

`GET /environments/:environmentId/metrics` answers one sample of a running container, and
`409 ENVIRONMENT_STOPPED` when there is none to take. Every number is in base units: `cpuPercent` is a share of all
cores, computed from the delta against `precpu_stats` because Docker's counters are cumulative; `memoryUsedBytes`
subtracts page cache the way `docker stats` does; `memoryLimitBytes` and the network and block-I/O byte counters need
no conversion. Poll it — nothing streams samples, and two seconds is honest for CPU and memory.

Nothing in `HostConfig` sets a memory or CPU limit yet, so the limit is the host's and `cpuPercent` may exceed 100 on a
multi-core machine. Metrics answer for a container that is running: a stopped one has no reading, and zeros would draw
as an idle environment rather than an absent one.

### Terminals

A terminal is a `docker exec` with a TTY inside the environment's container:
`apps/backend/src/terminal/pty.ts` opens it, `sessions.ts` keeps the session, scrollback and
idle reaper, `routes/terminals.ts` speaks HTTP and the socket. Escape sequences are passed
through untouched and rendered by the emulator in the browser, a resize is clamped rather
than refused, and a session outlives its client so a reattach replays recent output instead
of starting blank. Sessions are in memory, so a restart means the client lists again.
Contract, frames and lifetime rules: [`docs/terminals.md`](../../docs/terminals.md).

### The agent's shell

An agent's `bash` call runs in a pty of the conversation's own pi-env daemon
(`openTerminal`), not in a second `docker exec`: the daemon is already connected, and its pty
gives the command a terminal to draw into instead of a pipe that buffers a progress bar into
one lump. `src/shells/pty-run.ts` opens it, `run-shell.ts` decides what the model reads,
`runs.ts` keeps the run for whoever is watching, and `routes/agent-runs.ts` lists and streams
it. A daemon too old to open a pty falls back to `exec`, and the same reducer collapses
carriage-return progress bars either way.

The pty is fixed at 120×32, gets one EOT so stdin is at EOF exactly as a pipe left it, and
enforces its own timeout and cancellation. Runs are in memory only: the last 20 finished per
conversation, kept 30 minutes. A sub agent's run is listed under the parent thread and labelled
with the sub agent's name. Contract and frames: [`docs/terminals.md`](../../docs/terminals.md).

### Context usage

`GET /threads/:threadId/context` describes what the thread's next request would carry:
`messages`, `systemPrompt` and `systemTools`, plus the model's window and what is left of it.
The numbers are estimated at `Math.ceil(chars / 4)`, the same approximation the harness uses to
decide when to compact, because no provider reports a split and a thread must have a share to
draw before it has answered once. `src/context-usage.ts` replays the `pi.system` entries to
recover the prompt and the offered tools — a section is replaced by name, a tool arrives with
`toolsAdded` and leaves with `toolsRemoved` — so the split matches the request rather than the
agent's current configuration, which may have been edited since.

Only categories with a source are reported. Skills, memory files, MCP tools and MCP server
instructions have no rendered section yet — `src/agent.ts` keeps them declarative, "unread by
the harness" — deferred tools are a harness concept nothing here enables, and the autocompact
buffer is a pi-durable default the harness does not expose. They join the response when they
have something true to report, rather than as zeros that suggest they are empty.

### Insights

`GET /threads/:threadId/insights` is everything the Insights tab draws, derived on every call from
the durable transcript rather than stored: the usage each answer carries *is* the record, and a
copy would drift from it. `src/insights.ts` is a pure function over entries, so the arithmetic is
unit-tested (`insights.test.ts`) without a database; `src/agent.ts` only pages the entries in.

The main conversation is read twice. Its whole history gives the calls — one per assistant
message, with `input + cacheRead + cacheWrite` as the size of the request it was given, against
the window of *that* call's model, since a conversation can switch models mid-way — and the
activity lanes, built from the timestamps and durations the messages carry: generation from
`AssistantMessage`, one segment per tool from `ToolResultMessage.timestamp - durationMs`. The
history is read newest-first and stops after a ceiling, so a very long conversation keeps its
recent work and says `truncated: true` instead of quietly showing a partial chart. Its active
context (`Conversation.context()`) is read separately: it is what the next request carries, and
so the only honest basis for "what fills the context now" and for the prompt and reminder sizes.
Compactions are the `pi.compaction` entries; the dashed threshold is the window less
`DEFAULT_COMPACTION_POLICY.reserveTokens`, the room pi keeps free before it compacts.

Each sub agent delegation is a lane of its own, read from its child conversation by the id the
delegations table holds. Token counts that have no source — tool result sizes, the system prompt,
reminders — are estimated at `Math.ceil(chars / 4)` and labelled as estimates; the spend figures
come from `Usage`, so they are exact. A model that has left the catalog still has its calls and
its cost, but no share of the window.

Ids are validated as uuids before they reach the driver. A missing thread is
`404 THREAD_NOT_FOUND`, a submission that settles `unanswered` is
`502 AGENT_UNANSWERED`, and a database the agent cannot reach is
`503 AGENT_UNAVAILABLE`.

Workspace and agent errors: `403 WORKSPACE_IMMUTABLE` / `AGENT_IMMUTABLE` for the
seeded pair (it cannot be edited, archived or deleted), `409 WORKSPACE_IN_USE` /
`AGENT_IN_USE` while a live child row still points at it,
`409 WORKSPACE_NOT_ARCHIVED` / `AGENT_NOT_ARCHIVED` / `THREAD_NOT_ARCHIVED` when a
delete arrives before the archive, `400 CAPABILITY_NOT_ALLOWED` when an agent asks for
something its workspace does not grant, and `400 AGENT_WORKSPACE_MISMATCH` when a
thread names an agent from another workspace. Archiving is a one-way door for writes:
`409 WORKSPACE_ARCHIVED` / `AGENT_ARCHIVED` for new agents, edits and new threads,
and `409 THREAD_ARCHIVED` for a message sent to an archived thread.

```bash
curl -s http://127.0.0.1:8080/threads
# {"threads":[]}
THREAD=$(curl -s -X POST http://127.0.0.1:8080/threads -H 'content-type: application/json' -d '{}' | jq -r .id)
curl -s -X POST http://127.0.0.1:8080/threads/$THREAD/messages \
  -H 'content-type: application/json' -d '{"message":"Reply with exactly: pong"}'
# {"reply":"pong"}
```

## Live lists

A client loads the conversation list and the workspace list once, so a change made by another client — another tab,
the phone — would stay invisible until a reload. `GET /events` closes that gap: an SSE stream, authenticated like
every other route, that carries an *invalidation* rather than data. `{ "type": "threads" }` says the conversation list
is out of date; `{ "type": "workspaces" }` says the workspace list is. The client reads the list again, so there is
no copy of a row in a frame to drift from the row itself.

`src/events/bus.ts` is the whole fan-out: an in-memory `Set` of listeners, with the process-wide singleton
`cakeEvents`. One backend process is the deployment — the terminal and shell registries are process state for the same
reason — so a second replica would need a broker in front of this, and the streams would need to hear about it. The bus
has no audience key either: every list these events name is the local user's rows, so partitioning could only add a way
to go stale.

Routes publish after a write went through, never from a repository that may have been refused. `threads` follows a
conversation being created, renamed, archived, restored, deleted, moved to another agent, and its automatic title being
written by the background model. `workspaces` follows the workspace list itself. Archiving a workspace or an agent hides
conversations below it, so those writes publish `threads` as well. Nothing publishes a payload: a client that receives
an event fetches the list it names.

The web client keeps one `EventSource` per signed-in tab (`apps/frontend/src/lib/live-lists.ts`), debounces a burst into
one refetch per list, and reads both lists again when the tab becomes visible or the network returns, because a phone
that slept through a change holds a socket that died without ever reporting an error.

## Errors

`registerErrorHandling()` is called on the root Fastify instance. Fastify error
handlers are encapsulated, so an error handler registered inside a plugin would
not cover routes registered by sibling plugins.

| Situation | Status | Body |
| --- | --- | --- |
| Unknown route | 404 | `{ "error": { "code": "NOT_FOUND", "message": "Route GET /x not found" } }` |
| `AppError` thrown | `error.statusCode` | `{ "error": { "code": error.code, "message": error.message } }` |
| Fastify schema rejection | 400 | `{ "error": { "code": "VALIDATION_ERROR", "message": ... } }` |
| Any other `Error` | 500 | `{ "error": { "code": "INTERNAL_ERROR", "message": "Internal server error" } }` |

In `development` and `test` the 500 body carries the original message; in
`production` it is the literal `Internal server error`.

## Adding a route

Write a `FastifyPluginAsync` next to `src/routes/health.ts`, then register it in
`src/plugins/index.ts`. Keep `src/server.ts` down to instance options plus the
single `registerPlugins()` call.

## Testing

Routes are tested through Fastify's `inject()`, so no port is opened:

```ts
const agent = { ask: async (input) => `echo: ${input}`, close: async () => {} }
const server = buildServer(loadConfig({ NODE_ENV: 'test' }), { agent })
const response = await server.inject({ method: 'GET', url: '/health' })
```

`NODE_ENV=test` disables the logger, so failing tests do not print request logs.
Routes take the `Agent` through `buildServer()` options, so no test touches a
provider or a harness.
