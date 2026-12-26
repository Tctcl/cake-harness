---
title: Let agents work on your computer
description: Connect a computer, choose the folder and decide what agents may do there.
---

An agent can only touch files on a computer that you connected. Your computer connects out to the server, so you don't change anything on your router.

## With the desktop app

1. Open Cake on that computer and go to **Environments**.
2. Choose **Choose folder** and pick the folder with your projects. Agents can't work outside of it.
3. Choose **Pair this PC**.

If you skip step 2, Cake uses your whole home folder. It's better to pick a smaller one.

## Without the desktop app

This also works for a second server.

1. Open Cake in the browser and go to **Environments**.
2. Choose **Pair a worker**. You get a six-digit code and a command.
3. Pick your system, copy the command and run it on the computer you want to connect.
4. Both sides now show a key. If they are the same, confirm in Cake. If not, cancel.

The code works once and only for a few minutes.

## Decide what agents may do

**Environments** shows every connected computer with its permissions. These are the settings at the start:

| Permission | At the start |
| --- | --- |
| Read files | Allowed |
| Change files | Asks you |
| Run commands | Asks you |
| Use other tools (MCP) | Asks you |
| Control the browser or the desktop, use the network | Off |

Leave the last row off unless you need it.

## Disconnect

Choose **Revoke** next to the computer. The connection ends at once and anything an agent is running there stops.
