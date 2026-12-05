---
title: Projects
description: Understand Cake projects, the environments conversations run in, provider accounts, and browser terminals.
sidebar:
  order: 5
  label: Projects
---

A project is what a conversation is about: one folder, inside an environment, with its own conversations, its own agent profiles, its own spend cap and its own view of the shared skill and MCP catalogue. A place to run is not part of it: that is an environment, named by the project or by a conversation that has none.

Create one with **New project** in the sidebar: give it a name, pick the environment it lives in, and choose how its folder comes to exist — clone a remote URL (optionally naming its branch), start an empty repository, or adopt a folder that is already in the environment. The new project appears in the sidebar and opens on its own page.

## A project, and a conversation with none

| | A conversation with no project | A project |
| --- | --- | --- |
| Container | Only if the conversation named **Run in → an environment**; then that one | The environment its project names |
| File and shell tools | Only with an environment | Run through pi-env inside that environment |
| Environment-free tools | `web_fetch`, `web_search`, `codemode`, `ask_user` | Available when granted |
| Browser terminal | In the environment the conversation named | In the environment the project names |
| Provider setup | Install-wide: every account and model is available here too | Install-wide: accounts and models are not per project |
| Agents | Every global profile, plus any the conversation picks | The global **Build**, **Plan** and **Explore**, plus the project's own |

`web_fetch` retrieves public HTTP(S) resources and refuses private addresses; `web_search` searches the web through the backend chosen in Settings, so neither one turns a conversation into a shell on the host.

## An environment's container

In a conversation with an environment, `read`, `write`, `edit`, and `bash` execute through a pi-env daemon in its Docker container. Without one there is no shell and no files: only the environment-free tools are offered. No per-tool or per-environment host ports are opened. The agent harness asks the daemon to perform the operation; tools are not silently executed in the backend process.

The container joins the `cake-workspaces` Docker network. On that network it can reach the Cake app, but it does not join the database, Docker API, or secrets networks. This keeps those services out of the project's normal network reach.

The environment image comes from `WORKSPACE_IMAGE`. A production install sets it to the released `ghcr.io/tctcl/cake-harness/workspace` image at the same version as the app. Each environment records the image it was created with and the folder it works from.

**Settings → Environments** lists every environment with its kind, folder, the projects that name it and its container state. One environment's page reports running, stopped, or missing state; starts, stops, and restarts the container; samples CPU, memory, network, and disk use; opens its terminal; and provides SSH configuration, a VS Code Remote-SSH link, and a live list of listening development ports. SSH uses a stable host port assigned to the environment. The owner's public keys are written to the container when it starts and when keys are added or removed.

## Persistent tooling

The image includes pnpm (through Corepack), GitHub CLI, ripgrep, jq, unzip, and a C/C++ build toolchain. The development user's npm global prefix is `/home/dev/.local`, so `npm install --global <package>` works without sudo and survives container recreation. The whole `/home/dev` directory is a named volume, including VS Code's server and package-manager caches; the container's root filesystem is not persistent.

Use **Settings → Environments → Tooling** to add or remove apt and npm packages. Choose an exact package version or leave `latest`, then save and restart. Apt packages are installed together on every boot because they live on the root filesystem. Global npm packages are installed only when missing because their files persist on the home volume. A failed package does not prevent the others or SSH from starting; the table shows the last reported installed, failed, or missing state and any failure text.

For GitHub access, add a **GitHub token** under **Settings → Keys**. Set your commit name and email under **Settings → Account → Git identity**. On the next container start, Cake writes git's identity and GitHub credential helper plus GitHub CLI authentication for `gh` and Git HTTPS operations. Secrets are never returned by the API.

See [Connect with SSH and VS Code](../connect-with-ssh-and-vscode/) for setup steps and port forwarding.

## Tools belong to each agent

The tool catalog syncs from the harness registry automatically at startup. On the project's **Agents** tab, each profile either enables **All tools available here** or selects exactly the tools it may use. There is no separate project tool ceiling.

**Build**, **Plan** and **Explore** exist once for the install, not once per project, and every project sees them:

- **Build** is the global default, with every available tool;
- **Plan** is a read-only profile granted exactly `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add` and `project_link`;
- **Explore** is a sub agent with read-only grants, callable by every agent without anyone creating a sub agent first.

A new project is not seeded with a pair of its own, so a conversation there answers with the global **Build** until someone creates a profile for that project or picks another global one in the new-conversation dialog. Global profiles are edited in **Settings → Agents & prompts**, which is the one place they live; the project's tabs list them read-only and name the grants this project does not link. You can rename and reconfigure a project's own profiles or add others, such as a **Review** agent with only `read`. Tools that need a container are marked unavailable where the conversation runs nowhere. See [Agents](../agents/) for the profile fields and planning instructions.

## What a project hides

A project is a lens on the shared catalogue, not a copy of it. Its page has **Overview**, **Agents**, **Skills**, **MCP** and **Settings** tabs; the three catalog tabs list the shared rows with a toggle, so a project starts with everything and may hide what it does not want. There is no adoption step: a hidden item is an exclusion, and one click brings it back. A project never narrows a tool grant — it only decides whether a skill or a server is offered there at all.

A project can also own rows of its own. **New agent** on its Agents tab files a profile under the project, where the shared profile editor manages it; the same applies to a skill or an MCP server you create there, and `Use auth` picks which of a shared server's auth methods this project's conversations use. An agent that was granted a skill or server the project later hides keeps its grant and is told the item is unavailable rather than losing it, so unhiding restores it with no write.

A conversation filed under no project sees the shared rows and nothing else.

## Models and the project budget

Which account pays for a call is not a project setting. Accounts and their models are install-wide: one list of models is served by every connected account, and each model's route decides which of them pays. An agent names a model of that list. **Settings → Providers** is the page — an **Accounts** tab and a **Models** tab. A project still carries its own spend cap.

Secrets are encrypted with the installation's secret-box key and are never returned by the API, whether the account is a pasted key or a sign-in.

## Terminal lifecycle

A browser terminal attaches with `docker exec` and a TTY to an environment's container. It uses the container's shell and user, not a host shell. **Settings → Environments** opens one for any environment; a conversation's own terminal panel opens the one it runs in.

- One client may attach to a terminal session at a time; open another session for another tab.
- Reattaching replays the configured scrollback.
- Closing a view leaves the process running until the session is reaped or the backend restarts.
- The default idle timeout is 30 minutes; the default maximum is eight sessions per container.

Terminal sessions are in memory and do not survive a backend restart. Durable chat history is separate and remains in Postgres.
