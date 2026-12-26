---
title: Use Cake in the terminal
description: Start the terminal app, sign in and use the most common commands.
---

The terminal app shows the same chats as the other screens. There is no finished download for it yet, so you start it from the source code. You need [Node.js](https://nodejs.org) 22 or newer and [pnpm](https://pnpm.io).

## Start it

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
pnpm tui -- --hub https://cake.example.com
```

Use your own address in the last line. Cake asks for your username and password the first time.

## Commands

Write a message and press Enter to send it. A line that starts with `/` is a command:

| Command | What it does |
| --- | --- |
| `/new` | Start a new chat |
| `/threads` | Switch to another chat |
| `/env` | Choose the computer to work on |
| `/models` | Choose a model |
| `/ask`, `/plan`, `/build` | Change the mode |
| `/diff` | Show what changed |
| `/approve` | Approve the latest plan |
| `/help` | Show all commands and keys |
| `/quit` | Close the app |

`Alt+P` pauses every agent on every device.
