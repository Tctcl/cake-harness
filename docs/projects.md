# Projects

What a conversation is about. A project is one git repository inside an environment's
container, plus the state tracked against it; a conversation filed under a project runs its
tools in that repository, and every turn reads the repository's own instruction files.

Status: **implemented** for the first phase — the tables, the folder, the tools, the
reminder section, the routes and the screens described here. Global agents and triggers are
separate, later phases.

## The entity

```text
projects        id, owner_id, position, environment_id, name, slug, folder, remote_url,
                default_branch, credential_id, approval_policy jsonb, archived_at,
                created_at, updated_at
project_areas   id, project_id, name, slug, path, created_at
project_items   id, project_id, area_id, kind, status, title, body, thread_id,
                external_url, metadata jsonb, created_by_agent_id,
                created_at, updated_at, closed_at
chat_threads    + project_id, + area_id                        (both nullable)
```

- **`folder` is the slug.** It is environment-relative
  (`<environment.folder>/<folder>`, `/home/dev/workspace/<folder>` by default) and unique per
  owner, because the folder *is* the project's address in the container. Nothing else names it,
  so an area path or a rename never moves a checkout. An empty `folder` (`''`) means the project
  *is* the environment's folder, which is what a project converted from the old grouping gets.
- **`position` is the sidebar's order**, one integer per owner, rewritten by `PUT /projects`
  when a project heading is dragged.
- **`environment_id` is the place it runs.** It is nullable, and a project without one is
  readable and runs nowhere: its conversations keep their page, their items and the
  environment-free tools, and they get no shell or files. An environment a project names
  refuses deletion (`409 ENVIRONMENT_IN_USE`, naming the projects), because a set-null would
  strand the folder silently. `PATCH /projects/:id` sets it, or clears it.
- **Areas carry a slug, unique per project.** `area.path` is relative to the project folder
  (`apps/backend`), and an area is what makes a monorepo one project instead of six.
- **`project_items` is one typed table**, not one per kind. `kind` is the filter and the
  database pairs it with its own statuses: `goal`, `backlog`, `idea` and `note` are
  `open | active | done | dropped`, a `test` is `ok | failing`, a `release` is `shipped`.
  Per-kind detail lives in `metadata` (`{tag, url, sha}` for a release,
  `{suite, passed, failed, durationMs, failing}` for a test). Test rows are the *latest*
  result of a suite — recording the same suite again replaces the row, and the run history
  is CI's, linked by `external_url`.
- **`chat_threads.project_id` and `area_id`** are the binding, and both are nullable: a
  conversation without a project is the ordinary case, not an error. `project_items.thread_id`
  is a soft link with no foreign key, because an item outlives the conversation that made it.

## Creating one

`POST /projects` with `{name, environmentId, mode, remoteUrl?,
defaultBranch?, slug?, areaHint?}`, where `mode` is one of:

| mode | what it does |
|---|---|
| `clone` | `git clone <remoteUrl> <folder>` with the owner's GitHub token in the environment, never in the argv |
| `init` | `git init -b <defaultBranch>` plus an empty first commit, so snapshots and worktrees have a HEAD |
| `empty` | creates (or adopts) the folder alone — for a repository somebody cloned over SSH |

The folder is provisioned **before** the row is inserted, so a clone that fails leaves no
project pointing at a folder that is missing, and it is provisioned inside the environment the
request names. `clone` and `init` refuse a folder that already holds something
(`PROJECT_FOLDER_NOT_EMPTY`); `empty` is the mode that adopts. `environmentId` is required: a
project has nowhere to clone into without one, and an environment that is gone answers
`409 PROJECT_NEEDS_ENVIRONMENT`.

Then `PATCH /projects/:id`, `POST /projects/:id/archive` and `/restore`, `GET|POST
/projects/:id/areas` (plus `PATCH|DELETE …/areas/:areaId`), `GET|POST /projects/:id/items`
(filtered by `kind`, `status`, `area` and `limit`), `PATCH|DELETE /projects/:id/items/:itemId`,
and `GET /projects/:id/overview`.

## The folder is the working directory

`EnvironmentTarget.cwd` was always per conversation; it now falls back to the directory one
resolver names (`apps/backend/src/environments/thread-environment.ts`):

```text
place = project.environment_id ? environment.folder + project.folder + area.path
      : thread.environment_id  ? environment.folder
      :                          nowhere
cwd   = target.cwd ?? place.path
```

Every env-backed tool opens the environment through that one function — `read`, `write`,
`edit`, `bash`, `grep`, `find`, `ls`, `git`, the snapshot store, the todo checks — so a
project becomes the default directory with no per-tool change, and an absolute path inside
the container still reaches a sibling project.

A worktree delegation's base follows the repository: `<repo>/../.cake/worktrees/<delegationId>`.
The project's own `.cake` is never inside the repository (that would appear in every
`git status`) and never shared with a project nested at another depth.

## Instruction files

Every turn reads the repository's own rules and puts them in the **stable half** of the
reminder:

| file | when |
|---|---|
| `AGENTS.md` | always, when present |
| `CLAUDE.md` | only when the folder has no `AGENTS.md` — a fallback, not a second source |
| `.cake/instructions.md` | always, when present |

They are read from the project folder and, when the conversation names an area, from the
area's path inside it: **root first, the nearer file after**, because the nearer file narrows
the general rule. A conversation without a project reads the environment's own folder, which
is where a repository somebody cloned by hand sits.

Reading goes through the container (never the backend's filesystem), with a 32 KiB cap per
file and 32 KiB across the set; a file cut at either bound says so, and nothing past the
budget is read.

The stable half is what buys the rest for free:

- the reminder's basis digest (see `docs/durable.md`) compares the offer of this turn against
  the one the previous turn was given, so an unchanged file set costs one line instead of the
  whole text every turn;
- an edited file changes the basis, which re-sends the full reminder;
- a compaction sets `accountGone`, which re-sends the full reminder too — so the instructions
  survive a compaction without a second mechanism.

## Agent tools

The `project-tools` extension, env-free, so an allow-all agent in a conversation that runs nowhere holds it too:

| tool | what it does |
|---|---|
| `project_read` | the project, its areas, and its items — filtered by kind, status or area |
| `project_item_add` | a goal, backlog item, idea, note, release or test row |
| `project_item_update` | status, title, body or the URL an item is about |
| `project_link` | point an item at the conversation that did the work (defaults to this one) |
| `project_record` | a release that shipped, or the latest result of a test suite |

An allow-all agent (Build) receives all five. The seeded Plan agent receives `project_read`,
`project_item_add` and `project_link`: it writes the list it plans, and `project_item_update`
would let it close work it never did. Writes are attributed by `created_by_agent_id` and shown
in the overview. A conversation in no project answers a plain refusal, not a failure to retry.

## What a project offers

Agents, skills and MCP servers are shared, and a project is a lens on them, not a copy: it
starts with everything and may **hide** some of it. There is no adoption step and no
project-scoped grant — a project never narrows what a tool grant allows, only whether the
thing is offered at all. The four tables at migration 45 carry that:

| table | what it holds |
|---|---|
| `project_agent_exclusions` | a shared agent this project hides |
| `project_skill_exclusions` | a shared skill this project hides |
| `project_mcp_exclusions` | a shared MCP server this project hides |
| `project_mcp_auths` | which auth of a shared MCP server this project's runs prefer |

`skills`, `mcp_servers` and `agents` each gained a nullable `project_id`: one owner writes the
shared rows (`project_id IS NULL`), and a row filed under a project belongs to it alone. A
row is global only when `project_id IS NULL`, for agents, skills and servers alike: one
`isGlobal` predicate decides it.

What a turn sees is the shared rows the project did not exclude, plus the project's own
(`availableInProject` in `apps/backend/src/projects/overrides.ts`). A conversation filed under
no project sees the shared rows and nothing else, because no project's opinion applies to it.
Hiding is never a silent revocation: an agent that was granted a hidden skill or server keeps
the grant, and the editor shows it as unavailable (#151) rather than dropping it — a project
that stops hiding it gets the capability back with no write.

`project_mcp_auths` answers only the question the agent left open. An `agent_mcp_servers`
row that names an auth still wins: that is the per-agent credential, and the project's choice
is only the default for the agents that name none.

## The overview

`GET /projects/:projectId/overview` is one read, no live infrastructure: the project's meta and
areas, its conversations with the same live status the chat pane shows (`idle`, `running`, or
`waiting` for a parked `ask_user`), their todo and sub-agent counts, and the six lanes of
items. In the frontend, the sidebar's project headings open that project's page, and
**Projects** in the sidebar's project menu — or the `+` on a heading — creates one; the conversation list groups by project
in the owner's order, with a "No project" group last.

## The project page

`GET /projects/:projectId/capabilities` is the one read behind the page's tabs, and every
row carries `excluded` and `owned` so a hidden row stays visible with its toggle off.

The page has five tabs. **Overview** is the section above. **Agents** lists the shared
profiles with an exclusion toggle and the project's own with the shared profile editor
(`New agent` files one under the project). **Skills** and **MCP** do the same for their
catalogs, and an MCP row carries a `Use auth` select that writes `project_mcp_auths`.
**Settings** shows the name, folder, repository and default branch, picks the environment,
and archives the project. On a narrow screen the tabs become the dropdown the settings
window uses for its sections.

## What this phase does not do

- No per-project conversation list route: the sidebar groups `GET /threads` client-side.
- No agent-created triggers, so nothing writes `project_items` except the tools and the routes.
