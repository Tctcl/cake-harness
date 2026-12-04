---
title: Mit SSH und VS Code verbinden
description: SSH-Zugang zu einem Cake-Environment einrichten und es mit VS Code Remote-SSH öffnen.
sidebar:
  order: 7
  label: Mit SSH und VS Code verbinden
---

Cake gibt jedem Environment-Container einen festen SSH-Port und eine dauerhafte Host-Identität. SSH nutzt ausschließlich Public-Key-Authentifizierung. Dein privater Key bleibt auf deinem Rechner, Cake speichert nur öffentliche Keys.

## 1. Einen SSH-Key hinzufügen

Öffne **Settings → SSH**. Lade einen vorhandenen öffentlichen OpenSSH-Key hoch oder wähle **Generate a key**. Cake zeigt einen generierten privaten Key einmal an und bietet einen Download namens `cake_ed25519` an; speichere ihn in `~/.ssh` und behandle ihn vertraulich. Cake behält generierte private Keys nicht.

Die öffentlichen Keys des Owners sind in jedem Environment-Container autorisiert. Neue Keys landen sofort in laufenden Containern, gestoppte Container bekommen sie beim nächsten Start. Entfernst du einen Key, wird er in laufenden Containern widerrufen.

## 2. Die SSH-Konfiguration ergänzen

Öffne **Settings → Environments**, wähle das Environment und kopiere den SSH-Konfigurationsblock in `~/.ssh/config`. Der Block enthält den eindeutigen Alias `cake-<slug>` dieses Environments, den öffentlichen Host, den zugewiesenen Port, den Benutzer und das Identitätsfile. Ändere das Feld **Identity file path**, wenn du lokal einen anderen Dateinamen nutzt; Cake merkt sich den Pfad in diesem Browser.

Du kannst die Verbindung in einem Terminal mit dem angezeigten Befehl `ssh cake-<slug>` testen. Bei der ersten Verbindung wirst du eventuell gefragt, ob du dem Host-Key des Containers vertraust.

## 3. In VS Code öffnen

Installiere die Erweiterung **Remote - SSH** von Microsoft und wähle dann **Open in VS Code** auf der Seite des Environments. VS Code verbindet sich mit dem Ordner, in dem dieses Environment arbeitet (`/home/dev/workspace`, wenn es nicht mit einem anderen angelegt wurde). Das Home des Environments und die SSH-Host-Keys überstehen das Neuanlegen des Containers. Das schließt `~/.vscode-server` ein: Startest du den Container neu oder legst ihn neu an, wird dasselbe Home-Volume wieder eingebunden. Löschst du das Environment, wird auch dieses Volume gelöscht, und das Aufräumen von Volumes auf dem Host liegt außerhalb dessen, was Cake steuert.

Der Container bringt pnpm, GitHub CLI, ripgrep, jq, unzip und Build-Tools bereits mit. Zusätzliche apt- und npm-Pakete wählst du unter **Settings → Environments → Tooling**; sie werden beim nächsten Start angewendet. Globale npm-Installationen funktionieren auch direkt als `dev` ohne sudo und landen im persistenten Home-Verzeichnis.

Die Seite des Environments listet lauschende TCP-Ports. Für ein manuelles Forwarding nutzt du den angezeigten Befehl `ssh -N -L <port>:localhost:<port> cake-<slug>`. VS Code erkennt Development-Server-Ports und leitet sie automatisch weiter.

## Firewall des Servers

Der Standardbereich für SSH ist `22000-22999/tcp`. Der Installer setzt `CAKE_SSH_HOST` standardmäßig auf die `DOMAIN` der Installation; richte DNS ein und öffne den gesamten Portbereich auf diesem Host. `CAKE_SSH_PORT_RANGE` lässt sich verkleinern oder ändern, aber der gesamte konfigurierte Bereich muss von SSH-Clients erreichbar sein. Die Ports der Development-Server werden selbst nie auf dem Host veröffentlicht.
