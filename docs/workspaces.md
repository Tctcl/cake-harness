# Workspaces, agents and sessions

The entity model Cake is moving to, and the mechanism that keeps a
conversation coherent when the agent running it changes.

Status: **mixed.** The tool-execution section and previously landed slices
describe current code; the remaining lifecycle, switching and device sections
are targets, not claims about current behavior.

Scope: **backend and docs.** Parts of this document still describe proposed
lifecycle work. The tool-execution behavior below is implemented; later idle-stop,
reconciler and device sections remain proposals.

## Tool execution now

The harness stays in the backend. **Environments are their own rows**, created in
Settings → Environments: a name, a `kind` (only `docker-container` so far), a
working `folder` (`/home/dev/workspace` by default), the image Cake provisions and
the container id Docker answers with. A project names one
(`projects.environment_id`, and a delete is refused while a project still names it)
and a conversation with no project may name one for itself
(`chat_threads.environment_id`). Nothing links an environment to a workspace, and
an agent never names one: an agent is a profile, not a place.

One resolver answers where a conversation runs
(`apps/backend/src/environments/thread-environment.ts`):

| conversation | runs in | cwd |
| --- | --- | --- |
| in a project that names an environment | that environment | `environment.folder` + project folder + area path |
| in a project that names none | nowhere | — |
| no project, an environment named for the chat | that environment | `environment.folder` |
| no project, none named | nowhere | — |

"Nowhere" is a working state, not an error: the conversation reads and writes its
items, and only environment-free tools are offered (see below).

Granted `read`, `write`, `edit` and `bash` tools operate through a pi-env daemon in
that environment's container, as `dev` in its folder. The first run starts a
stopped container through `EnvironmentApi.start()` and deploys the versioned
daemon if needed. See [`docs/durable.md`](./durable.md) for the stdio bridge,
handshake and connection lifecycle.

A conversation that runs nowhere gets no environment-backed shell or file tools:
there is no container to open, so the tool is not offered rather than failing. `web_fetch` and `web_search` are env-free and can be granted in every
workspace; both run in the backend, `web_fetch` with public-address and redirect
checks and `web_search` against the backend chosen in Settings — it is offered
only while one is configured. Tool
grants are effective at conversation creation and before every submission: an
agent with `allowAll` receives every available registry tool, and a restricted
agent receives exactly its available grants. There is no workspace tool ceiling.
A skill grant and an MCP server grant are that agent's own: a skill's instructions
load on demand through the `skill` tool, and a server's tools join the turn under
`mcp__<server>__<tool>` when that server is granted. A remote server is called from
the backend; a stdio server is a process started through the workspace's pi-env
daemon, so a workspace without a container can run the first and not the second.
Neither one passes through the tool catalog, which stays a snapshot of the
registry taken at startup. MCP servers are described once for the install in
Settings → MCP; a workspace enables the ones its agents may use, and an agent's
grant names the server *and* the auth method its runs spend. See
[`docs/mcp.md`](./mcp.md) for the model, the auth kinds and the sign-in flow.

A grant is not the last word on a call: the approval policy decides what happens to
one call of a granted tool — run it, stop and ask a person, or refuse it — and keeps
a durable record of every answer. See [`docs/approvals.md`](./approvals.md).

The registry syncs into the tool catalog at startup, and the global profiles are
seeded once per owner from that catalog. An agent is a profile, not a place: a
profile with no workspace of its own (`agents.workspace_id IS NULL`) is **global**,
and every workspace sees the global profiles plus its own. Three are seeded:

- **Build** is the global default: allow-all, and the agent a workspace with no
  default of its own answers with.
- **Plan** is granted `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`,
  `todo_update` and the read-and-add half of the project tools (`project_read`,
  `project_item_add`, `project_link`) — it may write the list it is planning, but
  not `todo_complete`, which runs the container's checks, and plan mode has no
  container.
- **Explore** is a sub agent with read-only grants (`read`, `grep`, `find`, `ls`,
  `git`, `web_fetch`, `project_read`) and `callable_by_all`, so `delegate` exists in
  every workspace without anyone creating a sub agent first. A sub agent is
  callable by the agents its editor names, and by every agent in reach when
  `callable_by_all` is set: global, or filed in the workspace the run happens in.

A new workspace is not seeded with a pair of its own. General keeps its allow-all
**General** agent as its default, but environment tools are deliberately unavailable
there: its container serves skills and MCP servers, never the agent's own tools.
`todo_update` is env-free, so General can keep a list; `todo_complete` refuses with
an error when there is no container to run its checks in.

A global profile's grants are resolved per workspace at run time: `grant ∩ what
that workspace links ∩ what the registry offers`. A tool, skill or MCP server the
workspace does not link is dropped silently for that run, and a workspace's Agents
and Sub agents tabs show global rows read-only, naming what is unavailable there
and linking to Settings → Agents & prompts, the one place a global profile is
edited. A workspace-owned agent stays bounded when its grant is written, and its
grants are still edited on its own workspace tab.

## Co-author on commits

An install can name itself as co-author of every commit its agents make, the way a coding assistant adds its trailer.
The setting is instance-wide, and off until it is turned on in **Settings → Agents & prompts**:

- **Add Cake as co-author** (off by default) puts one line at the end of each commit the agent's shell makes:
  `Co-Authored-By: Cake <364573380+Cake-harness@users.noreply.github.com>`. The address is the GitHub `noreply` address
  of the `Cake-harness` account, so GitHub draws Cake's avatar on the commit instead of a blank one.
- **Use a custom co-author**, which only appears once the first box is ticked, reveals a name and an email that replace
  the default line — a company bot account, say. They are kept together or not at all: a name without line breaks or
  `<>` (either one would end the trailer, or start a second) and an address that is one. An empty pair is not stored as
  a custom co-author — the default address answers for it — and turning the first box off keeps the pair, so turning it
  back on restores the same identity.

**The trailer is a hook, not a prompt.** A model forgets instructions, and a rule about commit message formatting is
exactly the kind it forgets under pressure. So the workspace image installs a `prepare-commit-msg` hook that runs `git
interpret-trailers --in-place --if-exists addIfDifferent --trailer "Co-Authored-By: $CAKE_CO_AUTHOR"` on the message
file. `addIfDifferent` is what makes an amend idempotent: the line is already there, so it is not added twice, while a
different `Co-Authored-By` line already in the message — a person's, or another agent's — is kept and this one added
beside it.

**The hook is reached through the environment of one run, not through `/etc/gitconfig`.** `core.hooksPath` is not
additive: a system-wide value would replace the hooks directory of *every* repository in the workspace, for the commits a
person makes over SSH as much as an agent's, and a repository that ships its own hooks (husky's `.husky/_`, lefthook)
would override it anyway, silently getting no trailer. So the shim directory — `/usr/local/share/cake/git-hooks`, one
shim per client-side hook name git knows — is named only in the environment the backend adds to an agent's shell call:
`GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=core.hooksPath`, `GIT_CONFIG_VALUE_0=/usr/local/share/cake/git-hooks`. Git's
environment config outranks a repository's local config, so the shims run for an agent's commit even in a husky
repository, and they run for nothing else in the workspace.

**A shim hides nothing.** Each one resolves the directory git would have used without it — the repository's own
`core.hooksPath` when it sets one (a relative path is against the worktree top level), else its `.git/hooks` — and
executes the same-named hook there with all its arguments, its stdin and its exit code. A project's checks still run, and
still fail the commit when they fail. `prepare-commit-msg` does its trailer work first, then chains.

**Only an agent's commits carry it.** The shims act only under that environment, and the only thing that sets it is a
`bash` call the backend runs for a conversation: `runShell` adds the whole trailer value as `CAKE_CO_AUTHOR` and the three
`GIT_CONFIG_*` variables to the exec's `env`, from the setting read at that moment. A person's SSH session and their own
terminal have none of it, so their commits are entirely their own — their repository's hooks, and no trailer. Reading
the setting per call rather than per container is what makes an edit apply to the agent's next command without restarting
anything.

**What it does not reach.** `git commit --no-verify` skips `pre-commit` and `commit-msg`, not `prepare-commit-msg`, so an
agent cannot opt out that way. An agent's shell also sees `core.hooksPath` as the shim directory in `git config`, since
that is the value it is running under. Snapshot commits are made with the variable absent, so they are Cake's own
bookkeeping and carry no co-author line — and turning the setting off removes the trailer from the next commit on.

## Projects

A workspace holds conversations; a **project** says what one of them is about. A project is one
git repository inside the workspace's container — cloned with the owner's GitHub credential,
initialised empty, or adopted from a folder already there — and a conversation filed under it
starts its tools in that folder and reads its `AGENTS.md` every turn.

See [`docs/projects.md`](./projects.md) for the tables, the folder seam, the instruction files,
the `project_*` tools and the overview page. Two consequences belong here:

- **A conversation's default directory is its project's folder**, falling back to
  `/home/dev/workspace` when it has none. The seam is `createExecutionEnvironment`, so the
  snapshot store and the todo checks follow the same directory.
- **A worktree delegation branches from the project's repository** and puts the worktree in the
  `.cake` beside it, not inside it.

## Workspace snapshots

Work gets destroyed silently. A generator re-emits a board from the netlist and the placement tuned
an hour ago is gone; a packaging step ships a directory built from an older outline, and nothing says
so until the gerbers do not fit. The agent is not a reliable bookkeeper — running `git` itself depends
on it remembering to — so Cake snapshots the workspace on its own.

**Cake takes the snapshot, not the agent.** A run that answers asks its `afterRun` hooks for work, and
`src/snapshots/` answers with one durable task per turn (`cake.turn-snapshot`). The answer is already
committed when that task runs, so a snapshot never delays the answer; one commit per turn is written
only when something changed. The task is bounded at 60 s and cannot fail the turn: a snapshot that
times out becomes one line in the next reminder instead. It does keep the conversation busy for that
long, so a message sent during a snapshot starts when the task ends rather than mid-way. A run that
fails or is aborted never answers, so it asks for no task; the next answered turn stores everything
that changed in the meantime, because a snapshot stores the tree and not a run's own diff.

**It is a shadow repository outside the work tree.** `GIT_DIR=/home/dev/.cake/snapshots`,
`GIT_WORK_TREE=/home/dev/workspace`, initialised lazily on the first snapshot with the fixed identity
`Cake <snapshots@cake.local>`. It is not the workspace's own repository and never writes to one, so a
project that already is a git checkout keeps its history untouched. It lives under `/home/dev`, the
container's named volume, so it survives a container recreate — the one thing #94's reminder tells the
agent about persistence is what makes the store durable too.

**What it stores, and what it refuses to.** Everything except `.git` at any depth (a user's repository,
whether a directory or a worktree's pointer file), `.cake` (the worktrees a delegation checks out), and
the directories a checkout rebuilds: `node_modules`, `.venv`/`venv`, `__pycache__`, the pytest/mypy/ruff
caches, `.cache`, `.turbo`, `.next`, `.nuxt`, `.parcel-cache`, `.gradle`. A file larger than
`SNAPSHOT_LARGE_FILE_BYTES` (50 MB) is **not** stored but is reported by path and size, because a
372 MB artefact appearing in a packaging step is exactly the thing a one-line summary has to make
obvious, and storing it would make every later commit slow and the volume grow without bound. Those
paths are added to the store's own excludes, so they do not reappear as untracked files either.

**One commit per turn**, subject `turn <n> · <conversation> · <ISO time>`, where `n` counts the
conversation's stored snapshots. Nothing is committed for a turn that changed nothing.

**The reminder says what changed.** Before each turn's reminder is built, Cake reads the store once
(`git diff --numstat`/`--name-status` from the commit the *last* reminder ended at to the newest one,
plus the large-file list and any recent failure) and adds one line to the turn-specific half:

```text
Since your last turn: 12 files changed, 1 deleted, 1 added (372 MB not snapshotted: fabrication/out.zip)
```

The commit it ended at is recorded on the turn's entry beside the reminder, which is what makes "since
your last turn" mean the last reminder rather than the last commit — an unchanged turn adds no line,
and a steer, which carries no reminder, cannot consume the change the next turn has to see. Nothing
is printed when nothing changed. A snapshot that failed is one line (`The last workspace snapshot
failed: …`) so silence never reads as success. `apps/backend/src/snapshots/snapshot-report.ts` is the
pure formatter; a workspace shared by several conversations reports what any of them did, because the
store is the workspace's.

**Restore.** The `snapshots` tool lists the conversation's recent turns and puts one back:
`{ "mode": "list" }`, then `{ "mode": "restore", "turn": 3 }` for the whole tree or with `paths` for a
subset. Before restoring, Cake takes a snapshot of the current state in a commit of its own, so a
restore can itself be undone by restoring that turn — a restore is the one operation here that
overwrites the person's work, and it must not be the irreversible one. A path that is absolute or
contains `..` is refused before it reaches a shell. The Info panel offers the same list with a confirm
step, over `GET /threads/:threadId/snapshots` and
`POST /threads/:threadId/snapshots/:turn/restore`; both run the same commands in the same container, so
the panel and the agent cannot disagree about what is stored.

A verify delegation (`docs/durable.md`, #98) may **list** the store and may not restore it: the
allowlist keeps `snapshots` and the child's selection wraps the tool so `restore` answers a refusal.
Reading is exactly what a verification wants; writing the work tree is what its mode forbids.

A conversation that runs nowhere has no work tree, so it snapshots nothing and the reminder has no
line. A delegation that runs in a worktree under `/home/dev/workspace/.cake/worktrees` is not
snapshotted either: that path is excluded, so a child's work reaches the store once it is merged into
the tree the parent shares.

## Diff and revert

A stored turn can be read before it is restored. A snapshot's parent is the workspace as it was
before that turn, so `git diff <commit>^ <commit>` is exactly what the turn changed: the paths, each
with its added and removed counts, and a three-line unified diff per path. `--no-renames` reports a
moved path as one add and one delete, because that is what a per-path revert can act on. A binary
file is named and counted and never diffed.

**The diff is capped in the container, not in the browser.** The script writes the whole diff to
`$GIT_DIR/cake/turn.diff`, reports its real size, and prints only the first 256 KB, so one 20 MB
generated file costs a bounded response. A file whose body fell past that cap is still listed, with
no hunks and one line saying the diff was clipped — silence there would read as "nothing changed in
this file", which is the opposite of what happened.

**The chip is under the answer, and it means that answer.** Turn numbers count commits, so an
unchanged turn has none and one run can commit several assistant entries: neither position nor time
places a snapshot under a line of the transcript. The `afterRun` hook has the run's answer entry id,
so it rides in the commit subject (`turn 4 · 12 · <iso> · answer 45`), and the list reads it back as
the entry the turn's own chip is drawn under. A snapshot Cake takes of its own accord — the undo
point before a restore or a revert — has no answer and no chip. The chip opens an `OverlayWindow`
(the same window settings use, which fills the screen below `md`), so the transcript keeps its place
while the diff is read.

**Reverting is per path or per hunk.** A whole path goes back to the version its parent commit had;
a path the turn created is removed instead, because the earlier state is a tree without it. One hunk
goes back by `git apply -R` of that hunk alone against the work tree. The client names a path and a
hunk index and never sends a patch: the backend re-reads that file's diff from the store, rebuilds
the patch from the header git printed plus exactly that hunk, and applies that. A hunk whose context
no longer matches — the person edited the file after the turn — fails with git's own reason instead
of overwriting the newer lines; nothing was changed.

**A revert is undoable, like a restore.** Both take a snapshot of the current state first, in a commit
of its own, so undoing a revert is restoring the turn it answers with. The window reads
`GET /threads/:threadId/snapshots/:turn/diff` and reverts through
`POST /threads/:threadId/snapshots/:turn/revert`, which run the same commands in the same container as
the `snapshots` tool, so the window and the agent cannot disagree about what the store holds.

## Why

Three things are coupled today that do not need to be. A workspace and a container
used to be one entity (the container belonged to the workspace, and to the agent
that worked in it), an agent is a row a conversation points at and never leaves,
and a browser tab is the only client anyone thought about. Each coupling costs a
branch somewhere: a container that may or may not belong to a session, a
conversation that cannot change its mind, a UI that assumes it is the only one
looking.

The first of those is settled: environments are rows of their own, named by a
project or by a conversation. What remains below is the rest of the target.

The target is closer to how a coding harness is usually shaped: a workspace is
the machine and the ceilings, an agent is one way of working inside it, and a
conversation is a thread of work that may pass through more than one agent.

## The model

| entity | belongs to | notes |
| --- | --- | --- |
| workspace | owner | the scope conversations and agents live in; holds the **skills** ceiling and the MCP enable list |
| environment | owner | a place to run: kind, folder, image, container. Named by projects and by conversations, never by a workspace |
| agent | owner, or a workspace | a profile: name, prompt, instructions, capability selection, **model**, **thinking level**. `workspace_id IS NULL` makes it global: visible in every workspace of its owner |
| conversation | workspace | carries the id of the agent **currently** running it, which may change |

Two invariants worth stating because they drive the code:

1. A conversation that runs nowhere is a valid state, and the one a fresh chat
   starts in. The tools it is missing are not offered, so a call never fails for a
   container the user did not name.
2. An agent never "needs" a container, and never names one. `agents` and
   `environments` have no relationship to decide. A global agent is no different: it
   runs where the conversation runs, which the thread and its project decide.

## Agents

An agent stays a profile with its own capability selection (`tools`,
`mcp_servers`, `skills`), with skill and MCP selections inside the workspace's ceilings, its own `system_prompt_append`
and `instructions`, and gains three columns it does not have: `allowed_models`,
`model` and `thinking_level`. Those are what a client changes when a user says
"use the cheaper model here" — settings, not identity.

The application settings own the shared base system prompt. Every conversation
receives it first, from the `cake` extension's `cake-system` section; the agent's
system prompt append and instructions follow as separately labelled parts. Both
the base prompt and the append are frozen when the conversation sends its first
message, so editing either steers new conversations only — see
[`docs/durable.md`](./durable.md). New agents start with an empty append. The durable `pi.system` entries are projected
into context rows in the transcript, so readers can expand the exact prompt
sections and see tools added or removed for each context change.

Which accounts may pay for an agent's calls is not decided by the workspace: one
install-wide list of models is served by every connected account, and each model's
route says which of them pays. An agent names a model of that list, and the workspace
keeps only its spend cap. See [`docs/providers.md`](./providers.md) — that document
also fixes how spend is attributed, which is the same machinery as `model` (an
account, a model, a price) seen from the other end.

Keeping the capability selection per agent is what makes **plan mode** and
**build mode** the same feature as any other agent: an agent whose selection is
read-only is a plan agent. No new concept, no mode flag on a conversation.

`agent.ts` stops holding `MODEL` as a constant and reads the active agent's
settings when it opens the harness.

## Conversations

`chat_threads.agent_id` stops being `NOT NULL` identity and becomes **the agent
in use**, changeable. The conversation itself is filed under the workspace, which
is what makes "switch the agent" possible without losing the thread.

A conversation may also carry its own overrides (model, thinking level and key)
so that changing one conversation's model does not rewrite the agent for every
other conversation using it. **Decided:** the agent holds the real settings; a
conversation override is written only when a user sets one for that conversation.
Switching agent **keeps** the overrides that still hold — a model the workspace
allows is the same model whichever agent runs it — and clears only the ones the
workspace no longer honours, naming them in the response so the change is not
silent.

## Switching the agent mid-session

`chat_threads.agent_id` is **the agent in use**, changeable:
`PATCH /threads/:id/agent` writes the row and nothing else, and the switch takes
effect from the next message because the agent is resolved per submission — a run
in flight is never interrupted or restarted.

The prompt is assembled per request from the agent that is active *now*: its
tools, MCP servers, skills and callable sub agents travel in the turn's reminder,
and its system prompt append travels in the system message. What does **not**
change is the app-wide system prompt: it is frozen per conversation on the first
message (`docs/durable.md`), because the provider caches the longest identical
prefix of a request and a prompt that moves up front invalidates everything after
it. The append is frozen per (conversation, agent) for the same reason, so a
conversation that switches back to an earlier agent resumes the text that agent
started with rather than today's setting.

Each switch appends one **display-only** entry, `cake.agent-switch`, carrying the
new agent's id and name. The transcript renders it as a *Switched to …* divider;
the model never reads it, because the entry contributes no message to context. Two
honest answers were considered:

- **A divider the model cannot see (decided).** The person learns where the
  conversation changed hands, and prompts keep the shape that caching rewards.
- **A marker message telling the model that earlier turns ran under other
  instructions.** Clearer to the model about history, but it is a user message the
  person did not write, and it rewrites the start of the context on every switch.

What is explicitly not done: silently swapping the instructions and letting the
model infer. That is what the reminder covers — it is rebuilt from live rows on
every submission, so the turn after a switch is told what the new agent can do.

## The container

- **The database row is the workspace; creating it starts nothing.** Workspace
  create writes the row. `workspaces.container` stops being a nullable jsonb
  holding a *reference* and becomes the container's identity and its last reported
  state.
- **It boots on demand** — on the first message in the workspace, or when someone
  presses "start". A workspace nobody talks to costs nothing, and the manual start
  is the same call for an operator who wants a shell before there is a
  conversation.
- **It stops itself when idle.** Idle means no SSH session, no message and no
  meaningful CPU for *n* minutes — the CPU floor matters because a ten-minute
  build sends no messages — where *n* is a per-workspace setting that can also be
  "never stop". Stopping is not deleting: volumes and the row stay, the next
  message boots it, and the reconciler re-establishes the declared state.
- **Health is observed and streamed, not inferred.** The backend polls the
  container's state and resource use (CPU, memory) and publishes it on the same
  event stream as everything else, so the frontend shows a live state rather than
  a value fetched on page load. This is what makes lazy boot honest: the workspace
  shows *starting*, *running* or *failed* instead of an empty terminal.
- **Changes to the environment go through the backend, not through the agent's
  shell.** Agents keep running commands inside the container — that is their job —
  but *changing* the environment (a tool version, a package, a service, an
  env var) is a request the agent sends to the backend, applied from the declared
  document and recorded as an entry.

Three consequences, decided rather than left to the implementation:

**A message that arrives while the container is stopped is held, not refused.** The
message is durable before the model runs, so the turn becomes *waiting for
container*, runs when the container reports *running*, and reports a stated failure
if it never does. Refusing would throw away what the user typed and teach them
nothing; the row exists in either case, so the workspace is never lost.

**A change request is queued into the declared document, not applied beside it.**
The reconciler stays the only writer of the environment, so there is one code path
whether the change came from an agent or from an operator, and no window where the
document and the container disagree. The request returns the projected plan — what
would change — and the applied result arrives as an entry.

**"Idle" means no message, no SSH session and no meaningful CPU.** Two clocks, not
one: a ten-minute `pnpm build` sends no messages and is obviously not idle. The CPU
floor is nearly free to observe because health is already being sampled for the
stream, and it is the difference between a workspace that stops under a running
build and one that does not.

A fourth is inherited rather than decided here: **one turn at a time per
conversation**. The supervisor already single-flights a reopen
(`Supervisor` in `apps/backend/src/agent.ts`), and appends go through the durable log, so a
second device's message queues behind the running turn instead of interleaving with
it. Two devices therefore cost one turn each, in order — which is also what makes
per-call usage rows unambiguous.

The last point is not about sandboxing the agent. It is what keeps the declared
and actual state from drifting: the reconciler's whole premise is that the
document is the truth, so a change made by a `apt-get install` the document never
saw is reverted on the next apply and looks like a bug. Funnelling mutations
through the backend makes each one a visible, attributable, reviewable record —
the same path an operator's change takes, with the same audit trail. SSH remains
the human's door, and an SSH user is precisely the signal that a human is present.

## Multiple devices

One account is expected to be signed in on several clients at once — a laptop, a
phone, a second browser — and to move between them mid-conversation. Two
consequences:

**Changes must reach other clients.** A switch, a rename, a settings change or a
new message cannot be something only the tab that caused it ever learns. The
backend serves one event stream per client (`GET /events`, server-sent events
over the existing Fastify reply, no new dependency) and broadcasts the same
events to every session of the owner. SSE rather than WebSocket because every
event here flows one way; actions stay ordinary requests.

**Devices are named and revocable.** Today `sessions` records a token hash and a
`last_seen_at`, which is enough to authenticate and useless to a human. The plan:

- a `devices` table: id, user id, name, first seen, last seen, revoked at;
- `sessions.device_id`, so revoking a device drops the sessions that belong to
  it;
- the first sign-in from an unrecognised device opens a half-authenticated
  session that may do nothing but name the device — the same shape as the
  existing `must_change_password` and second-factor steps;
- Settings → Devices lists them with last-seen times and a "sign out" action per
  device.

Recognising a device is a cookie set at first sign-in (a device token, separate
from the session token, so signing out does not orphan the device's identity).
Nothing about the browser is fingerprinted: the cookie *is* the identity, and a
fingerprint is only ever a display hint.

## Order of work

1. This document.
2. Migration and entity change: **done, the other way round.** `dev_environments`
   became `environments` with a `kind` and a working `folder`, `workspace_environments`
   and `agent_environments` were dropped, and the routes moved under `/environments/:id`.
   A project names its environment (`projects.environment_id`, refused on delete) and
   a conversation with no project names one for itself (`chat_threads.environment_id`).
   A workspace no longer creates one with itself, and an agent never names one: see
   "Tool execution now" above and [`docs/terminals.md`](./terminals.md).
3. Lazy boot and state streaming: the container starts on the first run that
   resolves its execution environment or on an explicit start. Idle stopping and
   broadcasting state are still ahead.
4. Agent settings: `allowed_models`, `model` and `thinking_level` on `agents`,
   read at harness open, `discard()` on change.
5. Conversations: `agent_id` becomes the active agent, the switch route, the
   marker entry, per-request prompt assembly.
6. Accounts and spend: `provider_accounts`, the merged model list with its routes,
   usage rows and the plan meters (see [`docs/providers.md`](./providers.md)).
7. Devices: the table, the naming step, the settings screen, session revocation.
8. Events: `GET /events` and a broadcast on every mutation another client cares
   about. The client that consumes it is the owner's change, not this one.

Steps 4 and 5 are the vertical slice that proves the idea; 2, 3, 6, 7 and 8 are
mechanical once the shape is agreed, though 6 is the one with external API risk.

## What this deletes

- `workspaces.container` as a nullable jsonb holding a container *reference* —
  gone since migration 9, which gave environments rows of their own.
- `workspace_environments` and `agent_environments`, and the "which environment is
  this workspace/agent attached to" questions they answered. The frontend's agent
  environment picker went with them; a conversation's place is read from its
  project or from the environment it named, never from its agent.
- `MODEL` as a module constant in `apps/backend/src/agent.ts`, and `createModels`
  opening the provider from a process-wide key: which credential pays becomes a
  per-workspace question.
- Any path where an agent's shell is the way the environment is changed.

## Open

- **Does the switch interrupt a running turn?** A turn in flight belongs to the
  old agent; refusing the switch until it finishes is simpler and predictable.
- **Marker entry shape.** Whether it is a `system` entry with rendered text, or a
  dedicated entry kind the UI renders as a divider. A dedicated kind keeps the
  model's context clean and the transcript readable; the cost is touching the
  entry union and teaching every reader — model context, transcript, export — to
  skip it.

