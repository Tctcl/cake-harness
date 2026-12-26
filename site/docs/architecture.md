---
title: Architecture
description: The parts of Cake and how they talk to each other.
sidebar:
  order: 1
---

Cake has one server, called the Hub, and any number of machines that run a worker. The Hub keeps the state and talks to the models. Work on files happens on the workers.

```text
Desktop app, phone, terminal
            |  HTTPS + server-sent events
            v
  Hub (Fastify) ---- Postgres
     ^           \
     |  WSS       \ HTTP
  Workers          MCP servers
```

## The packages

| Path | What it is |
| --- | --- |
| [`apps/hub`](https://github.com/Tctcl/cake-harness/tree/main/apps/hub) | The server: API, storage, accounts, agents, approvals, notifications |
| [`apps/web`](https://github.com/Tctcl/cake-harness/tree/main/apps/web) | The React interface for the browser, the phone and the desktop app |
| [`apps/desktop`](https://github.com/Tctcl/cake-harness/tree/main/apps/desktop) | An Electron window around the web interface, plus a tray menu and a built-in worker |
| [`apps/tui`](https://github.com/Tctcl/cake-harness/tree/main/apps/tui) | The terminal app |
| [`apps/website`](https://github.com/Tctcl/cake-harness/tree/main/apps/website) | candleon.top and the user guide |
| [`packages/worker`](https://github.com/Tctcl/cake-harness/tree/main/packages/worker) | The worker, and `cake-agent` |
| [`packages/shared`](https://github.com/Tctcl/cake-harness/tree/main/packages/shared) | Types and the protocol between Hub and worker |

## Storage

With `DATABASE_URL` set, the Hub uses Postgres through [`chord-postgres`](https://github.com/Tctcl/chord-postgres). Without it, it uses the SQLite that comes with Node.js. Both go through the same code in [`store.ts`](https://github.com/Tctcl/cake-harness/blob/main/apps/hub/src/db/store.ts).

Some things are plain files in the data folder, so you can read them without Cake: notes and skills are Markdown, and `runs.jsonl` has one line for each finished run with its result, time, tokens and cost.

## Events

A run belongs to the Hub, not to an open browser tab. Every event in a chat gets a number and is saved before it is sent out. A client subscribes to `/api/events` with the last number it has seen (`afterSeq`) and gets everything after it. That is how a phone catches up after it wakes.

A client that falls more than 4 MiB behind is disconnected, and the run goes on. It can subscribe again and catch up.

## Two kinds of agents

- **Coding tools over ACP.** The worker starts a tool such as Claude Code or OpenCode and passes messages between it and the Hub. The tool keeps its own sign-in.
- **Cake's own agent.** It runs in the Hub, calls the model API directly and uses workers for files and commands. `cake-agent --acp` offers the same agent to other programs that speak ACP.

Both go through the same [approval gate](../security/#approvals).

## Snapshots

In Build mode the worker takes a snapshot of the workspace on every turn. It uses Git with a separate index and a separate folder, so your own repository and its history stay as they are. Restoring takes a new snapshot first, which makes a restore undoable too.
