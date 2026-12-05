# Approvals on top of tool grants

What happens to a single tool call after a grant let the tool exist at all: run it, stop and ask
a person, or refuse it.

Status: **implemented.** The policy, the durable pause, the chat card, the audit trail, the settings editor and the
per-conversation permission mode are on `main`.

Scope: **backend, frontend and docs.**

## Why grants are not enough

A grant answers "may this agent use `bash`?" — once, when the conversation's tools are resolved. It
cannot answer "may this agent run *this* command?", and it leaves no record of who allowed a
particular call. A person who wants their agent to have a shell, but not to push to a remote at
3am, has only two settings today: on and off.

An approval is a decision about one call. It is layered *on top* of the grant: a tool the agent
was never given is still absent from its schema, and nothing here offers it back.

## The three decisions

Every tool, and every call, takes one of:

- **allow** — run it. This is what a granted tool does today, and what an empty policy keeps.
- **ask** — hold the call until a person answers, then run it or refuse it.
- **deny** — refuse it before it runs. The model reads the reason and works around it.

Cake starts with a policy that allows everything a grant allowed and asks about a small list of
shapes that destroy work or leave the machine:

| Rule | Matches | Decision |
| --- | --- | --- |
| `recursive-delete` | `rm -rf`, `rm -r`, and their spellings | ask |
| `git-push` | `git push …` | ask |
| `download-to-shell` | `curl … \| sh`, `wget … \| sudo bash` | ask |
| `sudo` | `sudo …` | ask |
| `discard-changes` | `git reset --hard` | ask |

Plus one path rule: a `write` or `edit` whose path leaves the directory the tools work in (an
absolute path outside `/home/dev/workspace`, or one that climbs out with `..`) asks. Everything
else — `ls`, `pnpm test`, `git commit`, an edit inside the tree — runs untouched.

## Where a policy lives

A policy is a **layer**: a per-tool map, an ordered list of command rules, and a decision for
writes outside the tree. Anything a layer leaves out is decided by the layer under it.

```
built-in defaults  →  the agent's layer  →  the project's layer
```

The settings live on the agent profile (**Agents → a profile → Approvals**) and, for the wider
scope, on the project (**Projects → a project → Approvals**). The project is the last word, so it
can quiet or tighten every agent running in it; an agent's per-tool decision wins over the command list,
which is how a person says "this agent may push, stop asking".

Command rules are regular expressions tried in order against a `bash` command, case-insensitively.
A rule a layer adds is tried before the built-ins; a rule with the same id replaces the built-in
one. An unreadable pattern is refused when it is saved, and an unreadable stored policy falls back
to the defaults rather than silently weakening itself.

Sub agents take the project layer and the defaults: their profiles have no policy field in the
settings UI, so the layer they run under is the one around them — and the mode of the conversation
that delegated them. A sub agent's call that stops at a gate is answered from the thread that
delegated it: its card is drawn in that thread's delegation panel **and** above the main chat's
composer, labelled with the sub agent's name, and the decision is recorded in the child conversation
it decided.

## What "ask" does

`ask` pauses the call where pi-durable can hold it: the tool's own `execute` returns a park
(`pi-durable` spec, suspendable §4) in front of the work, with the call's id as the signal key and
the card as the checkpoint. That is the same mechanism `ask_user` uses, and it has the same
properties:

- the pause is a durable task state, so a backend restart while the call waits loses nothing;
- the decision arrives as a durable signal, delivered to the parked call by
  `POST /threads/:threadId/approvals/:callId`, so an answer given to a restarted process still
  reaches the call it was meant for;
- the card is published as the slot's `details`, so the chat draws it from the live frame and a
  reload redraws it from the durable document.

The chat shows the card in place of the tool row: the tool, its arguments, why it stopped, and
three answers.

- **Approve once** — this call runs.
- **Approve for this conversation** — this tool runs for the rest of the conversation. The approval
  is a conversation document (`cake.approved-tools`), so later calls skip the card.
- **Deny**, with a reason — the call ends as an error result whose text the model reads, so it can
  choose another approach instead of retrying blindly.

A deny by *policy* needs no person: the call ends at once with the rule's own wording. So does an
`ask` on a call another tool made — a code mode script calling `bash`, say — because such a call
has no card and no route that could answer it; it is refused with a reason that says so rather
than run unreviewed.

## The permission mode

Above the policy sits one setting a person flips per conversation, next to the agent and model switches:
**Ask** (the default) or **YOLO**. It is stored on the conversation (`chat_threads.permission_mode`) and changed through
`PATCH /threads/:threadId/permission-mode`.

- **Ask** is everything described on this page: the layers decide, and a call that needs an answer waits for one.
- **YOLO** runs every call that would need an approval without asking.

YOLO is a shortcut for the *prompt*, never for the grant. The tool still has to be in the conversation's selection — an
agent is not given a tool it was never granted, a project exclusion still hides a shared one, and `deny` is a decision
rather than a prompt, so it still refuses. What YOLO skips is `ask`: the gate lets the call through and appends the audit
entry itself, with the decision `yolo`.

- `ApprovalRepository.decisionsFor(conversationId)` reads the policy and the mode in one query, per call.
- Switching to YOLO also answers the calls the conversation (and its sub agents) were **already** waiting on, each
  recorded as auto-approved. Leaving one parked would be the one prompt the mode promised to skip.
- A sub agent has no row of its own: it inherits the mode of the thread that delegated it, which is the same branch of
  the query that finds its policy layers.
- A trigger-started conversation starts on Ask like any other; only a person switching it changes that.
- Every change leaves a display-only `cake.permission-mode` entry in the transcript, rendered as a divider, so the
  transcript always says from where calls ran unasked.

## The audit trail

Every decision is appended to the conversation as a `cake.tool-approval` entry: the call id, the
tool, the decision and the reason. A decision a person made is `once`, `conversation` or `deny`; a call the
conversation's YOLO mode let through is `yolo`, so a conversation always shows which calls ran
unasked. It is display-only — the model never reads it as something typed to it — and the transcript
renders it as a divider, so a conversation shows what was approved and what was refused, in the
order it happened.

The entry is committed *before* the decision is delivered, in two commits rather than one. A crash
between them leaves a call still waiting for an answer the person can simply give again; it can
never lose the record.

## Where it is wired

- `apps/backend/src/approvals/policy.ts` — the decisions, the built-in rules, the layering and
  `evaluateApproval()`, all pure.
- `apps/backend/src/approvals/approval-gate.ts` — the signal, the conversation document, the audit
  entry, and `gateTool()`, which is what a tool's `execute` becomes.
- `apps/backend/src/approvals/approval-repository.ts` — the layers and the mode behind one conversation, read per
  call so an edit decides the next call rather than the next conversation.
- `apps/backend/src/approvals/permission-mode.ts`, `permission-mode-switch.ts` and `pending-approvals.ts` — the two
  modes and the transcript line, the switch (row, divider, then the calls already waiting) and the scan for those.
- `apps/backend/src/agents/tool-registry.ts` — every installed tool is re-installed once with the
  gate in front of its `execute`, so a tool added tomorrow is gated without being remembered. A
  tool that joins a turn's selection *after* the registry — the `skill` tool, an MCP server's
  tools, both added per turn by `apps/backend/src/agents/capability-extensions.ts` — is not covered
  yet: it runs on its grant alone.
- `apps/backend/src/live-activity.ts` — the slot's card in the live frame.
- `apps/frontend/src/components/chat/approval-card.tsx` — the card and its three answers.
- `apps/frontend/src/components/profiles/approval-policy-section.tsx` — the editor both settings
  screens use.

A tool cannot be gated by an extension `wrap`: pi-durable's wrappers may not park, and a park is
exactly what "ask" is. The gate is therefore the tool's own `execute`, composed in the registry,
which keeps the tool's name, schema, structured output and replay policy intact.

Related: [`docs/agents.md`](./agents.md) (agents, grants and tools),
[`docs/durable.md`](./durable.md) (the durable conversation the pause lives in).
