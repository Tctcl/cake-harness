---
title: Cake
description: Eine Weboberfläche für Coding-Agents auf Basis von Pi, in der jeder Workspace in einem eigenen Docker-Container läuft und mehrere Agent-Profile enthält.
---

Cake ist ein Agent-Harness auf Basis von [Pi](https://pi.dev), dem Coding-Agent von Earendil. Pi gibt dir einen Agent. Cake ergänzt eine Browser-Oberfläche, einen Workspace-Container für jede Aufgabe und so viele Agent-Profile, wie diese Aufgabe braucht.

Ein Workspace bündelt seine Unterhaltungen, Agent-Profile und Provider-Zugänge und stellt den Container bereit, in dem seine Tools laufen. `read`, `write`, `edit` und `bash` laufen in diesem Container über einen pi-env-Daemon, dafür wird kein Port veröffentlicht. Jedes Profil im Workspace legt Modell, Provider-Key, Thinking-Level, System-Prompt, Instructions und Tool-Grants selbst fest, sodass ein Workspace sowohl einen Builder enthalten kann, der Dateien ändert, als auch einen Planer, der nur liest.

Eine Installation läuft auf einem Linux-Server: Der Installer baut einen Docker-Compose-Stack hinter Traefik mit einem Let's-Encrypt-Zertifikat auf, Unterhaltungen liegen über pi-durable in Postgres, und Provider-Keys werden verschlüsselt gespeichert. Eine gehostete Control Plane gibt es nicht.

## Was heute funktioniert

- Anmeldung mit Passwort und optionalem TOTP als zweitem Faktor, ein Owner pro Installation.
- Ein Chat, der den Turn streamt: Thinking, jeden Tool-Aufruf mit seinem Ergebnis und Kompaktierungszeilen. Modell, Thinking-Level und Provider-Key lassen sich pro Unterhaltung wechseln.
- Dauerhafte Unterhaltungen. Lade die Seite neu oder starte den Stack neu, die Session ist weiterhin da.
- Ein Browser-Terminal im Workspace-Container und SSH-Zugang für VS Code.
- Tool-Grants pro Agent, innerhalb einer Obergrenze, die der Workspace setzt.

## Was noch nicht funktioniert

- MCP-Server sowie Skill- und Prompt-Grants erreichen noch keine Runs.
- Es gibt keine Websuche. `web_fetch` ruft eine URL ab, die du bereits kennst.
- Mehrere Benutzer und eine Admin-Seite sind geplant, heute ist Cake auf einen Benutzer ausgelegt.

Cake ist früh, seine APIs und Oberflächen ändern sich. Wenn du eine stabile Installation willst, folge einem veröffentlichten Release statt dem `staging`-Channel.

## Installation

```bash
curl -fsSL https://github.com/Tctcl/cake-harness/releases/latest/download/install.sh | sudo bash -s -- --domain cake.example.com
```

Du brauchst dafür einen frisch aufgesetzten Linux-Server mit Docker und eine Domain, die auf ihn zeigt; ersetze `cake.example.com` durch deine Domain. [Installation](./docs/install/) führt durch den Production- und den Staging-Channel, [Voraussetzungen](./docs/requirements/) listet, was der Server mitbringen muss, und [Erste Schritte](./docs/first-steps/) gehen von der Anmeldung bis zur ersten Unterhaltung.

## Quellcode und Lizenz

MIT. Copyright 2026 Luke Hohlin (tctcl). Code, Issues und Release Notes liegen auf [GitHub](https://github.com/Tctcl/cake-harness), die Dokumentation beginnt bei der [Übersicht](./docs/).
