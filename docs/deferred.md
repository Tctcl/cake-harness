# Deferred work

Every slice in this repository deliberately stops somewhere. This file is the
single list of what was left out, so the answer to "why does it not do X yet?"
lives in Git instead of in a conversation.

Each item states what is missing, where it currently stands in the code, and
what closing it would take. Nothing here is a promise of order; it is an
inventory. When an item is done, delete it and let `CHANGELOG.md` record the
change.

## 1. Attachments

**Missing:** a conversation cannot carry a file, image or pasted payload at all.

**Where it stands:** there is no table, no route and nowhere to put bytes.
`apps/backend/src/storage/postgres/schema.ts` defines Cake's tables (`users`,
`chat_threads`, `workspaces`, `agents`) and pi-durable's log lives in the `cake_durable`
Postgres schema; none of them is about files.
`apps/backend/src/routes/threads.ts` accepts `{ text }` only, and the backend has
no multipart handling (`fastify` alone, no `@fastify/multipart`, no object-store
client). The durable entry stores the message text inside `record json`, so a
part the model can read but the backend cannot store has nowhere to live.

**What it would take:**

- A storage decision recorded in `docs/`: a configured filesystem root versus an
  object store. AGENTS.md rule 4 means the filesystem root is the default answer
  until a second requirement appears.
- `MIGRATIONS[n]` adding an `attachments` table: id, thread and entry reference,
  filename, media type, byte size, checksum, storage key, created_at.
- A multipart upload route, size and media-type limits validated where the
  request enters (AGENTS.md: fail loudly at the edges), and a read route that
  streams bytes back with the stored media type.
- A way to reference uploads from a message entry so the harness sees them, and
  the frontend's vendored `Attachment` element wired to the upload route.

## 3. A run's skills and MCP servers stop at the agent that owns them

**Missing:** two things a grant names still do not reach every run. A delegated
sub agent runs with its own tools (`apps/backend/src/delegations/delegate.ts`
takes the selection from `toolSelectionOf()` and passes it as the child's
`AgentChange`), but not with its own skills or MCP servers: `turnOfferOf()`, which
adds both, is the parent's path only. And a credential reaches a server under one
fixed name rather than a mapping: `apps/backend/src/mcp/credentials.ts` passes it
as `MCP_CREDENTIAL` to a stdio process or as `Authorization: Bearer` to an http
endpoint, because the workspace's server row has one literal `env` map and no
per-variable schema.

**Where it stands:** skills are read with the `skill` tool
(`apps/backend/src/capabilities/skills.ts`) and a granted server's tools join the
turn as `mcp__<server>__<tool>` (`apps/backend/src/mcp/`), installed per turn from
live rows. The owner-level `mcp_servers` and `mcp_credentials` catalogs, with their
`env_schema` and `secret_map`, predate the workspace-owned servers and are read by
nothing: the credentials page writes `user_credentials` rows (`kind: 'mcp'`), and
those are what a server's `credential_id` points at.

**What it would take:** the same two extension sets in the delegation's
`AgentChange` (which needs the child conversation id, not the parent's), and
either a per-server variable mapping on the row or the `env_schema`/`secret_map`
pair wired to it, at which point the value stops being one string in one place.

## 4. One hardcoded model

**Missing:** model and thinking level are chosen by whoever edits the source.

**Where it stands:** the constants at the top of `apps/backend/src/agent.ts` —
`MODEL = { provider: 'opencode-go', modelId: 'deepseek-v4.1-flash' }` and
`THINKING_LEVEL = 'low'`. Neither is configurable per agent, per workspace or per
conversation, and the frontend has no selector.

**What it would take:** columns or JSON on `agents` for model and thinking level,
validated against a known model list, threaded into the harness call, plus the AI
Elements model selector in the composer. This is the natural companion to item 9.

## 5. Thread lifecycle stops at delete and title generation

**Missing:** a thread cannot be deleted, archived threads cannot be browsed, and
nothing generates a title.

**Where it stands:** `PATCH /threads/:threadId` now exists
(`apps/backend/src/routes/threads.ts`) and the conversation info panel edits the
title in place (`apps/frontend/src/components/layout/thread-info.tsx`), over
`ThreadRepository.rename` (`apps/backend/src/threads/thread-repository.ts:131`).
`remove` (line 153) is still unrouted: the repository keeps the "archive first,
or it is not settled" guard, so a live thread can never be removed by one
request. Threads are still created with `title: null`, so an unnamed conversation
reads "Untitled conversation" until someone renames it. All three list routes
take `?archived=true` (`threads.ts:109-112`, `workspaces.ts`), and the frontend
asks for none of them.

**What it would take:** `DELETE /threads/:threadId` over the existing repository
method, an archived view in the left sidebar, and a title strategy (first line of
the first message, or a generated one) so the rename route has something to
correct.

## 7. A second person would need ownership per request

**Missing:** any way to give a second person an account.

**Where it stands:** Cake is single-user on purpose. Sessions, TOTP, the sign-in
screen (`apps/frontend/src/components/auth/auth-gate.tsx`) and the installer's
owner step (`bootstrap-admin.js`, `docs/auth.md`) are in place, and the roles and
permissions that once sat beside them were removed rather than left unused. What
stands in the way of a second account is `apps/backend/src/agent.ts`: it closes
over one `ownerId` from `ensureLocalUser`, so workspaces, agents, threads and
environments all resolve to the seeded row whoever asks. Enrolling a second
factor has no screen either.

**What it would take:** threading the actor's id through the `Agent` API in place
of the captured `ownerId` (workspaces, agents, threads, environments and the
capability links that hang off workspaces), a user list and its routes, and some
model for what a person may do — roles, or something simpler. The three tables
that did this before are dropped by migration 40, so it starts from the
ownership question rather than from restoring them.

## 8. A run's steps are a flat list, not a timeline

**Missing:** tool calls are shown, but only as one block under the reply. They
are not interleaved with the messages they happened between, retries are not
distinguished from first attempts, and there is no step skeleton for the parts of
a run that produced no message.

**Where it stands:** each stream frame carries `ThreadUpdate`
(`apps/backend/src/agent.ts`) with `messages`, `tools`, `run`, `usage` and `live`,
so the client sees every tool call the run made — `apps/frontend/src/components/chat/tool-trace.tsx`
renders the settled ones through AI Elements `Trace`, and
`apps/frontend/src/components/chat/live-run.tsx` renders the run in flight in the
order the provider produced it (reasoning, text, calls) from `live.blocks`. The
committed calls are still ordered by call, not placed alongside the entries in
between, because durable entries do not record which tool call answered which
message.

**What it would take:** an entry-level link between a tool call and the transcript
position it belongs to (a sequence number per entry in the durable log, or a
field on the tool entry naming its parent), then rendering each call inside the
message stream instead of below it.

## 9. The composer is not the registry `PromptInput`

**Missing:** the AI Elements `PromptInput` (attachments, model selector, tool
chips) is not installed.

**Where it stands:** `apps/frontend/src/components/chat/prompt-input.tsx` is a
local component over `Textarea` and `Button` — Enter sends, Shift+Enter breaks the
line. It has no attachment tray and no model control because neither backend
capability exists (items 1 and 4).

**What it would take:** items 1 and 4 first, then the registry component and the
`Attachment` tray. Until then it is deliberately smaller than the registry
version, not accidentally so.

## 10. `apps/agent` is still a scaffold

**Missing:** Cake does not run the agent as a separate long-running
process; the harness lives inside the backend.

**Where it stands:** `apps/agent` holds the workspace bootstrap and its image (see
`docs/remote-development.md`); the harness, the repositories and the routes all
run in `apps/backend`, which is fine for one
process and one user, and is the thing that will need revisiting when runs must
outlive a backend restart or move to another machine.

**What it would take:** an explicit architecture decision in `docs/` about what
`apps/agent` is for — a worker consuming a queue, a supervisor for workspace
containers, or nothing at all. Do not build it speculatively; decide
first.

## 11. No coverage provider, no threshold

**Missing:** `pnpm test` reports pass/fail, not coverage.

**Where it stands:** `@vitest/coverage-v8` is not installed in any workspace, by
decision (AGENTS.md: do not add it without deciding a threshold first).

**What it would take:** a threshold agreed in `docs/`, the dependency added once
at the shared `packages/vitest-config` layer, and the gate in
`.github/workflows/gates.yml` extended. Until then do not quote coverage numbers.

## 12. No formatter

**Missing:** nothing formats the codebase. Style is held only by `.editorconfig`
and the warnings oxlint happens to raise.

**Where it stands:** no workspace has a `format` or `format:check` script, no
formatter is a dependency, and `.github/workflows/gates.yml` runs the four gates
AGENTS.md names — typecheck, lint, test, build. Root `.editorconfig` enforces
charset, LF, final newline, trailing whitespace and 2-space indent, which covers
most of the risk while the codebase is small and written by one person. oxlint
1.90 lints; it does not format.

**Decision, so it does not have to be relitigated:** when a formatter is adopted
it is `oxfmt`, not Biome and not Prettier. Biome also lints, which would put a
second rule set beside `@cake-harness/oxlint-config`; Prettier costs the most in a
turbo/pnpm monorepo for no capability this repository needs. oxfmt keeps the
vendor, the config lineage and the editor extension (`oxc.oxc-vscode`) already in
use for lint.

**What it would take:** a shared `@cake-harness/oxfmt-config` package beside the other
presets (AGENTS.md rule 5), `format` and `format:check` scripts per workspace,
the initial repo-wide reformat as its own `chore:` commit so it never rides along
with a behavioural change, and a deliberate fifth step in the gates workflow.
Know two limits before committing to it: oxfmt does not support Prettier plugins,
so `prettier-plugin-tailwindcss` class sorting is unavailable, and its default
`printWidth` is 100 rather than Prettier's 80. The formatter is still pre-1.0
(0.80 at the time of writing) and releases weekly, so expect occasional output
changes rather than a frozen format.

Revisit when a second regular contributor joins, or when formatting noise
obscures a real diff. Until then the `.editorconfig` is the contract.

## 13. Documentation debt

- `docs/postgres-adapter.md` and `docs/durable.md` predate Cake's tables
  (`workspaces`, `agents`, capabilities, environments, auth, providers). Neither
  describes them; `apps/backend/src/storage/postgres/schema.ts` and its migration
  list are the source of truth until they do.

## 14. The backend cannot update its own host

**Missing:** applying an update is still something a human does.

**Where it stands:** the update check (`apps/backend/src/updates/checker.ts`) only
notifies. `CAKE_DEPLOYMENT` makes the answer say how the operator applies it —
`docker compose pull && docker compose up -d` on the host for a Compose install,
a redeploy in Coolify for a Coolify install — and `docs/deployment.md` has the
full procedure, including the backup it starts with. The host-side update socket
that used to exist is gone: it was a privileged helper nothing called, it had a
host group/gid contract the image had to carry, and it has no meaning in Coolify
mode.

**What it would take:** a privileged component on the host (or the Coolify API in
that mode), a route behind whatever authentication item 7 ends up with, since
triggering an update is privileged, and a UI that streams the installer's output
instead of showing a sentence.

## 15. No backups, no restore

**Missing:** nothing copies the database or the state directory, and there is no
restore path to test.

**Where it stands:** Postgres is the named volume `cake_postgres-data` and the
rest of the state is bind-mounted under `/var/lib/cake-harness`. Both are
described in `docs/deployment.md`; neither is copied anywhere.

**What it would take:** the decision that the backend drives backups (it will
need the state directory mounted, an exception to the "no unnecessary host
mounts" rule that has to be written down), a `pg_dump` plus a tar of the bind
mounts on a schedule with retention, and a restore command that is actually
exercised. A bind-mounted data directory copied while Postgres runs is a torn
snapshot, so the dump is the unit of restore — not `cp -a`.

Related: an upgrade that ran a migration cannot be rolled back in place. Until a
schema policy exists, the pre-upgrade dump is the only way back, which is another
reason this lands before the first real deployment.

## 16. The Docker API is still host root

**Missing:** a real boundary between the backend and the host.

**Where it stands:** both consumers talk to `tecnativa/docker-socket-proxy`
instead of the socket, with the endpoint list in `deploy/compose.yaml` and the
caveat spelled out in `docs/deployment.md`. The filter keeps unrelated API
surface out of reach; it does not stop a privileged container create, and
`CONTAINERS` plus `POST` are exactly what provisioning a workspace needs.

**What it would take:** rootless Docker on the host, or a provisioning path that
never creates privileged containers and is enforced somewhere the backend cannot
edit. Both are architecture decisions, not follow-ups.

## 17. The file browser is read-only

**Missing:** a file cannot be uploaded, renamed, moved or deleted from the app, and a file's diff cannot be previewed.

**Where it stands:** the Files tab and its routes (`docs/files.md`) read. Every route is a `GET`, and the tab offers
open, download, copy path, copy relative path and copy link. Writes are a different problem from reads: they need a
confirmation step, an answer for a write that fails halfway, and a decision about scope — reading a workspace is what
owning it already means, but writing one is a bigger grant to hand a conversation.

**What it would take:** `PUT`/`DELETE` routes over the same `ExecutionEnv` (`writeFile`, `renameFile`, `remove` are all
already there), a place to say which agents may write (today that is the workspace's tool grants, not a per-route
permission), and a confirmation UI for anything destructive. Git diff per file would need the porcelain status the tab already fetches plus
one `git diff -- <path>` through `buildGitArgv`.

**Also deferred in the same slice:** the remaining `cake://` targets — `snapshot/<turn>`, `subagent/<id>`,
`run/<threadId>`, `file/<path>#L10` for a line *range* highlight — and "reveal in terminal", which needs a way to send a
command to an open terminal session rather than a panel to switch to. A workspace-wide search belongs to
`ExecutionEnv.listFiles` and not to the `grep` tool; the tree's filter only searches what it has loaded.
