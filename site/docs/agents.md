---
title: Agents
description: Configure Cake agent profiles and build a read-only Plan agent with its own prompt append and tool grants.
sidebar:
  order: 8
  label: Agents
---

An agent is a reusable profile. It lives in one project, or — when it belongs to no project — it is **global**: seeded once for the install and visible in every project. **Build**, **Plan** and **Explore** are the global ones. Profiles let the same Pi harness act as a builder, reviewer, researcher, or planner. Every agent receives Cake's application-wide base system prompt first; edit it in **Settings → Agents & prompts**.

## Profile settings

| Setting | What it controls |
| --- | --- |
| Name and description | How the profile appears when starting a conversation |
| Model | The model the profile uses; it must be in the install's model list |
| Thinking level | `off`, `low`, `medium`, `high`, `xhigh`, or `max` |
| System prompt append | Extra context or personality added after Cake's base system prompt |
| Instructions | Standing instructions for its work |
| Tool grants | Every available tool, or exactly the capabilities this profile may use |
| Callable by (sub agents) | The agents that may name it in a `delegate` call; *every agent in every project* lifts that to everyone in reach |

Which account pays for a call is not a profile setting. Accounts are install-wide and each model's route decides the payer, so an unknown model is the one thing a profile can get wrong here. If no account can pay for any model, add one in **Settings → Providers**; GitHub, MCP and web search keys belong under **Settings → Keys** instead.

The base prompt is followed by the agent's system prompt append and instructions. New agents start with an empty append. Changing a profile does not rewrite earlier transcript messages; for a one-chat change, use the conversation's model and thinking-level controls instead.

The global profiles ship with their role paragraph already in **Instructions**: **Build** carries the Builder charter (read before you write, change only what was asked, prove it with the check the project declares, treat the branch as shared, report what you could not verify), **Plan** the planning charter, and **Explore** the read-only one. Every one of them is editable under **Settings → Agents & prompts**, and an edit reaches the next turn of every chat that agent runs, because the instructions are read live rather than from the conversation's prompt snapshot.

A global profile's grants are resolved per project at run time: `grant ∩ what the project links ∩ what the registry offers`. That is what lets **Build** work everywhere while a skill or MCP server one project never linked is simply dropped for that run. The project's tabs show such a profile read-only and name what is unavailable there.

## Example: a Plan agent

This profile inspects code and public documentation, then returns a plan. Its grants are strictly read-only; it cannot edit files, run shell commands, or use code mode.

### 1. Create the profile and select its tools

**Plan** exists once for the install and every project sees it, with exactly `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add`, and `project_link`. To make your own, open **Agents**, select **New agent**, and name it **Plan**. Turn off **All tools available here**, then grant only those eleven tools. Do not grant `write`, `edit`, `bash`, `codemode`, or the other `project_*` writes: a plan writes the list it plans, it does not close work it never did.

The registry's tool catalog is synchronized at startup, so there is no manual sync step. Other agents in the same project can independently keep editing and shell tools.

### 2. Choose its run settings

Use a description such as “Inspect and plan without changing files.” Choose the model and thinking level you want planning conversations to use. A higher thinking level can be useful, but it is not required.

### 3. Add the system prompt append

The shared Cake base prompt already describes the harness and its boundaries. Put this Plan agent's role in **System prompt append**:

```text
You are Plan, a read-only software planning agent.

Inspect the relevant code and configuration before proposing changes. Use read,
grep, find, and ls to examine the project; use git only for status, history,
diffs, file history, branches, and remotes; use web_fetch for specific public
documentation URLs. Never modify files, run shell commands, or claim to have
done so.

Ask a question when a requirement changes the implementation materially.
Otherwise, return:
1. A short statement of the problem and the constraints you found.
2. The relevant existing files and behaviour.
3. An ordered implementation plan, small enough to verify step by step.
4. The tests and operational checks that would prove the change.
5. Risks, migrations, and explicitly out-of-scope work.

Do not invent APIs or files. Say what you could not inspect.
```

Put repository-specific standing instructions in **Instructions**. For example, point to the project's contributor guide or name the test command a future implementation agent should run; the Plan agent itself cannot execute that command because it has no `bash` or code-mode grant.

### 4. Use it

Start a conversation with **Plan** and ask for an implementation plan. The transcript shows its thinking, every tool call, and expandable context rows containing the prompt sections and offered tools sent to the model. When the plan is ready, start or switch to a conversation with a profile that has the editing and testing grants you want.

## Sub agents

A sub agent is a profile an agent hands work to. You do not start it in a conversation: the
project's **Sub agents** tab defines it, an agent calls it with the `delegate` tool, and the
answer comes back as that tool's result.

| Field | What it controls |
| --- | --- |
| Name and description | How the profile appears in the project and in the sub agent's own reminder |
| Model and thinking level | What the child runs on, unless the call overrides both |
| Allowed models | The models a `delegate` call may override to |
| System prompt append, instructions | The child's own text, separate from the app prompt and from the calling agent's |
| Tool grants | Every tool, or exactly the ones this child may use |
| Callable by | Which agents may name it in a `delegate` call: global ones and the ones of the project the run happens in |

What a `delegate` call does:

- It waits for the child's final message and returns it as the tool result. Calls in the same
  round run in parallel, so three children can work at once.
- `mode: "verify"` swaps the child's grants for a fixed read-only set — `read`, `grep`, `find`,
  `ls`, `git`, `web_fetch`, and `snapshots` (listing only; a restore is refused). A tool added
  later or granted to the profile is not read-only until someone judges it, so the mode
  narrows rather than trusts.
- `worktree: true` starts the child in a new git worktree on its own branch. The result names
  the path and the branch; merging is yours to do.
- `todoId` puts the child's progress under one item of the conversation's todo list, in the
  **Todos** panel.
- A child never receives `ask_user` or `delegate`: it cannot ask you a question and cannot start
  further children. Its prompt tells it the same.

The **Sub agents** panel of a conversation lists its children next to the parent's transcript: one
row per child with its name, model, status and how long it has been working. A running child ticks
its duration in place, and a child parked on your approval or your answer says `waiting`. A row opens
to the child's own chat; children that have finished fold into a **Finished** section at the bottom,
so what is still working stays on top.

Each child is its own model call, paid for by whatever account its model routes to. A verify child on a
cheaper model is the cheap way to get a second pair of eyes; it costs what that model costs.

## Profiles versus conversation overrides

Use a **profile** for a durable role you will reuse. Use the **per-conversation controls** for a temporary change in model or thinking level. Which account pays is neither: the model's route decides.
