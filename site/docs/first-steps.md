---
title: First steps
description: Sign in, add a provider key, configure a workspace, and start your first Cake conversation.
sidebar:
  order: 4
  label: First steps
---

After installation, open the HTTPS URL for your domain. Keep the generated owner credentials in a password manager and remove `/var/lib/cake-harness/first-run-credentials` from the server.

## 1. Sign in

Use the owner username and password created by the installer. Cake is single-user: the installer enables password sign-in for this owner, and additional accounts are not available yet.

For another factor, open **Settings → Account**, enrol an authenticator with the displayed TOTP URI, and confirm a code. Two-factor authentication is active only after that confirmation.

## 2. Add a provider key

Open **Settings → Credentials** and add a **provider key**. Cake offers every provider `pi-ai` ships — Anthropic, OpenAI, Google, OpenRouter, Bedrock, OpenCode and the rest — and proves the key against its provider before storing it, then loads the models it serves. A rejected or uncovered key is refused rather than saved; where a provider offers no read that can prove a key, it is stored unverified and says so. See [Providers](../providers/) for the settings some providers need.

Accepted keys are encrypted before they reach the database. A key added here is not automatically available to every new workspace; link it explicitly in the next step.

## 3. Create a workspace

Use **New workspace…** in the sidebar. Cake creates the workspace, its container record, and two agents: **Build** (every tool) and **Plan** (read-only).

The built-in **General** workspace is different. Its container is reserved for skills, MCP servers and user terminals; its agent has only environment-free tools and no shell or file tools. Use another workspace for agent-driven project reads, edits, or shell commands.

## 4. Allow providers and models

Open the workspace's **Providers** tab:

1. Under **Keys**, link each provider key this workspace may spend.
2. Under **Models**, allow the models its agents may use, or choose **Allow every model**.

A workspace's usable models are the union of the models offered by its linked keys, narrowed by its model allow-list. Removing a key does not silently substitute another key for an agent that explicitly used it.

## 5. Review agent tools

A new workspace starts with **Build**, an allow-all default agent, and **Plan**, which has exactly `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` and `todo_update`. The tool catalog is synchronized automatically at startup.

Open **Agents** to change a profile's tools. Leave **All tools available here** on for a normal coding agent, or turn it off and select only the tools that profile should use. There is no workspace tool ceiling to configure first.

The [Plan agent example](../agents/#example-a-plan-agent) explains the read-only grants and includes planning instructions.

## 6. Configure an agent

On the workspace's **Agents** tab, set:

- a model and the provider key that pays for it;
- a thinking level (`off`, `low`, `medium`, `high`, `xhigh`, or `max`);
- a system prompt and standing instructions;
- the agent's tool grants.

Cake rejects a key not linked to the workspace, an unknown model, or a model outside the workspace's allow-list instead of saving a profile that cannot run.

## 7. Start a conversation

Select **+** beside the workspace. If more than one agent is available, choose which profile should answer. Enter sends a message; Shift+Enter inserts a newline.

While the answer streams, the transcript shows thinking, tool calls and results within the turn, and compaction lines. Use the conversation controls to switch model, thinking level, or provider key for this chat without editing the underlying profile.

Conversations are stored with pi-durable in Postgres. Reloading or restarting the service does not discard them.

## 8. Open a terminal

The workspace's terminal is a real PTY inside its container. Closing a terminal view does not stop a running build; reattaching replays retained scrollback. A terminal session accepts one attached client at a time.

Defaults are eight sessions per workspace container, 256 KiB of replayed scrollback per session, and reaping after 30 minutes without a client. Backend restarts end terminal sessions even though chat conversations remain durable. General's Environment tab can open its container terminal too.
