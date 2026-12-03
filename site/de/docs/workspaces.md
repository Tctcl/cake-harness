---
title: Workspaces
description: Cake-Workspaces, ihre isolierten Container, Provider-Zugänge und Browser-Terminals verstehen.
sidebar:
  order: 5
  label: Workspaces
---

Ein Workspace ist die Grenze um eine Aufgabe. Er bündelt Unterhaltungen und Agent-Profile, entscheidet, welche Provider-Keys und Modelle verwendet werden dürfen, und stellt den Container bereit, in dem Coding-Tools laufen.

## General und Workspaces mit Container

| | General | Ein Workspace, den du anlegst |
| --- | --- | --- |
| Container | Einer für Skills, MCP-Server und Benutzerzugang | Ein Docker-Container, der dem Workspace gehört |
| Datei- und Shell-Tools | Für den Agent nicht verfügbar | Laufen über pi-env im Container |
| Tools ohne Umgebung | `web_fetch`, `codemode`, `ask_user` | Verfügbar, wenn sie gewährt sind |
| Browser-Terminal | PTY im Container von General | PTY im Workspace-Container |
| Provider-Einrichtung | Kann den gespeicherten Provider-Zugang des Owners nutzen | Keys verknüpfen und Modelle ausdrücklich erlauben |
| Erste Agents | **General**, alle Tools erlaubt (nur Tools ohne Umgebung) | **Build**, alle Tools erlaubt; **Plan** mit den rein lesenden Tools |

`web_fetch` ruft öffentliche HTTP(S)-Ressourcen ab und lehnt private Adressen ab; `web_search` sucht im Web über das in den Settings gewählte Backend. Beides macht General nicht zu einer Shell auf dem Host.

## Ein Workspace-Container

Außerhalb von General laufen `read`, `write`, `edit` und `bash` über einen pi-env-Daemon im Docker-Container des jeweiligen Workspace. Der Container von General ist für Skills, MCP-Server und Benutzer-Terminals reserviert; sein Agent hat keine Shell- und Datei-Tools. Es werden keine Host-Ports pro Tool oder pro Workspace geöffnet. Das Agent-Harness bittet den Daemon, die Operation auszuführen; Tools laufen nicht stillschweigend im Backend-Prozess.

Der Container tritt dem Docker-Netz `cake-workspaces` bei. Dort erreicht er die Cake-App, nicht aber die Netze von Datenbank, Docker-API oder Secrets. So bleiben diese Dienste außerhalb der normalen Netzreichweite des Workspace.

Das Workspace-Image kommt aus `WORKSPACE_IMAGE`. Eine Production-Installation setzt es auf das veröffentlichte Image `ghcr.io/tctcl/cake-harness/workspace` in derselben Version wie die App.

Der Tab **Environment** meldet, ob der Container läuft, gestoppt oder nicht vorhanden ist, startet, stoppt und startet ihn neu, misst CPU-, Speicher-, Netzwerk- und Plattenlast, öffnet sein Terminal und liefert die SSH-Konfiguration, einen VS-Code-Remote-SSH-Link sowie eine laufend aktualisierte Liste der lauschenden Development-Ports. SSH nutzt einen festen Host-Port, der der Umgebung zugewiesen ist. Die öffentlichen Keys des Owners werden in den Container geschrieben, wenn er startet und wenn Keys hinzugefügt oder entfernt werden.

## Dauerhaft installierte Tools

Das Image enthält pnpm (über Corepack), GitHub CLI, ripgrep, jq, unzip und eine C/C++-Toolchain. Das globale npm-Präfix des Development-Benutzers ist `/home/dev/.local`, deshalb funktioniert `npm install --global <package>` ohne sudo und übersteht das Neuanlegen des Containers. Das ganze Verzeichnis `/home/dev` ist ein benanntes Volume, inklusive des VS-Code-Servers und der Caches der Paketmanager; das Root-Dateisystem des Containers ist nicht persistent.

Unter **Environment → Tooling** fügst du apt- und npm-Pakete hinzu oder entfernst sie. Wähle eine genaue Paketversion oder lass `latest` stehen, speichere und starte neu. apt-Pakete werden bei jedem Boot gemeinsam installiert, weil sie auf dem Root-Dateisystem liegen. Globale npm-Pakete werden nur installiert, wenn sie fehlen, weil ihre Dateien im Home-Volume bleiben. Ein fehlgeschlagenes Paket verhindert weder die anderen Pakete noch den Start von SSH; die Tabelle zeigt den zuletzt gemeldeten Zustand installiert, fehlgeschlagen oder fehlend sowie den Fehlertext.

Für den Zugang zu GitHub fügst du unter **Settings → Credentials** einen **GitHub token** hinzu. Name und E-Mail für Commits setzt du unter **Settings → Account → Git identity**. Beim nächsten Start des Containers schreibt Cake die Git-Identität, den GitHub-Credential-Helper und die Authentifizierung der GitHub CLI für `gh` und HTTPS-Operationen von Git. Die Credentials-API gibt Secrets nie zurück.

Die Einrichtung und das Port-Forwarding stehen unter [Mit SSH und VS Code verbinden](../connect-with-ssh-and-vscode/).

## Tools gehören zum jeweiligen Agent

Der Tool-Katalog wird beim Start automatisch aus der Harness-Registry synchronisiert. Im Tab **Agents** des Workspace aktiviert jedes Profil entweder **All tools available here** oder wählt genau die Tools, die es nutzen darf. Eine eigene Tool-Obergrenze im Workspace gibt es nicht.

Jeder neue Workspace startet mit:

- **Build**, dem Standard-Agent, mit allen verfügbaren Tools;
- **Plan**, einem rein lesenden Agent, der genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` und `todo_update` erhält.

Du kannst diese Profile umbenennen und neu konfigurieren oder weitere hinzufügen, etwa einen Agent **Review**, der nur `read` hat. Tools, die einen Container brauchen, sind in General als nicht verfügbar markiert. Die Felder eines Profils und die Anweisungen zum Planen stehen unter [Agents](../agents/).

## Provider und Modelle

Der Tab **Providers** verknüpft gespeicherte [Provider](../providers/)-Keys mit dem Workspace und führt eine Allow-List für Modelle — Modell-IDs nennen den Provider, der sie anbietet, damit zwei Provider mit gleichnamigem Modell auseinanderbleiben. Modell- und Key-Wahl der Agents müssen dazu passen, und ein Key muss zum Provider des Modells gehören, das er bezahlt. **Refresh from providers** liest den Katalog neu ein. Ein neuer Workspace startet leer, statt standardmäßig alle Credentials zu erben.

Der Provider-Key bleibt ein gespeichertes Credential; beim Verknüpfen wird sein Klartext nicht in die Konfiguration des Workspace kopiert. Gespeicherte Provider-Keys sind mit dem Secret-Box-Key der Installation verschlüsselt.

## Lebenszyklus eines Terminals

Ein Browser-Terminal verbindet sich mit `docker exec` und einem TTY in den Workspace-Container. Es nutzt die Shell und den Benutzer des Containers, nicht eine Shell auf dem Host.

- Pro Terminal-Session kann sich ein Client verbinden; für einen weiteren Tab öffnest du eine weitere Session.
- Beim erneuten Verbinden wird der konfigurierte Scrollback erneut ausgegeben.
- Wenn du eine Ansicht schließt, läuft der Prozess weiter, bis die Session aufgeräumt wird oder das Backend neu startet.
- Der Standard-Idle-Timeout liegt bei 30 Minuten, das Standardmaximum bei acht Sessions pro Container.

Terminal-Sessions liegen im Speicher und überstehen einen Neustart des Backends nicht. Der dauerhafte Chat-Verlauf ist davon getrennt und bleibt in Postgres.
