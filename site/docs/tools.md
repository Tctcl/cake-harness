---
title: Tools
description: Learn where Cake tools execute and how agent grants work.
sidebar:
  order: 11
  label: Tools
---

Each agent either receives every tool available in its project or exactly its selected grants. Container-backed tools require an environment container; environment-free tools run in either case.

## What runs where

| Tool | A conversation with an environment | One without |
| --- | --- | --- |
| `read` | Reads through pi-env in the environment container | Unavailable |
| `write` | Writes through pi-env in the environment container | Unavailable |
| `edit` | Edits through pi-env in the environment container | Unavailable |
| `bash` | Runs through pi-env in the environment container | Unavailable |
| `grep` | Searches matching lines with `rg`, or `grep` when `rg` is unavailable | Unavailable |
| `find` | Finds files and directories by name, type, and depth | Unavailable |
| `ls` | Lists entries with their type and size | Unavailable |
| `git` | Reads status, history, diffs, file history, branches, and remotes | Unavailable |
| `web_fetch` | Retrieves a public URL when granted | Available as the environment-free tool |
| `web_search` | Searches the web through the configured backend and returns a title, URL and snippet per result | Available as the environment-free tool |
| `codemode` | Runs JavaScript in a QuickJS sandbox; scripts can call only the tools offered to that conversation | Available, but scripts can call only the tools offered to that conversation |
| `ask_user` | Asks a blocking question in the chat and waits for an answer | Available as the environment-free tool |
| `todo_update` | Writes the conversation's task list, in order, with the checks each item carries and, optionally, the delegation of the sub agent that owns it | Available; the list is not tied to a container |
| `todo_complete` | Runs an item's checks in the environment container, records the outcome note, and is the only way to `done` | Only for an item without checks; with checks it is refused |
| `snapshots` | Lists the per-turn snapshots and restores one turn, whole or by path | Unavailable |
| `render` | Turns an image, an SVG or a PDF page from the project into something the model can look at | Unavailable |
| `state` | Pins a short block of decisions, open questions and dead ends that is restated every turn | Available as the environment-free tool |
| `project_read` | Reads the project this conversation is filed under: its areas and its tracked items | Available; a conversation in no project is told so |
| `project_item_add` | Adds a goal, backlog item, idea, note, release or test row to that project | Available as the environment-free tool |
| `project_item_update` | Changes one tracked item's status, title, body or link | Available as the environment-free tool |
| `project_link` | Points an item at the conversation that did the work | Available as the environment-free tool |
| `project_record` | Records a shipped release, or the latest result of a test suite | Available as the environment-free tool |
| `artifact_send` | Copies a project file, or a piece of text, into the conversation as an artifact with a preview and a download | Unavailable |
| `delegate` | Hands one self-contained task to a sub agent of the project and waits for its answer | Available; the child has only what its own project offers |
| `skill` | Reads the full instructions of a skill this agent was granted, by name | Available; a skill is text, not a container operation |

The tools of a granted MCP server appear under `mcp__<server>__<tool>` and are described in the next section.

A pi-env daemon inside the environment container performs file and shell operations. The read-only `grep`, `find`, `ls`, and `git` tools resolve paths inside `/home/dev/workspace`, use argv rather than interpolated shell commands, and cap their output. `git` accepts only `status`, `log`, `diff`, `show`, `blame`, `branch`, and `remote`; it rejects options that can write, access outside paths, or execute commands. Branch and remote operations are restricted to read-only listing and lookup. Cake does not publish a container port for each tool call. The environment container does not join the database, Docker socket proxy, or secrets networks.

`bash` has two modes. By default it waits for the command and returns its output. With `background: true` the command becomes a job: the call answers with a job id at once, the command keeps running, and its output arrives in the chat as a message when it finishes. A job is not resumed after a backend restart, because re-running a command whose side effects already happened is worse than losing its output.

A conversation with no environment receives only the environment-free tools, currently `web_fetch`, `web_search`, `codemode` and `ask_user`; it is not a host or container shell and cannot use coding tools against either filesystem. Code mode itself has no filesystem, shell, or network access: JavaScript can only call the conversation's offered tools as `tools.<name>(args)`. It cannot call a tool the agent was not granted or that the conversation cannot offer. Code mode cannot make model calls. `web_fetch` refuses private addresses to keep it from becoming a proxy into the install's private network. It reads a URL you already know.

`web_search` asks a search backend and answers a title, a URL and a snippet per result. It takes a `query`, an optional `count` from one to ten (five by default) and an optional `freshness` of `day`, `week`, `month` or `year`. The install chooses the backend in **Settings → Application**:

- **Brave Search API** spends a key added on the **Keys** page as a **Brave Search key**. The key is checked by running one search when it is saved, so a mistyped key is refused there rather than on the first search.
- **SearXNG** spends the base URL of your own instance. Enable the `json` output format in its `settings.yml`; the tool asks `/search?format=json` and cannot read an HTML page.

Until one is configured the tool is not offered to any agent, whatever its grants say, because a search that cannot run is worse than an absent tool. Grants work as they do for every other tool: an allow-all agent gets `web_search` once a backend exists, and a restricted agent needs the grant. With the backend off, the tool disappears from the next turn and comes back when it is switched on. There is no key or address for the tool to leak: a search is made by the backend, so the environment container never reaches the search provider.

`web_search` changes nothing, so a `verify` delegation may use it: a sub agent that is checking work can read the web but still cannot write, edit or run a shell.

## Skills

A skill is a name, one line about it, and the text itself. Granting one to an agent is what makes it usable: the name and the line ride in the turn's reminder, and the agent reads the instructions with the `skill` tool when it needs them, so a long skill costs nothing until it is used. The tool is built from the granted rows, so an ungraded skill is refused rather than looked up, and an empty skill answers with its description.

## MCP servers

MCP servers are described once for the whole install in **Settings → MCP**, with their sign-in methods; a project enables the ones it uses, and each agent selects which of those it may use, the same way it selects tools. A granted server's tools are offered to the run as `mcp__<server>__<tool>`, with the server's own input schema and description, and a call is a JSON-RPC request to that server.

- An **http** server is reached from the backend: one POST per message, answered either as JSON or as an event stream, with the session id the server hands out at the handshake. It works in every conversation, with or without an environment.
- A **stdio** server is a command started inside the project's container through the pi-env daemon, with the row's working directory and variables. It needs a container, so a conversation without one cannot run it.

A server that cannot be reached is not hidden: a tool it last advertised stays offered, and every call answers `the MCP server "<name>" is not reachable` with the reason. A server that has never been reached contributes nothing that turn, and the log records why. Tool results are capped before they reach the model, and anything long is elided by the same bound every other tool result goes through.

Credentials: a server's **Variables** are literal and stored with the server. To keep a secret out of the database, choose a key filed on the **Keys** page under the same **MCP id**; its value reaches a stdio server as the variable `MCP_CREDENTIAL` and an http server as `Authorization: Bearer <value>`. Anything more specific — a variable name your server actually reads — belongs in the literal variables.

## Configure agents

The registry's tools are synchronized into the catalog automatically at startup. **Build**, **Plan** and **Explore** are seeded once for the install and every project sees them: **Build** is the allow-all default, **Plan** is granted `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` and `todo_update` plus the read-and-add half of the project tools, and **Explore** is a read-only sub agent. A new project is not seeded with a pair of its own.

On the project's **Agents** tab:

1. Select a profile, or create one with **New agent**.
2. Leave **All tools available here** on to offer every tool that can run in this project.
3. Or turn it off and select individual grants. The global **Plan** agent receives exactly `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add` and `project_link`, and a copy of it in a project should get no more. It does not receive `write`, `edit`, `bash`, `codemode`, or `todo_complete`: the completion is the gate that runs checks in the container. An implementation agent may also need `write`, `edit`, `bash`, and `todo_complete`.
4. Save the profile to write its grants. Use `ask_user` when a blocking decision needs the person's input; choose 2–6 short options when useful, and allow free text by default.

In a conversation started with **Run in → Nowhere**, `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, and `git` remain visible but unavailable to the agent: there is no container to run them in. Disabled environment tools are never offered to a run, even if an old grant names them. Code mode remains available there, but its scripts can call only tools that the run offers and the agent has been granted.

```text
harness registry
        ↓ automatic startup sync
agent profile: all available tools, or selected grants
        ↓ remove environment-backed tools when no container is available
tools offered to the conversation
        ↓
tool call shown in the live transcript
```

Provider permissions are separate: **Settings → Providers** owns the accounts and the one model list, not tools. Conversation model switches do not change tool grants.

## What is not connected yet

A delegated sub agent runs with its own tools but not with its own skill or MCP server grants, and a credential is passed to a server under one fixed name rather than mapped per variable.
