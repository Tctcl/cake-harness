---
title: Lokale Entwicklung
description: Cake aus dem Quellcode starten und Änderungen testen.
sidebar:
  order: 4
---

Nötig sind Node.js ab Version 22 und pnpm. Docker braucht es nicht.

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
pnpm dev:hub
```

Öffne `http://127.0.0.1:3100` und leg das erste Konto an. Ohne `DATABASE_URL` nutzt der Hub SQLite, und ohne `CAKE_MASTER_KEY` erzeugt er einen Schlüssel für die Entwicklung. Beides landet in `.cake-data`. Lösch diesen Ordner, um neu anzufangen.

## Die anderen Teile

Jeder läuft neben dem Hub in einem eigenen Terminal:

| Befehl | Was er startet |
| --- | --- |
| `pnpm dev:web` | Die Weboberfläche mit Live-Reload |
| `pnpm desktop` | Die Desktop-App |
| `pnpm tui` | Die Terminal-App. `pnpm tui -- --help` zeigt die Optionen. |
| `pnpm --filter @cake/website dev` | Die Website |

## Prüfungen

```bash
pnpm typecheck
pnpm build
pnpm test
```

Die Website wird getrennt gebaut, weil sie für das Impressum eine Postadresse braucht. Zum Testen reicht irgendein Text:

```bash
SITE_POSTAL_ADDRESS="Musterweg 1, 12345 Musterstadt" pnpm build:website
pnpm test:website
```

## Wo was steht

- Anleitung für Nutzer: `apps/website/content/en` und `apps/website/content/de`
- Diese Seiten für Entwickler: `site/`
- Farben: `apps/web/src/styles/tokens.css`
- Einrichtung des Servers: `deploy/`
