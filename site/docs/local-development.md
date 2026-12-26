---
title: Local development
description: Run Cake from source and test your changes.
sidebar:
  order: 4
---

You need Node.js 22 or newer and pnpm. Docker is not needed.

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
pnpm dev:hub
```

Open `http://127.0.0.1:3100` and create the first account. Without `DATABASE_URL` the Hub uses SQLite, and without `CAKE_MASTER_KEY` it creates a key for development. Both end up in `.cake-data`. Delete that folder to start over.

## The other parts

Each of these runs next to the Hub, in its own terminal:

| Command | What it starts |
| --- | --- |
| `pnpm dev:web` | The web interface with live reload |
| `pnpm desktop` | The desktop app |
| `pnpm tui` | The terminal app. `pnpm tui -- --help` lists its options. |
| `pnpm --filter @cake/website dev` | The website |

## Checks

```bash
pnpm typecheck
pnpm build
pnpm test
```

The website has its own build, because it needs a postal address for the imprint. Any text works for a test:

```bash
SITE_POSTAL_ADDRESS="Example Street 1, 12345 Example City" pnpm build:website
pnpm test:website
```

## Where to change what

- User guide: `apps/website/content/en` and `apps/website/content/de`
- These developer pages: `site/`
- Colours: `apps/web/src/styles/tokens.css`
- Server setup: `deploy/`
