---
title: Worker
description: Das Programm, mit dem Agenten auf einem Rechner arbeiten, und wie man es ohne die Desktop-App startet.
sidebar:
  order: 2
---

Ein Worker läuft auf dem Rechner, auf dem die Dateien liegen. Er baut selbst eine WebSocket-Verbindung zum Hub auf, der Rechner braucht also keinen offenen Port. In der Desktop-App ist ein Worker eingebaut. Auf einem Server startet man ihn einzeln.

## Aus dem Quellcode starten

In Cake gibt es unter **Environments**, **Pair a worker** einen sechsstelligen Code. Danach im Repository:

```bash
pnpm install
pnpm build
pnpm --filter @cake/worker worker -- pair --hub https://cake.example.com --code 123456 --root ~/projects
pnpm --filter @cake/worker worker -- start
```

Der Code gilt fünf Minuten. Beim Koppeln erzeugen oder zeigen beide Seiten einen Ed25519-Schlüssel. Vergleiche den Fingerprint in Cake mit dem im Terminal, bevor du bestätigst. Ab dann prüfen beide Seiten bei jeder Verbindung den gespeicherten Schlüssel.

## Lokale Policy

Der Worker hat eigene Regeln in `~/.cake-worker/policy.json`. Der Hub kann sie nur enger machen, nie weiter.

| Einstellung | Am Anfang | Wirkung |
| --- | --- | --- |
| `allowedRoots` | der Ordner aus `--root` | Ordner, in denen ein Agent arbeiten darf |
| `allowRead`, `allowWrite`, `allowShell` | `true` | Dateien und Befehle. Vor dem Schreiben und Ausführen fragt der Hub trotzdem. |
| `allowBrowser`, `allowDesktop` | `false` | Steuerung von Browser oder Desktop |
| `allowNetwork` | `false` | Netzwerkzugriff |
| `allowLocalMcpBridge` | `false` | MCP-Server, die auf diesem Rechner laufen |
| `deniedCommandPatterns` | eine kurze Liste | Befehle, die nie laufen, zum Beispiel `mkfs` |

Pfade werden vor der Prüfung aufgelöst. Ein Symlink führt also nicht aus einem erlaubten Ordner heraus.

:::caution
Ein Coding-Tool, das über ACP läuft, kann selbst Dateien lesen und Befehle starten. Die erlaubten Ordner legen fest, wo es startet, sind aber keine Sandbox. Wer eine braucht, nimmt ein eigenes Benutzerkonto oder einen Container.
:::

## Browser und Desktop

Bevor ein Agent etwas anklickt, sieht er sich die Seite oder das Fenster an und bekommt eine `state_id`. Die schickt er mit dem Klick mit. Hat sich die Seite inzwischen geändert, lehnt der Worker mit `STALE_STATE` ab, und der Agent muss neu hinsehen.

## Hooks

Ein Repository kann in `.cake/hooks.json` eigene Prüfungen mitbringen:

```json
{
  "postEdit": "pnpm lint",
  "stopCheck": "pnpm test"
}
```

`postEdit` läuft nach einer Änderung und zeigt dem Agenten die Ausgabe. `stopCheck` läuft am Ende eines Schritts im Build-Modus. Schlägt er fehl, gilt der Lauf als fehlgeschlagen.

## Aktivitätslog

Der Worker schreibt mit, was er tut, und zwar in `activity.jsonl` in seinem State-Ordner. Der Hub zeigt dieselbe Liste unter **Environments**.
