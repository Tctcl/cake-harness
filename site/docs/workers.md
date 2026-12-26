---
title: Workers
description: The program that lets agents work on a machine, and how to run it without the desktop app.
sidebar:
  order: 2
---

A worker runs on the machine where the files are. It connects out to the Hub over a WebSocket, so the machine needs no open port. The desktop app has a worker built in. On a server you run it on its own.

## Run it from source

Get a six-digit code in Cake under **Environments**, **Pair a worker**. Then, in the repository:

```bash
pnpm install
pnpm build
pnpm --filter @cake/worker worker -- pair --hub https://cake.example.com --code 123456 --root ~/projects
pnpm --filter @cake/worker worker -- start
```

The code works for five minutes. While pairing, both sides create or show an Ed25519 key. Compare the fingerprint in Cake with the one in the terminal before you confirm. From then on both sides check the stored key each time they connect.

## Local policy

The worker has its own rules in `~/.cake-worker/policy.json`. The Hub can only narrow them, never widen them.

| Setting | At the start | What it does |
| --- | --- | --- |
| `allowedRoots` | the folder from `--root` | Folders an agent may work in |
| `allowRead`, `allowWrite`, `allowShell` | `true` | Files and commands. The Hub still asks you before writing or running something. |
| `allowBrowser`, `allowDesktop` | `false` | Control of a browser or the desktop |
| `allowNetwork` | `false` | Network access |
| `allowLocalMcpBridge` | `false` | MCP servers that run on this machine |
| `deniedCommandPatterns` | a short list | Commands that never run, such as `mkfs` |

Paths are resolved before the check, so a symlink can't lead out of an allowed folder.

:::caution
A coding tool that runs over ACP can read files and start commands on its own. The allowed folders decide where it starts, but they are not a sandbox. Use a separate user account or a container if you need one.
:::

## Browser and desktop

Before an agent clicks something, it looks at the page or window and gets a `state_id`. It sends this ID along with the click. If the page has changed since, the worker refuses with `STALE_STATE`, and the agent has to look again.

## Hooks

A repository can bring its own checks in `.cake/hooks.json`:

```json
{
  "postEdit": "pnpm lint",
  "stopCheck": "pnpm test"
}
```

`postEdit` runs after an edit and shows its output to the agent. `stopCheck` runs at the end of a Build turn. If it fails, the run counts as failed.

## Activity log

The worker writes what it does to `activity.jsonl` in its state folder. The Hub shows the same list under **Environments**.
