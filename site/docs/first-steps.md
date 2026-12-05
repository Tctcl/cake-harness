---
title: First steps
description: Sign in, add a provider account, create a project and an environment, and start your first Cake conversation.
sidebar:
  order: 4
  label: First steps
---

After installation, open the HTTPS URL for your domain. Keep the generated owner credentials in a password manager and remove `/var/lib/cake-harness/first-run-credentials` from the server.

## 1. Sign in

Use the owner username and password created by the installer. Cake is single-user: this owner is the only account an install has, and there are no roles to configure.

For another factor, open **Settings → Account**, enrol an authenticator with the displayed TOTP URI, and confirm a code. Two-factor authentication is active only after that confirmation.

## 2. Add a provider account

Open **Settings → Providers** and add an account. Cake offers every provider `pi-ai` ships — Anthropic, OpenAI, Google, OpenRouter, Bedrock, OpenCode and the rest — and proves a key against its provider before storing it, then loads the models it serves. A rejected or uncovered key is refused rather than saved; where a provider offers no read that can prove a key, it is stored unverified and says so. A provider without an API key at all — OpenAI Codex, GitHub Copilot — is added by signing in instead. See [Providers](../providers/) for the settings some providers need.

Secrets are encrypted before they reach the database, and no route returns them. Accounts are install-wide: every project can spend every account, and which one pays is decided by the model's route.

GitHub, MCP and web search keys are not provider accounts. They live under **Settings → Keys**.

## 3. Create a project

Use **New project** in the sidebar. The dialog asks for a name, the environment it lives in, and how its folder comes to exist: clone a remote URL, start an empty repository, or adopt a folder that is already there. Cake creates the project itself; it seeds nothing else. **Build**, **Plan** and **Explore** exist once for the install already, and every project sees them, so a conversation here can start at once.

A conversation with no environment is different. Its environment is reserved for skills, MCP servers and user terminals; its agent has only environment-free tools and no shell or file tools. Use another project for agent-driven project reads, edits, or shell commands.

## 4. Create an environment

A container is an environment of its own, created in **Settings → Environments** with a name and a folder (the default is `/home/dev/workspace`). Give it a moment to start; the page reports its state, opens its terminal, and carries SSH, VS Code and tooling settings. A project names the environment it clones into, and a conversation with no project picks one when it starts.

Choosing no environment is a real answer too: the conversation works, it just has no shell or files.

## 5. Review agent tools

**Build**, the global allow-all default, and **Plan**, which has exactly `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add` and `project_link`, are seeded once for the install. The project's **Agents** tab lists them read-only beside the project's own profiles; **Settings → Agents & prompts** is where a global one is edited. The tool catalog is synchronized automatically at startup.

To change a profile's tools, leave **All tools available here** on for a normal coding agent, or turn it off and select only the tools that profile should use. There is no project tool ceiling to configure first.

The [Plan agent example](../agents/#example-a-plan-agent) explains the read-only grants and includes planning instructions.

## 6. Configure an agent

On the project's **Agents** tab, set:

- a model from the install's list;
- a thinking level (`off`, `low`, `medium`, `high`, `xhigh`, or `max`);
- a system prompt and standing instructions;
- the agent's tool grants.

Cake rejects an unknown model or a model no account can pay for instead of saving a profile that cannot run. Which account pays is not a profile setting: the model's route decides.

## 7. Start a conversation

Select **+** beside the project. A conversation started outside a project has no environment unless it names one, so Cake asks **Run in** first and you pick an environment — or **Nowhere**, which offers only the tools that need no container. If more than one agent is available, choose which profile should answer. Enter sends a message; Shift+Enter inserts a newline.

While the answer streams, the transcript shows thinking, tool calls and results within the turn, and compaction lines. Use the conversation controls to switch model or thinking level for this chat without editing the underlying profile.

Conversations are stored with pi-durable in Postgres. Reloading or restarting the service does not discard them.

## 8. Open a terminal

The environment's terminal is a real PTY inside its container. Closing a terminal view does not stop a running build; reattaching replays retained scrollback. A terminal session accepts one attached client at a time. **Settings → Environments** opens one for any environment, and a conversation's terminal panel opens the environment it runs in.

Defaults are eight sessions per container, 256 KiB of replayed scrollback per session, and reaping after 30 minutes without a client. Backend restarts end terminal sessions even though chat conversations remain durable.
