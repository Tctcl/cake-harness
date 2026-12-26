---
title: Update Cake
description: Get the newest version of the server and the desktop app.
---

## The server

:::caution
Make a backup first. During the alpha, an update can break things or make old data unreadable.
:::

Run this in the `deploy` folder. It saves the database into a file:

```bash
docker compose exec -T postgres pg_dump -U cake cake > cake-backup.sql
```

Then get the new version and start it:

```bash
git pull
docker compose up -d --build
```

Your chats and settings are kept outside of the containers, so they stay when the containers are replaced. Never run `docker compose down -v`, because `-v` deletes them.

## The desktop app

Download the newest file from the [download section](/#download) and install it over the old one. You stay signed in.

During the alpha, **Check for updates...** in the tray menu doesn't notice new alpha versions. Look at the download section instead.

## Phone and browser

They update together with the server. If something looks old, close Cake and open it again.

## The terminal app

In the `cake-harness` folder:

```bash
git pull
pnpm install
pnpm build
```
