---
title: Cake
description: A web interface for coding agents built on Pi, where each workspace runs in its own Docker container and holds several agent profiles.
---

Cake is an agent harness built on [Pi](https://pi.dev), the coding agent by Earendil. Pi gives you one agent. Cake adds a browser interface, a workspace container for each piece of work, and as many agent profiles as that work needs.

A workspace groups its conversations, agent profiles, provider access and the container its tools run in. `read`, `write`, `edit` and `bash` execute in that container through a pi-env daemon, so no ports are published for them. Every profile in the workspace sets its own model, provider key, thinking level, system prompt, instructions and tool grants, so one workspace can hold a builder that edits and a planner that only reads.

One install runs on one Linux server: the installer assembles a Docker Compose stack behind Traefik with a Let's Encrypt certificate, conversations live in Postgres through pi-durable, and provider keys are stored encrypted. There is no hosted control plane.

## What works today

- Password sign-in with an optional TOTP second factor, one owner per install.
- A chat that streams the turn: thinking, each tool call and its result, and compaction lines. Model, thinking level and provider key can change per conversation.
- Durable conversations. Reload the page or restart the stack and the session is still there.
- A browser terminal attached to the workspace container, and SSH access for VS Code.
- Tool grants per agent, inside a ceiling set by the workspace.

## What does not work yet

- MCP servers and skill or prompt grants do not reach runs yet.
- There is no web search. `web_fetch` retrieves a URL you already know.
- Multi-user and an admin page are planned; Cake is single-user today.

Cake is early, and its APIs and screens change. Follow a released version rather than the `staging` channel when you want a stable install.

## Install

```bash
curl -fsSL https://github.com/Tctcl/cake-harness/releases/latest/download/install.sh | sudo bash -s -- --domain cake.example.com
```

It needs a fresh Linux server with Docker and a domain you point at it; replace `cake.example.com` with yours. [Install](./docs/install/) walks through the production and staging channels, [Requirements](./docs/requirements/) lists what the server has to provide, and [First steps](./docs/first-steps/) goes from sign-in to the first conversation.

## Source and license

MIT. Copyright 2026 Luke Hohlin (tctcl). The code, the issues and the release notes are on [GitHub](https://github.com/Tctcl/cake-harness); the documentation starts at [Overview](./docs/).
