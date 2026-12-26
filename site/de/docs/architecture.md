---
title: Architektur
description: Die Teile von Cake und wie sie miteinander reden.
sidebar:
  order: 1
---

Cake besteht aus einem Server, dem Hub, und beliebig vielen Rechnern, auf denen ein Worker läuft. Der Hub hält den Zustand und spricht mit den Modellen. An Dateien gearbeitet wird auf den Workern.

```text
Desktop-App, Handy, Terminal
            |  HTTPS + Server-Sent Events
            v
  Hub (Fastify) ---- Postgres
     ^           \
     |  WSS       \ HTTP
  Worker           MCP-Server
```

## Die Pakete

| Pfad | Inhalt |
| --- | --- |
| [`apps/hub`](https://github.com/Tctcl/cake-harness/tree/main/apps/hub) | Der Server: API, Speicher, Konten, Agenten, Freigaben, Benachrichtigungen |
| [`apps/web`](https://github.com/Tctcl/cake-harness/tree/main/apps/web) | Die React-Oberfläche für Browser, Handy und Desktop-App |
| [`apps/desktop`](https://github.com/Tctcl/cake-harness/tree/main/apps/desktop) | Ein Electron-Fenster um die Weboberfläche, dazu Tray-Menü und eingebauter Worker |
| [`apps/tui`](https://github.com/Tctcl/cake-harness/tree/main/apps/tui) | Die Terminal-App |
| [`apps/website`](https://github.com/Tctcl/cake-harness/tree/main/apps/website) | candleon.top und die Anleitung für Nutzer |
| [`packages/worker`](https://github.com/Tctcl/cake-harness/tree/main/packages/worker) | Der Worker und `cake-agent` |
| [`packages/shared`](https://github.com/Tctcl/cake-harness/tree/main/packages/shared) | Typen und das Protokoll zwischen Hub und Worker |

## Speicher

Ist `DATABASE_URL` gesetzt, nutzt der Hub Postgres über [`chord-postgres`](https://github.com/Tctcl/chord-postgres). Sonst nimmt er das SQLite, das Node.js mitbringt. Beides läuft über denselben Code in [`store.ts`](https://github.com/Tctcl/cake-harness/blob/main/apps/hub/src/db/store.ts).

Manches liegt als einfache Datei im Datenordner und ist auch ohne Cake lesbar: Notizen und Skills sind Markdown, und `runs.jsonl` hat für jeden beendeten Lauf eine Zeile mit Ergebnis, Dauer, Tokens und Kosten.

## Events

Ein Lauf gehört dem Hub, nicht einem offenen Browser-Tab. Jedes Event in einem Chat bekommt eine Nummer und wird gespeichert, bevor es verschickt wird. Ein Client abonniert `/api/events` mit der letzten Nummer, die er kennt (`afterSeq`), und bekommt alles danach. So holt ein Handy auf, wenn es wieder aufwacht.

Hängt ein Client mehr als 4 MiB hinterher, wird er getrennt, und der Lauf geht weiter. Er kann sich neu anmelden und aufholen.

## Zwei Arten von Agenten

- **Coding-Tools über ACP.** Der Worker startet ein Tool wie Claude Code oder OpenCode und reicht Nachrichten zwischen ihm und dem Hub weiter. Das Tool behält seine eigene Anmeldung.
- **Der eigene Agent von Cake.** Er läuft im Hub, ruft die API des Modells direkt auf und nutzt Worker für Dateien und Befehle. `cake-agent --acp` stellt denselben Agenten anderen Programmen bereit, die ACP sprechen.

Beide gehen durch dieselbe [Freigabe](../security/#freigaben).

## Snapshots

Im Build-Modus macht der Worker bei jedem Schritt einen Snapshot vom Workspace. Er nutzt dafür Git mit eigenem Index und eigenem Ordner, dein Repository und seine Historie bleiben also unberührt. Vor dem Zurücksetzen entsteht ein neuer Snapshot, deshalb lässt sich auch das rückgängig machen.
