---
title: Cake documentation
description: Install, operate, and use Cake, the self-hosted agent harness built on Pi.
sidebar:
  order: 1
  label: Overview
---

Cake is an agent harness built on top of [Pi](https://pi.dev). It adds a web interface, workspaces with isolated Docker containers, and agent profiles. Pi has one agent profile; Cake lets you define your own, including a read-only planning agent that works like plan mode.

One install runs on your Linux server, behind your domain and a Let's Encrypt certificate. The browser interface works on phones as well as desktops. There is no hosted control plane and no vendor account to create.

:::note[Early software]
Cake is under active development. Its APIs and screens are expected to change. Follow a released version rather than `staging` when you want a stable install.
:::

## What works today

- **One-script installation and upgrades.** Docker Compose runs Cake, Postgres, Traefik, a secrets store, and narrowly scoped Docker socket proxies. Production installs pin a release; staging follows `main`.
- **Sign-in and account protection.** Password sign-in, a per-address sign-in throttle, cookie sessions, and optional TOTP two-factor authentication. Cake is single-user: one owner account, no roles to configure.
- **Workspaces and containers.** Each container-backed workspace isolates its files and tools. The browser terminal opens a PTY in that container. Workspace containers do not need published ports.
- **Agent profiles.** Set a model, provider key, thinking level, system prompt, instructions, and tool grants for each agent in a workspace.
- **Per-conversation controls.** Quickly switch model, thinking level, or provider key without editing the agent profile.
- **Visible, durable chat.** pi-durable stores conversations in Postgres. The interface streams thinking, tool calls within the turn, and compaction lines; conversations survive service restarts.
- **Provider credentials.** Add a key for any provider `pi-ai` supports, link it to selected workspaces, and allow selected models. Stored provider keys are encrypted.
- **Real tool grants.** The registry syncs at startup. Each agent gets every tool that can run in its workspace, or exactly the grants you pick on its profile. Container-backed agents run `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `git`, and the rest through a pi-env daemon in the workspace container.
- **Sub agents and a todo list.** An agent can hand a task to a sub agent; `verify` mode gives the child only tools that can look. Each conversation has a task list, and an item becomes `done` only when the harness has run its checks in the container.
- **Snapshots.** Every turn that changed files is a commit in a shadow git store inside the workspace container, and any of them can be restored, whole or by path.
- **Artifacts and share links.** An agent sends a file with `artifact_send`; the chat draws a card with a preview and a download. One artifact, a whole conversation or a chosen set of its messages can be shared as a link that opens without an account, and revoked from Settings.

The **General** workspace is deliberately different: its container serves skills, MCP servers and user terminals, while its agent receives only environment-free tools and no shell or file tools. A granted skill's instructions load on demand through the `skill` tool, and a granted MCP server's tools reach the run as `mcp__<server>__<tool>` — from an endpoint, or from a process inside the workspace container.

## What is not wired up yet

- One owner account per install. There is no multi-user mode and no admin page.

## Read next

1. [Requirements](./requirements/) covers the host, DNS, and ports.
2. [Install](./install/) installs a production or staging instance.
3. [First steps](./first-steps/) goes from sign-in to the first conversation.
4. [Using Cake](./workspaces/) explains workspaces, profiles, chat, and tools.
5. [Architecture](./architecture/) maps the services, networks, images, and state on disk.

The source and release notes are on [GitHub](https://github.com/Tctcl/cake-harness). The project's staging app is available at [cake.tctcl.de](https://cake.tctcl.de).
