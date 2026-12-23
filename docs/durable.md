# Agent runtime: pi-durable in the backend

Research notes and the architecture decision for running agents in Cake.
Written so an agent (human or AI) can pick this up without re-reading upstream.

Status: **chat and container tools over Postgres.** `apps/backend` runs a durable
`Harness` over [`chord-postgres`](https://github.com/Tctcl/chord-postgres)'s pi-durable
storage (`postgresStorage()`, tables in the `cake_durable` schema) and keeps one
conversation per row of `chat_threads`. The adapter Cake used to own is gone; see
[`docs/postgres-adapter.md`](./postgres-adapter.md) for what it was.
The agent profile chooses the model, thinking level,
system prompt append, instructions and granted tools. Application settings supply
the shared base system prompt. Reads are paged (`GET /threads/:threadId/messages`,
an opaque cursor). A run streams as server-sent events
(`GET /threads/:threadId/stream`): each frame is the newest window of the
transcript plus the live run (reasoning, partial text, tool slots) and the usage
totals. `apps/agent` runs the environment bootstrap, not the harness. MCP servers and
skills are stored but are not wired into runs.

`GET /threads/:threadId/insights` reads the transcript rather than any stored summary: every
assistant message carries the usage, model and timestamps of the request that produced it, so
the context over time and the spend by model and by agent are derived on each call
(`apps/backend/src/insights.ts`, a pure function over entries). It pages the history
newest-first up to a ceiling, reads the conversation's active context separately for what the
next request carries, and walks each delegation's child conversation for the sub agents' lanes
— see [`apps/backend/README.md`](../apps/backend/README.md#insights).

Upgrades: the pi-durable release line moves by hand, and each move records the
contract changes and where Cake met them — currently
[`docs/port-pi-durable-1.10.0-to-1.11.0.md`](./port-pi-durable-1.10.0-to-1.11.0.md), and before it
[`docs/port-pi-durable-1.9.1-to-1.10.0.md`](./port-pi-durable-1.9.1-to-1.10.0.md).

## The stream is a view, not a gate

A run never depends on a viewer. `GET /threads/:threadId/stream` is a projection of
the durable log: `agent.watch` reads the newest window and follows commits, and the
route writes each frame to a socket whose return value nobody inspects. A client
that stops reading grows its own socket buffer — past 4 MiB its frames are dropped
altogether, because the next frame is a whole window — and the run does not slow
down. Closing the tab only calls `detach()`.

Because the socket is that thin, the client has to be able to rebuild it. Each
frame carries `sequence` (a process-wide counter that only ever grows) and
`emittedAt` (when the frame was built), and an idle stream sends a named
`event: ping` with the server's time rather than an SSE comment: an `EventSource`
never sees comments, so a comment could not tell a quiet socket from a dead one.
The stream also opens with `retry: 3000` for a client that reconnects natively.

`apps/frontend/src/lib/chat-store.ts` owns one connection record per thread. On
`error` it closes the source and reopens on its own schedule — 1 s doubling to a
30 s cap, jittered down by up to a quarter so tabs do not return in step — because
the browser's own retry gives up for good on a non-200 answer (a restarting
backend, a proxy in front of it). On a reconnect, and when the tab becomes visible,
is restored from the back/forward cache, or comes back online, it re-reads the
newest transcript page, so history rather than the socket is authoritative: the
window is replaced, older pages the reader paged in stay, and ids make the merge
duplicate-free. While the stream is down the pane says the transcript may be out
of date and stops presenting a frozen `running` slot as live; a connected stream
that has said nothing for three pings (45 s) is treated as dead on the next
wake-up, and says how long it has been quiet.

Stuck is therefore observable from the client: a running tool slot shows how long
it has been running, and the server writes every `SessionFailed` and every
`Supervisor.discard()` to the process log with the thread id. That is the
distinction the diagnosis could not make from the outside: a slot that reaches
`done` while the tab still showed `running` was a stale view, and a slot that
never moves is a run.

## Prompt context in the transcript

The app's System prompt setting is rendered by the process-wide `cake` extension
as the `cake-system` section before each request, and the agent's system prompt
append follows it as the `instructions` section. Both are identity, so they stay
in the system message: durable records them as `pi.system` entries and renders
them again on every request. The transcript projects those entries into collapsed
context rows; expanding a section shows the recorded text, while later changes
appear as **Context updated**.

Both texts are **frozen per conversation**, because a provider caches the longest
identical prefix of a request: anything that changes up front invalidates every
cached token after it. `conversation_prompts` holds the app-wide prompt a
conversation sent on its first request, and `conversation_agent_prompts` holds the
append each agent started with in it (`src/agents/prompt-snapshot.ts`). The
snapshot is written by the request that first renders the section, so editing
either setting steers new conversations and running ones keep the text they
started with; the transcript shows no change, which is the point. The append is
keyed by (conversation, agent), so switching agents gives the conversation that
agent's own frozen append and switching back resumes it rather than today's
setting. Delegations freeze `subagent_system_prompt` the same way, in the child
conversation, on the first message it answers.

## Steering a run in flight

A message sent while the agent is working is a **steer**, not a follow-up.
`src/agents/steering.ts` submits it with `whenBusy: "steer"` and
`whenIdle: "reject"`, so durable places it at the run's next boundary — after
the tool round it is waiting on, before the request that follows — and the model
corrects course inside the same run instead of after an answer it has not given
yet. Durable decides "is a run working" in the same commit as the admission, so a
message that arrives just as the run ends is refused with `ConversationIdle` and
submitted again as an ordinary turn; it cannot be steered into nothing and it
does not lose the reminder it is owed. A steer therefore carries no reminder of
its own — the model already has the reminder of the turn being steered — and the
transcript renders it as a plain user line, with no collapsed **Reminder** row.

On the client the line is optimistic until its entry exists: `chat-store.ts`
shows it in the transcript under the message it followed and drops it when the
stream carries the stored entry. A steer waiting for a tool round therefore
stays in the chat with the rest of the transcript, reading as on its way, rather
than sitting in the composer as if it had not been sent.

## Pinned state

A long conversation loses its middle to compaction, and the expensive loss is
the negative knowledge: which approach already failed, which reading of a
footprint was wrong. The `state` tool lets the agent write a block of decisions,
open questions and dead ends for its own conversation, and the reminder re-states
it on every turn — both the full account and the shortened "unchanged since your
last turn" line — before the instructions' consequences are needed and after a
compaction has summarized the turns that produced it. It lives in
`conversation_state`, one row per conversation, capped at 4,000 characters,
replaced whole rather than appended: the agent decides what is worth keeping, and
a block nobody prunes stops being a memory aid. A sub agent's conversation has
its own block, and switching agents keeps the conversation's, because it is the
conversation being carried on.

## Todos

The agent keeps a task list of its own per conversation. It is a Cake table,
`conversation_todo_items`, one row per item, and it belongs to the conversation for
the same reason the pinned block does: compaction summarizes entries rather than
rows, and switching agents is one `chat_threads.agent_id` write, so neither loses the
list. A sub agent's conversation has its own list, because a child conversation has
its own id.

Two tools own it. `todo_update` writes the whole ordered list atomically: omitted
items are deleted, at most 40 exist, at most one is `in_progress` — parallel work goes
through sub agents, which have their own lists — and `done` is refused with a message
naming `todo_complete`. `todo_complete` is the only path to `done`: for an item with
checks the harness runs them, sequentially and in the environment's container, and marks
the item done only when every one passes; a failing run leaves it `in_progress` with
the evidence, and the tool result is an error so the model cannot read it as success.
An item with no checks is completed at the agent's word, which the result says
plainly. Caps: 40 items, 8 checks each, a 4 KiB clipped output per check, 60 s per
check by default (600 s at most) and 10 minutes for one `todo_complete` call.

Checks run inline, in the tool call, through the same environment a shell tool uses:
the answer is the model's next step, and a background job could not say whether the
item is done — the thing being asked. A check's `expect` is an exit code, a substring
or a regular expression, evaluated against the clipped output plus the real exit code,
so a tool that exits 0 while printing `0 violations` and one that exits 0 alone are
both expressible. A timeout, an unreachable container and exit 127 are recorded as
failed checks rather than thrown away.

The evidence is a `cake.todo-check` entry, written as a notice so the model reads it
at its next boundary and the transcript shows it as a check line rather than as
something the person typed. It is written only when checks actually ran and the
outcome differs from the last recorded run for that item: one entry per tick would
bury the transcript. A completion without checks writes no entry, and the tool result
says so.

The stream frame carries the list with status, times and exit codes but no output —
40 items at 4 KiB each would ride every frame. The tab fetches the output on demand
from `GET /threads/:threadId/todos` and `GET /threads/:threadId/todos/:itemId`. The
reminder states the list in its turn half, never in the basis, so an edit does not
re-buy the tools and sub-agent account; the shortened "unchanged" reminder repeats it
because a compaction removes the turn that carried it. A delegation started with
`todoId` links a sub agent to one of the caller's items; the parent's reminder and tab
show it as counts (`sub agent Build: 2/5 done`), never as the child's items.

Staleness is not built in this version: a passed check stays evidence after the
tree moves on. Detecting that needs a tree identity per item, which is deferred
until snapshots are the normal way a turn starts.

### Repository checks

A repository declares its own checks once, at the root of the work tree, and an item
may name one instead of spelling out a command:

```json
{
  "checks": {
    "typecheck": {
      "command": "pnpm typecheck",
      "expect": { "kind": "exit", "code": 0 },
      "timeoutSeconds": 300
    },
    "lint": { "command": "pnpm lint", "expect": { "kind": "exit", "code": 0 } }
  }
}
```

JSON rather than YAML or TOML because it needs a parser Cake already has: a dependency
for a file of five command lines would be the wrong trade. The file is written by hand
and validated with zod at the edge, so a typo is refused with the field named instead
of being dropped — a silently ignored `timeoutSeconds` is a check that times out at
60 s and looks like a flaky build. Its shape, as JSON Schema:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["checks"],
  "properties": {
    "checks": {
      "type": "object",
      "propertyNames": { "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]*$", "maxLength": 60 },
      "additionalProperties": {
        "type": "object",
        "additionalProperties": false,
        "required": ["command", "expect"],
        "properties": {
          "command": { "type": "string", "minLength": 1, "maxLength": 1000 },
          "expect": {
            "oneOf": [
              {
                "type": "object",
                "additionalProperties": false,
                "required": ["kind", "code"],
                "properties": { "kind": { "const": "exit" }, "code": { "type": "integer" } }
              },
              {
                "type": "object",
                "additionalProperties": false,
                "required": ["kind", "text"],
                "properties": { "kind": { "const": "contains" }, "text": { "type": "string", "minLength": 1 } }
              },
              {
                "type": "object",
                "additionalProperties": false,
                "required": ["kind", "pattern"],
                "properties": {
                  "kind": { "const": "regex" },
                  "pattern": { "type": "string", "minLength": 1 },
                  "flags": { "type": "string", "default": "" }
                }
              }
            ]
          },
          "timeoutSeconds": { "type": "integer", "minimum": 1, "maximum": 600, "default": 60 }
        }
      }
    }
  }
}
```

A name is an identifier (`^[A-Za-z0-9][A-Za-z0-9_.:-]*$`, at most 60 characters), because
it is what an item writes in `{"use": "typecheck"}` and what a result is keyed by. In
`todo_update` a check is either that reference or the spelled-out form it already took;
the discriminator the item rows carry (`kind: command` or `kind: repo`) is written by
the tool, so the model never has to say it. A reference is stored as a reference: at
`todo_complete` the file is read through the conversation's environment and the name is
resolved against it, so an item is held to the file as it is when it is completed, not
as it was when the item was written.

Every way that can go wrong is a failed check with the reason, never a silently passing
item and never a thrown tool error: no `.cake/checks.json` in the work tree, a file Cake
cannot read, a file that is not valid JSON or does not match the schema, and a name the
file does not declare (the failure names the ones it does). The file is read only when
an item actually references it — a check spelled out costs no extra round trip.

The reminder names the declared checks in its **stable** half, the half a turn compares
against the turn before it: the list is the offer the model picks from, so a changed file
re-buys the account the way a changed tool grant does, and an unchanged one costs the
digest line. A file that cannot be used is stated there too — `Repo checks: .cake/checks.json
cannot be used — …` — because otherwise the model references names that will fail.

## Switching the agent

`PATCH /threads/:id/agent` points a conversation at another live agent of the
same reach. `chat_threads.agent_id` is the agent in use, so the switch is one
row write and takes effect from the next message: the agent is resolved per
submission, so nothing interrupts a run in flight. A conversation's run-settings
overrides (model, thinking level, key) stay with the conversation unless the
model list no longer honours one, which the response reports as
`clearedOverrides` so the client can say what it dropped.

The switch also appends one display-only entry of kind `cake.agent-switch` to the
conversation. It carries the new agent's id and name and no `model`, so the
transcript renders it as a **Switched to <agent>** divider while the model never
reads it: no fake user message, no second copy of anything the reminder already
says.

A conversation may name a global agent as well as one of its project's own: the
boundary is "same project or global", so Build, Plan and a global sub agent answer
in every project. A global agent has no project of its own, so the project a run
happens in comes from the thread: its container, the capabilities it does not
exclude, its MCP auth choices and its budget. The tool selection is resolved from
those rows on every turn, which is what makes one global profile behave correctly in
a project that excludes part of what it was granted.

Everything that can change between two turns is not in the system message. The
agent's instructions and a compact account of the turn — its tools with a
one-line purpose each, the sub agents `delegate` may call with their default and
allowed models, and its skills — travel as a **reminder**: a second text block of
the user's own input, built fresh in `src/agents/turn-reminder.ts` on every
submission from the live rows, so a sub agent assigned or a tool granted between
two turns is named from the turn that sees it. The reminder is recorded in the
entry's `data` (`kind: cake.turn`), which is what lets the transcript show it as a
collapsed **Reminder** row under the user's line while the bubble keeps only the
words the person typed. A steer joins the run in flight and carries no reminder.
Sub agents get the same shape — their instructions and their own tools, never
`ask_user` or `delegate`. The reminder has two halves, which is what keeps it
cheap: the offer (instructions, tools, sub agents, skills) is compared with the
turn before, and only what moves — the container's state and what the tree
became since the last reminder — is repeated every time. The snapshot store's
commit is recorded on the turn's entry beside the reminder for the same reason:
it is what "since your last turn" measures from.

The reminder also carries what is true of this turn and no other: the container's
own account of itself (its OS, shell, network, `sudo`, uptime, and which of a
fixed tool list is on PATH, all validated against that list before the model sees
them) and, when the container booted after the person's last message, a line
saying it was recreated so `/usr` is gone. The boot instant is absolute and
recorded with the cached capability manifest, so a stale manifest dates the boot
correctly rather than claiming a recreate that did not happen; what it cannot
promise is being current, so a recreate is noticed at the first probe after it,
at most one manifest TTL (60 s) late.

When the offer is the one the turn before it was given, the reminder is one line
saying so plus those facts instead of the whole account. That is only safe while
the turn carrying the account is still in the context durable sends, so the
decision (`offerReminder()`, fed by `src/agents/previous-turn.ts`) pages the log
backwards until it finds both the person's last message and that turn's recorded
basis; a compaction or a reset above it, or a scan that reaches its ceiling
without finding it, sends the full reminder again.

Tool call arguments and results are clipped to 4,000 characters in stream frames.
When a reader expands a clipped call, `GET /threads/:threadId/tool-calls/:callId`
loads the complete recorded arguments and result from the conversation entries.

## Stopping a run

`POST /threads/:threadId/stop` interrupts the run in flight and is the only way
to end one that the person started and the agent has not finished. It calls
durable's `Conversation.abort()`, so the semantics are durable's, not Cake's:
queued inputs are withdrawn rather than started, the answer written so far is
committed as an aborted assistant entry, and the live state records the run as a
`runFailure` with reason `aborted`, which the transcript renders as **Stopped**
rather than as a failure of the agent. The route answers when the abort has
finished, so a `200` means the conversation is idle again; stopping an idle
conversation is not an error and leaves it as it was. The abort's default scope
leaves background work alone, so a compaction the conversation does not wait for
is not cancelled with the answer it was summarizing.

## Resuming what a restart cut off

Durable keeps the work: a task a crash, an eviction or a `close()` interrupted is still live
after the storage is reopened, and `Harness.resume()` continues it. Nothing called `resume()`, so a
run the backend restarted under sat as a live pending task forever while the pane kept its spinner.
`threads/resume-runs.ts` is that call, and it decides per conversation first:

- **What counts as interrupted.** `harness.inspect()` after the reopen: a conversation with a live
task in state `pending` was cut off. A parked call (an `ask_user` question, an approval gate) shows
as `sleeping` and survives a restart without being interrupted, and a task the scheduler already
marked `abortReason: "restart"` aborts itself, so neither is a decision here. A queued submission
with no live task is not a cut-off run either: it waits for the next input, as before.
- **What is resumable.** Durable needs nothing from Cake to continue a run; Cake's side is
`HarnessOptions.env`, which resolves conversation → thread → project → environment on every tool
call. So a conversation whose thread row is gone or archived, or whose project is, is **ended**
with `Conversation.abort()` — queued inputs withdrawn, the partial answer committed — and the
reason is written to `thread_stop_reasons`. Everything else is resumed, including a sub agent's
child conversation, which has no thread row of its own and is governed by the thread whose
delegation row names it. Nor is a container a refusal: `EnvironmentApi.start()` brings a stopped or
removed one back before the first tool call, and a tool that cannot reach one answers with an error
result the model reads. A tool that was mid-flight is not a refusal either: durable hands the model
an `interrupted` result for a call it may not replay and abandons the nested calls of a tool that is
not replay-safe, so the run goes on with the evidence.
- **Order.** Every verdict is reached before anything is written, and the aborts go out together:
`Conversation.abort()` enables scheduling, so aborting one conversation while still deciding about
another would let that one take a step first. `harness.resume()` is last, and it runs even when
nothing was interrupted, because due sleeps need the scheduler too.

The pass is started, not awaited, by `createAgent`: the server has to serve whether or not the log
answers, and a failure is logged rather than fatal. `POST /threads/:threadId/resume` is the same
resumption on demand — durable's `{ type: "continue" }`, which starts a run on the context as it is
so the model answers the user message or tool results that are already there — and is what the
banner's **Resume** and **Retry the turn** buttons call. A busy conversation refuses it with
`409 RUN_IN_PROGRESS` rather than queueing it.

## Why did it stop

Every frame carries `stop`: one reason, derived per frame by `threads/stop-reason.ts`, never stored
twice. Durable's `pi.live.runFailure` already holds the run's own end — `aborted`, `turn_limit`,
`model_error`, `no_model`, `faulted`, `orphaned`, `interrupted`, `restart_limit`,
`nothing_to_answer`, `reset` — so the table holds only what durable cannot know: whether a restart
picked a run up again, and the error that killed the session the pane was following (written from
`Supervisor.discard()`, so the staging failure that used to be a silent log line is now on screen).

The precedence, and why: a session failure outranks everything, because the frames around it are
exactly what stopped arriving; a parked call is what a working run is waiting for (`question` for
`ask_user`, `approval` for a parked call that published an approval card); the run's own failure is
next; then a failing todo
check, which is current state rather than history; then the restart record, which is the fuller
account of an `aborted` or `interrupted` run Cake itself ended; and a conversation with none of
these answered (`completed`). A run in flight carries `null`, so the banner never competes with the
live view. `reset` and `nothing_to_answer` read as `completed`: neither is a stop to look at.

A slot parked **without** a card is work in flight, not a question: durable's `waiting` is a call
parked on a child task, which is what a `delegate` is for the whole run of its sub agent, and a call
can also sleep at its own before-running gates. Reading the card is what keeps the banner and the
card from disagreeing — both read `approvalOf(slot.details)`, so the banner appears only when there
is something to answer.

The row is cleared when a run starts (`submit`, `resume`) and when the person stops one, because it
then describes a run nobody is looking at any more. The pane renders one banner above the composer
with the sentence and, where it applies, an action: **Resume**, **Retry the turn**, or **Open the
failing check**. `completed` renders nothing at all.

Sources (read 2026-11-22):

- `@earendil-works/pi-durable` README — <https://github.com/earendil-works/pi/blob/main/packages/durable/README.md>
- `@earendil-works/pi-env` README — <https://github.com/earendil-works/pi/blob/main/packages/env/README.md>
- `@earendil-works/pi-mcp` README — <https://github.com/earendil-works/pi/blob/main/packages/mcp/README.md>
- `@earendil-works/pi-coding-agent` README — <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md>

All four are MIT. Published `1.11.0` (2026-12-21), the release line Cake pins. Durable's
README carries the banner *"Experimental. The API changes without notice between
releases."* — pin exact versions, expect churn, never edit a `node_modules` copy to
make it work.

## The decision

Durable owns the agent loop **in the backend**. Agent hosts (containers) execute
tools only. We write no MCP client, no compaction, no session storage, no streaming
protocol of our own.

```text
backend (pi-durable)                          agent host / container (pi-env daemon)
  Harness: loop, tasks, storage, model keys     read / write / edit / bash execute here
  tools: built-in + read-only + codemode ─────►   MCP stdio servers run here
  HTTP/WS API for our own frontend
```

Rejected alternative: running pi (RPC mode or SDK) inside the agent app and having
the backend orchestrate. That produces two agent loops, no atomicity between
backend state and agent state, and a control protocol we would have to invent.

The owner approved `@earendil-works/pi-env` (now `1.11.0`) as an exact backend dependency
for this design. It supplies `RemoteExecutionEnv`, `Connection` and the packaged
Linux daemon binaries; Cake does not reimplement durable's filesystem and
shell semantics over individual Docker execs. The daemon is delivered at run time,
so the environment image does not contain a pi-env artifact.

## Tools, grants and the container transport

The registry is built by one function, `agents/tool-registry.ts`, and installs
pi-durable's `coding-tools` extension with the backend's own `bash` in place of
durable's, the backend's `readonly-tools` extension (`grep`, `find`, `ls`,
`git`), the backend's container-bound `render` extension (see below), the
env-free `web` extension (`web_fetch`, and `web_search` while a search backend is
configured), pi-durable's `codemode` extension, the
`snapshots` extension — whose `afterRun` hook stores one commit per turn and
whose tool lists and restores them (`docs/agents.md`) —, the tasks a
background job needs (see [Background jobs](#background-jobs)), and
`capabilities/result-limits.ts`. The last one bounds what a result puts in the
model's **context**, apart from the view: an `afterTool` hook on any result that
is exactly one text block above 8 KB collapses runs of three or more identical
lines to one line with a count and keeps the head and tail 120 lines, saying how
many went. It is in that one function rather than in the selection, because the
selection can only name what the process registry installed: a hook nobody
installs is a hook that never runs, and the test suite builds this registry to
say so. At startup the registry syncs into the tool catalog automatically.
Before conversation creation and every submission, `agents/tool-selection.ts`
removes every extension in `ENV_EXTENSIONS` when the conversation has no
environment. General does have a container for skills, MCP servers and user
terminals; this exclusion keeps its agent's shell and file tools off
deliberately, and it is why General is never snapshotted. Selection then gives an
allow-all agent every remaining tool or a restricted agent exactly its available
grants. The read-only tools resolve
canonical paths inside `/home/dev/workspace`, use argv-based execution, cap
output and time out after 30 seconds. `git` exposes only
`status`, `log`, `diff`, `show`, `blame`, `branch`, and `remote`, and rejects
write/command-execution options; branch and remote arguments are restricted to
read-only operations, and git pathspecs are canonicalized. `web_fetch` and
`codemode` remain available in General when grants select them. New non-default
installs seed an allow-all **Build** agent and a **Plan** agent granted exactly
`read`, `grep`, `find`, `ls`, `git`, and `web_fetch`; Plan is not granted `codemode`.

`render` closes the loop the tools otherwise leave open: the agent writes an SVG, a schematic export, a chart or a PDF
page and can then *look* at it, in the same turn. It converts inside the container — `rsvg-convert` for SVG,
`pdftoppm` for one PDF page, each writing into `/tmp/cake-render/<call id>` so two callers cannot read each other's
picture — and reads the PNG back as bytes, because a picture streamed through the shell's text output would arrive
corrupted. Neither converter is in the base image, so the tool names the package when one is missing instead of failing
obscurely. Images the agent already has (PNG, JPEG, WebP, GIF) are read as they are, up to 4 MB, and the type is sniffed
from the bytes rather than trusted from the file name. It needs the container, so it is in `ENV_EXTENSIONS`: General
never offers it.

Code mode runs model-written JavaScript in pi-codemode's QuickJS worker sandbox.
The script has no direct filesystem, shell, or network capability: its only
capability is calling tools already offered to that conversation as
`tools.<name>(args)`. Those calls run through the same container environment as
the corresponding tool, so code mode can read or execute shell only when the
agent is separately granted tools that allow it. It cannot call tools filtered
out for General, and Cake disables code mode's optional model-call tools.
`@earendil-works/pi-codemode@1.11.0` is a direct, exact backend dependency because
the backend constructs `CodemodeSandbox` directly; pi-durable also depends on it
transitively, but that does not make it an explicit dependency of Cake's code.

For a conversation with a container, `HarnessOptions.env` resolves durable conversation id →
chat thread → project → environment. `EnvironmentApi.start()` starts a stopped
or missing container and records the container id through the same path as the
environments API. One `Connection` and `RemoteExecutionEnv` is cached per
environment id, rooted at `/home/dev/workspace`; a lost connection is dropped and
all connections close with the backend. A conversation with no environment returns
no `ExecutionEnv`, and so has none of the tools that need one.

The product image has no Docker CLI. `Connection` instead spawns the compiled
`environments/daemon-bridge` with Node. The bridge calls Docker through dockerode
and starts this exec as `dev`, with stdin/stdout/stderr attached and `Tty: false`:

```text
/home/dev/.local/share/cake/pi-env-1.11.0 serve --token <32 hex characters>
```

`Connection` generates the random token and appends those three serve arguments
to the bridge argv. The bridge forwards them unchanged. The daemon writes
`PI-ENV <token>\\n` first; `Connection` discards preceding noise, verifies that
sync line and then exchanges length-prefixed protocol 1 frames, beginning with
`hello { protocol: 1 }`. Docker's 8-byte non-TTY multiplex headers are removed by
`docker.modem.demuxStream`, so those frames are the only daemon stdout the client
sees. The token protects the stdio handshake; it is not an authorization secret.
No port or SSH connection is opened for tools.

Before the first connection, the backend inspects the container image's
architecture (`amd64` → `x64`, `arm64` → `arm64`, with the backend architecture as
fallback). It checks the versioned daemon path with `test -x`. If absent, it
streams the binary shipped by the npm package into an exec of `sh -c` which makes
the directory, writes a temporary file, applies mode `0755`, and renames it into
place. The daemon therefore runs on the container's glibc base without changing
the image.

A cached connection is also watched for liveness, not for duration. Nothing in Cake
times a tool: `sleep 600` answers nothing for ten minutes and is a legitimate
command, so a request deadline would kill work rather than rescue it. What cannot
be legitimate is the other end never answering again — a paused container, a
restarted Docker daemon, a daemon whose process died while its pipe stayed open.
`environments/liveness.ts` therefore asks a cheap question (`lstat` of `/`) every
10 s and waits 5 s for the answer; after three unanswered probes the connection is
closed and evicted from the cache, so the request in flight fails with `environment
container stopped responding` and the next tool call reconnects instead of waiting
forever. A connection that answers, however quiet its command is, is left alone.

Around that, the two Docker execs behind the transport are bounded by a backstop
rather than by a command limit: `execInContainer` gives up on an exec whose exit
Docker never reports after ten minutes (the default its callers rely on), and the
bridge stops polling once the backend closed its side of the daemon's stdin and
the exec has not reported an exit within 30 s — a daemon exits when its stdin
ends. Neither touches a command that is still running properly.

`web_fetch` executes in the backend and never touches `api.env`. It permits only
public HTTP(S) destinations, resolves and checks every redirect hop (at most
five), uses GET with a 15-second timeout, and caps streamed output at 200 KB by
default or 1 MiB at most. DNS and literal-address checks reject local,
single-label, loopback, private, link-local, unique-local, CGNAT, unspecified and
multicast destinations, including IPv4-mapped IPv6. HTML is reduced to text;
JSON and other text are returned unchanged. A body that is not text is refused
rather than decoded: a PDF (by content type or by `%PDF-` magic), an image,
audio, video, a font or an archive by its own type, and anything else whose
bytes hold a NUL or a high share of control characters. The refusal names the
workaround, because the container can extract what the backend cannot read —
`curl -o file.pdf` there, then `pdftotext`, which needs `poppler-utils`.

`web_search` also executes in the backend: one `fetch` to Brave's `/res/v1/web/search`
with the stored `brave-search` key, or to `<base URL>/search?format=json` on a
self-hosted SearXNG instance. It asks for at most ten results (five by default),
drops whatever a misbehaving instance returns beyond that, and clips the title,
URL and snippet, so its answer is bounded by construction. A refused key, a rate
limit, an unreachable host and a body of the wrong shape become an error result
naming the backend and the status, never a failed turn.

## Background jobs

`bash` and `web_fetch` take an optional `background` flag, false by default. Without
it a call behaves like any other tool: it waits for the command or the page and
returns the output as its result. With `background: true` the work does not run in
the call: the tool returns at once with a job id, and the outcome arrives later as
a message. That is what a build, a test suite or a dev server wants — the model
names the work and keeps going instead of sitting on it — while a quick `ls` or
`grep` would only pay an extra round trip for the same answer, so `grep`, `find`,
`ls` and `git` always answer inline.

`src/jobs/` is the whole mechanism. A tool builds a `JobSpec` (which tool, its
arguments, and the label the transcript shows) and `startJob()` creates a durable,
conversation-owned, background `cake.background-job` task keyed by the tool call's
id, so a rerun of that call after a crash finds the job it already started instead
of starting a second one. The task runs the work through `runtime.env(context)` —
the same environment the tool would have used — and then places the outcome back in
its conversation with `submitNotice()`: a steer into a run that is still working,
or a turn that starts one when the agent is idle. It carries the entry kind
`cake.job` and never a reminder — that wake-up is not a new message from the person,
and the reminder belongs to a turn the person starts — so the transcript renders it
as **Background job N finished/failed · <label>** with the output under it, and the
model reads the same text as an input.

`read`, `write` and `edit` stay inline: their result is what the next step needs,
and a round trip through a job would only add latency. `ask_user` and `delegate`
wait by nature, and `codemode` is unaffected because a program that calls a tool
through `executeTool()` gets that tool's real result: `calledByTool()` reads the
call's own task input and runs the work inline for a nested call, since a program
can do nothing with a job id — even when it passes `background: true`.

A job is `abandonOnRestart`: re-running a shell command after a crash could
repeat its side effects, which is the guarantee durable's own `bash` gives. It is
also `background`, so `Conversation.abort()` — the stop button — does not end it;
a job keeps running and posts its result when it finishes.

### What a `bash` call runs in

In a container the command runs in a pty of the conversation's own pi-env daemon
(`openTerminal`, not a second `exec`), so its output can be watched while it happens. The pty
is fixed at 120×32, `TERM=xterm-256color`, stdout and stderr merged as a tty does, and one
`\x04` is written after start so stdin is at EOF exactly as a pipe left it — the tool
description says so, because a command that waits for input would otherwise wait for its
timeout. The exit code is still the command's own, so a tool result and a job outcome decide
success the same way they did over a pipe.

What the model reads is not the byte stream: `src/shells/stream-text.ts` reduces it first —
escape sequences stripped, a carriage return rewinding the line so a progress bar collapses to
the frame that survived, the alternate screen dropped whole — and then the old bounds apply
unchanged (`tailOf`, then `result-limits`). A bar that cost forty thousand frames now costs one
line, so the context cannot grow; it usually shrinks. A run that writes more than the model
keeps leaves a spill file the result names, written by the run itself because a pty has no
`spill` option.

Every run is published in a process-local registry keyed by conversation, which is what the
agent shell tab in `docs/terminals.md` watches: `call-<callId>` for a foreground call,
`job-<taskId>` for a background one. Nothing about it is durable — the transcript already
carries the bounded output.

## What durable is (and is not)

- `Harness.open(storage, { models, registry, env, settings }, context)` owns
  conversations, submissions, tasks, checkpoints, compaction, tool calls,
  per-conversation agent config, usage accounting.
- It **runs the agent loop itself** — its own `pi.generation` / `pi.tool` tasks,
  models through `pi-ai`,   built-in `read` / `write` / `edit` / `bash` plus optional
  codemode and MCP. It is a **sibling** of `pi-coding-agent`, not a client of it.
- **No TUI and no second process required.** `pi-coding-agent` is not part of this
  architecture at all.
- **Not a service.** No HTTP surface, no auth, no multi-tenancy. `root.watch()`,
  `harness.watchTaskGraph()`, `watch()`, `observeConversation()` are in-process
  Chord observers. Shipping streamed ops to a browser means building the REST/WS
  layer in `apps/backend`; `ConversationTranscript` exists to make that sane.
- Durability: tasks are checkpointed, `harness.resume()` continues after a restart,
  `settings.restartLimit` (default 5) caps crash loops, `defineSignal()` + sleeps
  cover webhooks and human input, `api.memo` / `requestId` give idempotency.
- **Single writer per storage, no cross-process locking.** SQLite (WAL) or JSONL,
  one file per session. Two backend processes must never point at the same storage.
  `chord-postgres` serialises writers with a transaction-scoped advisory lock on the
  schema instead of fencing one process out, so two stores over one schema cannot
  interleave a check-then-write — but the in-memory id allocator is still each
  store's own, so the rule is one store per schema (`docs/postgres-adapter.md`).

## What we still write

- HTTP/WS API, auth, and the custom frontend.
- Domain logic around agents (the "extra functions" the backend needs).
- Config and secrets: model provider keys live in the backend, validated at
  startup. Currently `apps/backend/src/config.ts` has no secret handling.
- Container image and bootstrap.
- MCP and skill runtime wiring; tool policy itself is implemented.

## MCP

Do not write an MCP implementation. Two usable paths, in order of preference:

1. **In-container stdio, via `PipeTransport` + `openProcess`.** `pi-mcp`'s
   `PipeTransport` takes an `open(handlers)` callback and `pi-env`'s `openProcess()`
   returns a compatible `McpPipe` — no adapter. The server process is spawned by the
   daemon *inside the container*, so it sees the container's filesystem. The backend
   only speaks framing over the pipe. Wrap tools with `createMcpToolName()` and
   `toLlmContent()` (see the pi-mcp README for the `AgentTool` wrapper).
2. **In-container HTTP, via `StreamableHttpTransport({ url, headers })`.** Works, but
   you then own a port, auth and TLS for no capability the pipe does not give you.

A backend-spawned MCP server edits the **backend's** filesystem. That is only correct
for tools that act on backend-owned resources (its own DB, its own files). Tools do
not reach into the container by magic — only through an `ExecutionEnv` or
`openProcess`.

## Constraints and risks

- **Dependency weight.** `pi-durable` + `pi-ai` + `chord`, plus `pi-env` and `pi-mcp`
  as needed. AGENTS.md rule 4 makes that an explicit decision, not a default.
- **Experimental API.** Pre-1.0 churn. `AGENTS.md` already says not to assume any API
  here is stable.
- **Horizontal scaling.** One backend process per session store. Sharding must be
  decided before it is load-bearing (e.g. sessions pinned to a process).
- **Shutdown.** A harness keeps the process alive for timers; `close()` waits on task
  code. `SIGINT` / `SIGTERM` must close the harness, and startup must `resume()`.
- **Secrets.** Model keys in the backend. `.env*` stays out of Git (AGENTS.md #1).
  Already surfaced: HTTP response detail is env-gated, not secret-safe by accident.
- **Node.** Durable is ESM-only TypeScript; `pi-coding-agent` requires Node ≥ 22.19.
  We pin Node 26.15.1, fine.

## Open questions

1. **Storage choice** per environment: `openNodeSqliteStorage` (dev + single node), JSONL,
   or a Postgres adapter — see [`docs/postgres-adapter.md`](./postgres-adapter.md).
   Answered the narrow way: the backend always uses the Postgres adapter and has no
   in-process fallback; which file backend a single-node deployment might prefer is
   still open.
2. **Session → process mapping**, i.e. the sharding rule, once more than one backend
   instance exists.

Container transport and registry wiring are answered above. An end-to-end run
against a real container still needs to verify the packaged daemon's compatibility
with the environment image; unit tests do not replace that deployment check.

## Remaining runtime validation

Validate in `apps/agent` (or a scratch environment) — **not** `apps/backend`:

- two conversations with per-conversation `cwd` + `env`, one of them with `env` set to
  a `RemoteExecutionEnv` over a container daemon;
- one abort;
- a run killed mid-task, then `resume()`;
- `harness.watchTaskGraph()` and `root.watch()` piped to a WebSocket;
- one in-container stdio MCP server wrapped as `AgentTool` via `PipeTransport`.

Success = those six behave, and answers to open questions 1 and 2 are written back
into this file.
