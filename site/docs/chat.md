---
title: Chat
description: Read Cake's streamed transcript and switch model or thinking level per conversation.
sidebar:
  order: 9
  label: Chat
---

Cake's chat is a live view of a durable Pi conversation. It is designed to show the work inside a turn, not just the final answer.

## Starting and returning to a conversation

Select **+** beside a project and choose an agent when asked. The conversation belongs to that project and starts with the selected agent profile. A conversation started outside a project is also asked **Run in** — pick an environment, or **Nowhere** for a chat that needs only the tools that run without a container.

Enter sends the composer; Shift+Enter adds a line break. Rename a conversation from its top bar. Returning to the thread or reloading the browser rejoins the stored transcript.

Conversations are persisted with pi-durable in Postgres. A service restart can interrupt active work, but it does not erase the conversation history. Browser terminal sessions have a different lifecycle and do end when the backend restarts.

## What the transcript shows

During streaming, the transcript includes:

- the assistant's response as it arrives;
- **thinking**, when the selected model and thinking level produce it;
- **tool calls inside the turn**, including the operation and its result or running state;
- **context rows**, showing the system prompt sections and tools offered to the model; expand a row to inspect the exact recorded text;
- **compaction lines**, marking where earlier context was compacted so the conversation could continue.

These are parts of the same turn rather than separate hidden logs. You can inspect which file an agent read, which edit it made, or which command it ran before accepting its summary.
Tool-call arguments and results are clipped to 4,000 characters in the stream. Expand a clipped call to load its complete recorded output.

When a decision blocks progress, the agent can call `ask_user`. The run pauses with a question card in the transcript until you choose an option or enter a free-text answer; the answer becomes the tool result and the run continues. This pause is durable and remains available after a backend restart.

Tool location depends on where the conversation runs. In an environment's container, file and shell calls run there through pi-env. Without one, only the environment-free tools are available and private addresses are refused. A conversation started with **Run in → Nowhere** has no shell or files at all. See [Tools](../tools/).

## Per-conversation controls

The conversation controls provide a quick switch for:

| Control | Effect |
| --- | --- |
| Agent | Answer with another profile the project sees, global or its own |
| Model | Use another model from the install's list |
| Thinking level | Change the reasoning level for this chat |
| Approvals | **Ask** prompts when a tool call needs approval; **YOLO** runs those calls without asking |

These controls change the conversation without redefining the reusable agent profile. They do not add tool grants and they do not change which account pays: an account belongs to the install and the model's route decides, so configure profiles in **Settings → Agents & prompts** and accounts in **Settings → Providers**.

## Stop, steer, and pin

Sending while a run is working does not queue behind the answer it has not given yet. Durable
places the message at the run's next boundary — after the tool round it is waiting on, before the
request that follows — so the correction reaches this turn.

The button beside send stops the run. Everything that happened before the stop stays in the
transcript and the run is marked **Stopped**, not failed.

**YOLO** is an approval shortcut, not a grant: a tool the agent never had is still missing from its schema,
project exclusions still apply, and a policy `deny` still refuses. Only the prompts are skipped. The switch is
warning-coloured while it is on, every change leaves a context line in the transcript, and each call it let
through is recorded as auto-approved in the approvals audit. Switching to YOLO answers the approvals the
conversation was already waiting on, and sub agents started from a YOLO conversation inherit it.

An approval a **sub agent** stops on is answerable from the main chat too: its card appears above the
composer, labelled with the sub agent's name, next to the copy inside the child's own transcript.

`state` pins a short block of decisions, open questions and dead ends. Cake restates it in every
turn, so it survives a compaction that summarizes the middle of a long conversation. Writing an
empty string clears it; the block belongs to one conversation.

## Todo list and snapshots

The conversation has a task list, and the agent writes it with `todo_update`. An item becomes
`done` only through `todo_complete`, which runs the item's checks in the environment's container
and is refused where there is no container. A check is a shell command plus one expectation:
exit code, output contains a text, or output matches a regex.

- At most 40 items, 8 checks per item, one completion run within ten minutes in total, and the
  stored output of a check is clipped to 4,096 characters.
- Only one item is `in_progress` at a time for the work the agent does itself. Parallel work
  belongs to sub agents: `delegate` takes the id of the item it works on and links it, and
  `todo_update` accepts the delegation id directly. Items owned by sub agents may all be
  `in_progress` at once.
- An assigned item follows its sub agent: a running child makes the item `in_progress`, and a
  failed one blocks it with the child's reason. Finishing does not make an item `done` — that
  is still only `todo_complete` and its checks.
- A failing check leaves the item `in_progress` with the exit code and the tail of the output.
  A check line appears in the transcript only when the checks ran and the outcome differs from
  the last recorded run.
- An item without checks is taken at the agent's word; Cake says so instead of writing evidence
  it does not have.
- Each item carries its own record: the assignee (the agent itself or a sub agent), when it
  started and finished, the result of every check with an excerpt of its output, and a short
  outcome note `todo_complete` sets. The **Todos** panel shows all of it; the chat itself no
  longer summarises the list.

A repository can declare its checks once, in `.cake/checks.json` at the root of the work tree,
and an item can name one instead of spelling the command out:

```json
{
  "checks": {
    "typecheck": { "command": "pnpm typecheck", "expect": { "kind": "exit", "code": 0 }, "timeoutSeconds": 300 },
    "lint": { "command": "pnpm lint", "expect": { "kind": "exit", "code": 0 } }
  }
}
```

An item then carries `"checks": [{"use": "typecheck"}]`. The file is read when the item is
completed, not when it was written, so an item is held to the file as it is then.

- Names are identifiers: letters, digits, `.`, `:`, `_` or `-`, at most 60 characters.
- A file that is not there, cannot be read, is not valid JSON or does not match the format is a
  failed check with the reason — never a silently passing item.
- So is a name the file does not declare; the failure lists the ones it does.
- The agent's reminder names the declared checks, so it can pick one without guessing. It also
  says when the file cannot be used, because otherwise it would reference names that fail.

Snapshots are the other half. After every turn that changed something under
`/home/dev/workspace`, Cake commits the tree to a shadow git store at `/home/dev/.cake/snapshots`
inside the container. The `snapshots` tool lists those turns and restores one; the **Snapshots**
section of **Conversation info** does the same by hand.

- A restore stores the current tree as its own turn first, so it can be undone by restoring that
  turn.
- `paths` restores a subtree instead of the whole tree. A path that leaves the project or is a
  symlink out of it is refused.
- Nothing outside `/home/dev/workspace` is snapshotted, and a conversation with no environment has no tree to
  snapshot.

## The panels

Right panel **+** opens a view. Several can sit in tabs or a split.

| Panel | What it shows |
| --- | --- |
| Conversation info | The conversation, its **Snapshots**, the environment and its SSH details |
| Insights | Context composition, tokens and cost over the turns, spend per model and per agent, tool time |
| Sub agents | The children of this conversation: one row each with model, status and elapsed time, finished ones folded at the bottom |
| Todos | The task list: each item's assignee with the sub agent's live status and elapsed time, its start and finish, its checks with pass/fail and output, and its outcome |
| Terminal | A PTY inside the environment container |
| Files | The environment's tree, and one file: highlighted source or a rendered Markdown file |
| Provider usage | The providers this project reaches. The counters still read zero: nothing records usage yet |

## Live updates and durability

The browser receives the run as it happens. Thinking, tool activity, and compaction remain visible in the transcript rather than disappearing when the final response arrives.

Postgres is the durable store. This is different from a terminal's in-memory scrollback and different from a environment container's filesystem: chat history can survive a restart even when a live terminal attachment cannot. So do the todo list, the pinned state block, and an `ask_user` question that is still waiting. A run that a restart interrupted is not resumed.

A granted skill's instructions and a granted MCP server's tools reach the run: skills are read with the `skill` tool, and a server's tools appear under `mcp__<server>__<tool>`.
