---
title: Approvals and safety
description: How Cake asks before it acts, and how to stop everything.
---

Agents make mistakes. Cake is built so that you decide what really happens.

## When Cake asks

In **Build** mode, an agent asks before it runs a command or changes files, unless you allowed that for the computer. **Ask** and **Plan** can't change anything.

![A chat in which an agent asks before it runs a command](/docs/approval.png)

You have three choices:

- **Allow once** runs exactly what you see. If the agent changes even one character, it has to ask again.
- **Allow for session** also allows it later in this chat.
- **Deny** stops it. You can add a reason, so the agent can try something else.

## How to decide

- Read the command. If you don't understand it, ask the agent in the chat what it does.
- Be careful with anything that deletes, uploads or installs something.
- If you're not sure, deny it. Nothing breaks when you say no.

## Auto-approve

The switch next to the message box says **Asks first**. If you change it to **Auto-approve**, Cake stops asking routine questions in this chat. Only use it for work you could lose, in a folder with nothing else in it.

## Stop everything

**Pause All** stops every agent on every computer. You find it in the app, on your phone and in the tray menu of the desktop app. Nothing starts again until you choose to resume.

## What agents read

A website or a file can contain text that tries to give orders to an agent. Cake treats such text as information. It can't change what an agent is allowed to do. An agent can still be fooled, so read what you approve.
