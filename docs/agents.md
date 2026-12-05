# Agents, grants and the runtime

An agent is a profile, not a place: a name, a prompt, instructions, a model, a thinking level
and a capability selection. What a conversation runs in is decided by the project it is filed
under, or by the environment it names for itself — never by its agent.

Status: **implemented**, except where a paragraph says otherwise.

## The model

| entity | belongs to | notes |
| --- | --- | --- |
| environment | owner | a place to run: kind, folder, image, container. Named by projects and by conversations, never by an agent |
| agent | owner | a profile: name, prompt, instructions, capability selection, model, thinking level. `project_id IS NULL` makes it global; a row with a `project_id` is that project's own |
| conversation | owner | carries the id of the agent **currently** running it, which may change, and optionally the project it is about and the environment it runs in |

Two invariants drive the code:

1. A conversation that runs nowhere is a valid state, and the one a fresh chat
   starts in. The tools it is missing are not offered, so a call never fails for a
   container nobody named.
2. An agent never "needs" a container, and never names one. `agents` and
   `environments` have no relationship to decide. A global agent is no different: it
   runs where the conversation runs, which the thread and its project decide.

## Where a conversation runs

Environments are their own rows: a name, a `kind` (`docker-container` so far), a working
`folder` (`/home/dev/workspace` by default), the image Cake provisions and the container id
Docker answers with. A project names one (`projects.environment_id`, and a delete is refused
while a project still names it) and a conversation with no project may name one for itself
(`chat_threads.environment_id`).

One resolver answers where a conversation runs
(`apps/backend/src/environments/thread-environment.ts`):

| conversation | runs in | cwd |
| --- | --- | --- |
| in a project that names an environment | that environment | `environment.folder` + project folder + area path |
| in a project that names none | nowhere | — |
| no project, an environment named for the chat | that environment | `environment.folder` |
| no project, none named | nowhere | — |

A project with no folder (`''`, which is what every project converted from a workspace has)
runs directly in the environment's folder.

"Nowhere" is a working state, not an error: the conversation reads and writes its items, and
only environment-free tools are offered. Granted `read`, `write`, `edit` and `bash` operate
through a pi-env daemon in that environment's container, as `dev` in its folder. The first run
starts a stopped container through `EnvironmentApi.start()` and deploys the versioned daemon if
needed. See [`docs/durable.md`](./durable.md) for the stdio bridge, handshake and connection
lifecycle.

## Grants

Tool grants are effective at conversation creation and before every submission: an agent with
`allowAll` receives every available registry tool, and a restricted agent receives exactly its
available grants. A skill grant and an MCP server grant are that agent's own: a skill's
instructions load on demand through the `skill` tool, and a server's tools join the turn under
`mcp__<server>__<tool>` when that server is granted.

A remote MCP server is called from the backend; a stdio server is a process started through
the environment's pi-env daemon, so a conversation that runs nowhere can run the first and not
the second. Neither goes through the tool catalog, which stays a snapshot of the registry taken
at startup. MCP servers are described once for the install in Settings → MCP; a project enables
the ones its conversations and agents may use, and an agent's grant names the server *and* the
auth method its runs spend. See [`docs/mcp.md`](./mcp.md).

A grant is not the last word on a call: the approval policy decides what happens to one call of
a granted tool — run it, stop and ask a person, or refuse it — and keeps a durable record of
every answer. See [`docs/approvals.md`](./approvals.md).

The registry syncs into the tool catalog at startup, and the global profiles are seeded once
per owner from that catalog. A profile with no project of its own (`agents.project_id IS NULL`)
is **global**, and every project may use the global profiles plus its own. Three are seeded:

- **Build** is the global default: allow-all, and the agent a conversation with no agent of its
  own answers with.
- **Plan** is granted `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`,
  `todo_update` and the read-and-add half of the project tools (`project_read`,
  `project_item_add`, `project_link`) — it may write the list it is planning, but not
  `todo_complete`, which runs the container's checks, and plan mode has no container.
- **Explore** is a sub agent with read-only grants (`read`, `grep`, `find`, `ls`, `git`,
  `web_fetch`, `project_read`) and `callable_by_all`, so `delegate` exists without anyone
  creating a sub agent first. A sub agent is callable by the agents its editor names, and by
  every agent in reach when `callable_by_all` is set: global, or filed in the same project the
  run happens in.

Every one of them is seeded with its charter in `agents.instructions`, the one prose field a role
has of its own. It rides the stable half of the per-turn reminder (see
[`docs/prompts.md`](./prompts.md), layer L1) and is read from the row on every turn, so editing it
reaches the next turn instead of waiting for a new conversation the way the snapshotted system
prompt does:

- **Build** carries `BUILD_AGENT_INSTRUCTIONS`, the Builder charter: read before you write, follow
  the conventions in the file, change only the behaviour that was asked for, prove it with the
  check the repository declares in `.cake/checks.json` (or the test, typecheck or build it
  provides), treat the branch as shared — no force-push, no amending a pushed commit — and report
  what changed and what could not be verified. 1,307 characters, ≈327 tokens, inside the 60–330
  token charter budget.
- **Plan** carries `PLAN_AGENT_INSTRUCTIONS`: investigate read-only, ask only when the answer
  changes the plan, and produce ordered steps naming the files, never claiming to have written
  one.
- **Explore** carries `GLOBAL_EXPLORE_INSTRUCTIONS`: read and report, name the file and line
  behind each finding, and say what could not be determined.

The seed only ever inserts a profile that does not exist yet (`NOT EXISTS` on the name), which is
what makes it safe on every boot and also what would leave an existing Build without a charter.
Migration 55 is the one statement that closes that gap: it writes the Builder charter on the global
Build **only where `instructions` is still empty**, so a Build whose charter someone edited keeps
that text. The other charters (Planner, Investigator, Verifier, Reviewer, Operator) arrive with
the roles themselves — see [`docs/agent-model.md`](./agent-model.md).

A global profile's grants are resolved per run: `grant ∩ what that project enables ∩ what the
registry offers`. A tool, skill or MCP server the project does not enable is dropped silently
for that run, and a project's Agents and Sub agents tabs show global rows read-only, naming what
they cannot use there and linking to Settings → Agents & prompts, the one place a global profile
is edited. A project-owned agent stays bounded when its grant is written, and its grants are
edited on that project's page.

Which accounts may pay for an agent's calls is an install-wide question: one list of models is
served by every connected account, and each model's route says which of them pays. An agent
names a model of that list, and a monthly ceiling belongs to a project rather than to an agent.
See [`docs/providers.md`](./providers.md).

Keeping the capability selection per agent is what makes **plan mode** and **build mode** the
same feature as any other agent: an agent whose selection is read-only is a plan agent. No new
concept, no mode flag on a conversation.

## Co-author on commits

An install can name itself as co-author of every commit its agents make, the way a coding
assistant adds its trailer. The setting is instance-wide, and off until it is turned on in
**Settings → Agents & prompts**:

- **Add Cake as co-author** (off by default) puts one line at the end of each commit the agent's
  shell makes: `Co-Authored-By: Cake <364573380+Cake-harness@users.noreply.github.com>`. The
  address is the GitHub `noreply` address of the `Cake-harness` account, so GitHub draws Cake's
  avatar on the commit instead of a blank one.
- **Use a custom co-author**, which only appears once the first box is ticked, reveals a name and
  an email that replace the default line — a company bot account, say. They are kept together or
  not at all: a name without line breaks or `<>` (either one would end the trailer, or start a
  second) and an address that is one. An empty pair is not stored as a custom co-author — the
  default address answers for it — and turning the first box off keeps the pair, so turning it
  back on restores the same identity.

**The trailer is a hook, not a prompt.** A model forgets instructions, and a rule about commit
message formatting is exactly the kind it forgets under pressure. So the workspace image
installs a `prepare-commit-msg` hook that runs `git interpret-trailers --in-place --if-exists
addIfDifferent --trailer "Co-Authored-By: $CAKE_CO_AUTHOR"` on the message file. `addIfDifferent`
is what makes an amend idempotent: the line is already there, so it is not added twice, while a
different `Co-Authored-By` line already in the message — a person's, or another agent's — is kept
and this one added beside it.

**The hook is reached through the environment of one run, not through `/etc/gitconfig`.**
`core.hooksPath` is not additive: a system-wide value would replace the hooks directory of
*every* repository in the container, for the commits a person makes over SSH as much as an
agent's, and a repository that ships its own hooks (husky's `.husky/_`, lefthook) would override
it anyway, silently getting no trailer. So the shim directory — `/usr/local/share/cake/git-hooks`,
one shim per client-side hook name git knows — is named only in the environment the backend adds
to an agent's shell call: `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=core.hooksPath`,
`GIT_CONFIG_VALUE_0=/usr/local/share/cake/git-hooks`. Git's environment config outranks a
repository's local config, so the shims run for an agent's commit even in a husky repository, and
they run for nothing else.

**A shim hides nothing.** Each one resolves the directory git would have used without it — the
repository's own `core.hooksPath` when it sets one (a relative path is against the worktree top
level), else its `.git/hooks` — and executes the same-named hook there with all its arguments,
its stdin and its exit code. A project's checks still run, and still fail the commit when they
fail. `prepare-commit-msg` does its trailer work first, then chains.

**Only an agent's commits carry it.** The shims act only under that environment, and the only
thing that sets it is a `bash` call the backend runs for a conversation: `runShell` adds the
whole trailer value as `CAKE_CO_AUTHOR` and the three `GIT_CONFIG_*` variables to the exec's
`env`, from the setting read at that moment. A person's SSH session and their own terminal have
none of it, so their commits are entirely their own. Reading the setting per call rather than
per container is what makes an edit apply to the agent's next command without restarting
anything.

**What it does not reach.** `git commit --no-verify` skips `pre-commit` and `commit-msg`, not
`prepare-commit-msg`, so an agent cannot opt out that way. An agent's shell also sees
`core.hooksPath` as the shim directory in `git config`, since that is the value it is running
under. Snapshot commits are made with the variable absent, so they are Cake's own bookkeeping and
carry no co-author line — and turning the setting off removes the trailer from the next commit on.

## Switching the agent mid-session

`chat_threads.agent_id` is **the agent in use**, changeable: `PATCH /threads/:id/agent` writes the
row and nothing else, and the switch takes effect from the next message because the agent is
resolved per submission — a run in flight is never interrupted or restarted.

The prompt is assembled per request from the agent that is active *now*: its tools, MCP servers,
skills and callable sub agents travel in the turn's reminder, and its system prompt append travels
in the system message. What does **not** change is the app-wide system prompt: it is frozen per
conversation on the first message ([`docs/durable.md`](./durable.md)), because the provider caches
the longest identical prefix of a request and a prompt that moves up front invalidates everything
after it. The append is frozen per (conversation, agent) for the same reason, so a conversation
that switches back to an earlier agent resumes the text that agent started with rather than today's
setting.

Each switch appends one **display-only** entry, `cake.agent-switch`, carrying the new agent's id
and name. The transcript renders it as a *Switched to …* divider; the model never reads it, because
the entry contributes no message to context.

## Multiple devices

One account is expected to be signed in on several clients at once — a laptop, a phone, a second
browser — and to move between them mid-conversation. The backend serves one event stream per
client (`GET /events`, server-sent events over the existing Fastify reply, no new dependency) and
broadcasts the same events to every session of the owner. SSE rather than WebSocket because every
event here flows one way; actions stay ordinary requests.

A turn is single-flighted per conversation (`Supervisor` in `apps/backend/src/agent.ts`) and
appends go through the durable log, so a second device's message queues behind the running turn
instead of interleaving with it.
