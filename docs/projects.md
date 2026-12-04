# Projects

What a conversation is about. A project is one git repository inside an environment's
container, plus the state tracked against it; a conversation filed under a project runs its
tools in that repository, and every turn reads the repository's own instruction files.

Status: **implemented** for the first phase — the tables, the folder, the tools, the
reminder section, the routes and the screens described here. Global agents and triggers are
separate, later phases.

## The entity

```text
projects        id, owner_id, workspace_id, environment_id, name, slug, folder, remote_url,
                default_branch, credential_id, archived_at, created_at, updated_at
project_areas   id, project_id, name, slug, path, created_at
project_items   id, project_id, area_id, kind, status, title, body, thread_id,
                external_url, metadata jsonb, created_by_agent_id,
                created_at, updated_at, closed_at
chat_threads    + project_id, + area_id                        (both nullable)
```

- **`folder` is the slug.** It is environment-relative
  (`<environment.folder>/<folder>`, `/home/dev/workspace/<folder>` by default) and unique per
  workspace, because the folder *is* the project's address in the container. Nothing else names
  it, so an area path or a rename never moves a checkout.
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

`POST /workspaces/:workspaceId/projects` with `{name, environmentId, mode, remoteUrl?,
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

## The overview

`GET /projects/:projectId/overview` is one read, no live infrastructure: the project's meta and
areas, its conversations with the same live status the chat pane shows (`idle`, `running`, or
`waiting` for a parked `ask_user`), their todo and sub-agent counts, and the six lanes of
items. In the frontend, **Workspace settings → Projects** lists the projects of a workspace,
creates them and shows the selected project's page; the conversation list groups by project
inside each workspace, with project-less conversations directly under the workspace as before.

## What this phase does not do

- No global agents (`agents.workspace_id` is still required) and no triggers.
- No per-project conversation list route: the sidebar groups `GET /threads` client-side.
- No agent-created triggers, so nothing writes `project_items` except the tools and the routes.
