---
title: Cake
description: Eine selbst gehostete Weboberfläche für Coding-Agents auf Basis von Pi, in der jeder Workspace in einem eigenen Docker-Container läuft und mehrere Agent-Profile enthält.
---

Cake ist eine Weboberfläche für Coding-Agents auf Basis von [Pi](https://pi.dev) von Earendil.
Pi gibt dir einen Agent im Terminal. Cake bringt ihn in den Browser, gibt jeder Aufgabe ihren
eigenen Docker-Container, und ein Workspace kann mehrere Agent-Profile mit eigenem Modell, Key,
Prompt und eigenen Tools halten.

<!-- screenshot pending (../assets/landing-chat.png): Eine Cake-Unterhaltung mitten im Turn in einem Workspace mit Container, daneben das Todo-Panel -->

Der Container ist die Grenze: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` und `git`
laufen darin über einen pi-env-Daemon, ohne veröffentlichten Port pro Tool, und derselbe
Container bedient ein Browser-Terminal und einen SSH-Port für VS Code. Die Unterhaltung liegt
in Postgres, nicht im Container — ein Neustart nimmt das Transcript also nicht mit.

## Was du bekommst

- Einen Chat, der den Turn streamt: Thinking, jeden Tool-Aufruf mit Ergebnis, die Kontext-Zeilen,
  die das Modell bekommen hat, und Compaction-Zeilen. Du kannst einen Run stoppen oder ihn
  mitten in der Arbeit mit einer Nachricht in eine andere Richtung schicken.
- Agent-Profile pro Workspace. **Build** startet mit allen Tools, **Plan** mit den rein lesenden.
  Jedes Profil setzt Modell, Provider-Key, Thinking-Level, Prompt-Append, Instructions und
  Tool-Grants selbst.
- Sub Agents, an die ein Agent delegiert. Aufrufe in einer Runde laufen parallel, und der Modus
  `verify` gibt dem Sub Agent nur Tools zum Nachsehen: kein `write`, kein `edit`, keine Shell, kein
  Restore eines Snapshots.
- Eine Todo-Liste pro Unterhaltung. Der Agent schreibt sie, und ein Item wird erst `done`, wenn
  das Harness seine Checks im Container ausgeführt hat: Exit-Code, Ausgabe enthält, oder ein
  Regex.
- Einen Snapshot nach jedem Turn, der Dateien geändert hat. Du kannst den ganzen Tree
  zurückholen oder einzelne Pfade; vorher wird ein Undo-Punkt gespeichert.
- Provider-Keys werden beim Provider geprüft, vor dem Speichern verschlüsselt und nie
  zurückgegeben. Deployment-Secrets liegen in CipherGate. Anmeldung per Passwort mit optionalem
  TOTP. Eine Installation startet im Single-User-Modus; schaltest du ihn
  ab, bekommst du Accounts mit Rollen und Permissions.

<!-- screenshot pending (../assets/todos-gate.png): Das Todo-Panel mit einem Item in Arbeit und seinem aufgeklappten, fehlgeschlagenen Check -->

## Was noch nicht geht

- MCP-Server und Skills lassen sich speichern und gewähren, aber kein Run nutzt sie.
- Es gibt keine Websuche. `web_fetch` ruft eine URL ab, die du schon kennst.

Cake ist vor 1.0, seine Oberflächen und APIs ändern sich zwischen Minor-Releases. Wenn du eine
Installation willst, die stillhält, folge einem veröffentlichten Release statt dem
`staging`-Channel.

## Installation

Ein Linux-Server auf `amd64` mit Docker 27+, Compose v2, 2 vCPU, 4 GB RAM, 20 GB Disk und einem
Hostnamen, der darauf zeigt. Dann:

```bash
curl -fsSL https://github.com/Tctcl/cake-harness/releases/latest/download/install.sh -o install.sh
less install.sh
sudo bash install.sh --with-proxy --domain cake.example.com --acme-email du@example.com
sudo cat /var/lib/cake-harness/first-run-credentials
```

Ersetze `cake.example.com` und die Mailadresse durch deine. [Installation](./docs/install/)
führt durch beide Channels, [Voraussetzungen](./docs/requirements/) listet, was der Host
mitbringen muss, und [Erste Schritte](./docs/first-steps/) gehen von der Anmeldung bis zur
ersten Unterhaltung. Auf einem Server, der schon Coolify laufen hat, ist derselbe Stack eine
einzige Docker-Compose-Ressource.

Beide Wege geben Cake den Docker-Socket, und das ist Root auf dem Host. Nimm eine Maschine, die
du verlieren kannst.

## Wie es zusammenhängt

```text
browser ──── HTTP/WS ────► Cake-App (Fastify liefert API und React-SPA, ein Origin)
                             ├── Postgres: pi-durable-Unterhaltungen, Todos, Cakes Tabellen
                             ├── CipherGate: Secrets der Installation, in einem internen Netz
                             └── Socket-Proxy ──► Workspace-Container
                                                    └── pi-env-Daemon: Datei-/Shell-Tools, Terminals
```

Ein Compose-Projekt pro Installation, eine Domain, ein Postgres. Die Workspace-Container legt
das Backend über einen Socket-Proxy selbst an; sie hängen in einem Netz mit der App und sonst
nichts — keine Datenbank, kein Secrets-Store, kein Docker-Socket. Keine gehostete Control
Plane, kein Vendor-Account.

## Wo du weiterliest

[Workspaces](./docs/workspaces/) erklärt Container, Terminal und persistente Tooling-Pakete.
[Agents](./docs/agents/) beschreibt Profile, das Plan-Beispiel und Sub Agents. [Chat](./docs/chat/)
ist das Transcript, die Panels und das, was einen Neustart übersteht. [Tools](./docs/tools/) sagt,
welches Tool wo läuft. [Architecture](./docs/architecture/) zeigt Services, Netze und den Stand
auf der Platte.

Code, Issues und Release Notes liegen auf [GitHub](https://github.com/Tctcl/cake-harness). MIT,
Copyright 2026 Luke Hohlin (tctcl).
