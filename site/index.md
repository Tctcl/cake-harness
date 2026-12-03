---
title: Cake
description: A self-hosted web interface for coding agents built on Pi, where each workspace runs in its own Docker container and holds several agent profiles.
---

Cake is a web interface for coding agents built on [Pi](https://pi.dev) by Earendil. Pi gives
you an agent in a terminal. Cake puts it in the browser, gives every piece of work its own
Docker container, and lets one workspace hold several agent profiles with their own model, key,
prompt and tools.

<!-- screenshot pending (./assets/landing-chat.png): A Cake conversation mid-turn in a container-backed workspace, with the todo panel open -->

The container is the boundary: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` and `git`
run inside it through a pi-env daemon, with no port published per tool, and the same container
serves a browser terminal and an SSH port for VS Code. The conversation lives in Postgres, not
in the container, so a restart does not take the transcript with it.

## What you get

- A chat that streams the turn: thinking, every tool call with its result, the context rows the
  model was given, and compaction lines. Stop a run, or steer it with a message while it works.
- Agent profiles per workspace. **Build** starts with every tool; **Plan** starts with the
  read-only ones. Each profile sets its own model, provider key, thinking level, prompt append,
  instructions and tool grants.
- Sub agents an agent delegates to. Calls in one round run in parallel, and `verify` mode gives
  the child only tools that can look — no write, no edit, no shell, no snapshot restore.
- A todo list per conversation. The agent writes it, and an item only becomes `done` when the
  harness has run its checks in the container: exit code, output contains, or a regex.
- A snapshot after every turn that changed files. Restore the whole tree or single paths; a
  restore stores an undo point first.
- Keys validated against the provider, encrypted before they are stored, and never read back.
  Deployment secrets live in CipherGate. Sign-in is a password with optional TOTP. An install starts in single-user mode;
  turning that off adds accounts with roles and permissions.

<!-- screenshot pending (./assets/todos-gate.png): The Todos panel with one item in progress and its failed check expanded -->

## What it does not do yet

- MCP servers and skills can be stored and granted, but no run uses them.
- There is no web search. `web_fetch` retrieves a URL you already know.

Cake is pre-1.0 and its screens and APIs change between minor releases. Follow a released
version rather than the `staging` channel when you want an install that holds still.

## Install

A Linux server on `amd64` with Docker 27+, Compose v2, 2 vCPU, 4 GB RAM, 20 GB disk and a
hostname that resolves to it. Then:

```bash
curl -fsSL https://github.com/Tctcl/cake-harness/releases/latest/download/install.sh -o install.sh
less install.sh
sudo bash install.sh --with-proxy --domain cake.example.com --acme-email you@example.com
sudo cat /var/lib/cake-harness/first-run-credentials
```

Replace `cake.example.com` and the email with yours. [Install](./docs/install/) walks through
both channels, [Requirements](./docs/requirements/) lists what the host has to provide, and
[First steps](./docs/first-steps/) goes from sign-in to the first conversation. On a server
that already runs Coolify, the same stack is one Docker Compose resource instead.

Both paths hand Cake the Docker socket, and that is root on the host. Use a machine you are
willing to lose.

## How it fits together

```text
browser ──── HTTP/WS ────► Cake app (Fastify serving the API and the React SPA, one origin)
                             ├── Postgres: pi-durable conversations, todos, Cake's tables
                             ├── CipherGate: environment secrets, on an internal network
                             └── socket proxy ──► workspace containers
                                                   └── pi-env daemon: file/shell tools, terminals
```

One Compose project per install, one domain, one Postgres. Workspace containers are created by
the backend through a socket proxy and join one network with the app and nothing else — no
database, no secrets store, no Docker socket. No hosted control plane, no vendor account.

## Where to look next

[Workspaces](./docs/workspaces/) explains the container, the terminal and persistent tooling.
[Agents](./docs/agents/) covers profiles, the Plan example and sub agents.
[Chat](./docs/chat/) is the transcript, the panels and what survives a restart.
[Tools](./docs/tools/) says which tool runs where. [Architecture](./docs/architecture/) maps
the services, networks and state on disk.

The code, the issues and the release notes are on
[GitHub](https://github.com/Tctcl/cake-harness). MIT, copyright 2026 Luke Hohlin (tctcl).
