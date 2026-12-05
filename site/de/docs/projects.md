---
title: Workspaces
description: Cake-Workspaces, die Environments, in denen Unterhaltungen laufen, Provider-Konten und Browser-Terminals verstehen.
sidebar:
  order: 5
  label: Workspaces
---

Ein Workspace ist die Grenze um eine Aufgabe. Er bündelt Unterhaltungen und Agent-Profile, führt ein eigenes Ausgabenlimit und nennt die Projekte, unter denen eine Unterhaltung laufen kann. Ein Ort zum Laufen gehört nicht dazu: das ist ein Environment, das ein Projekt oder eine Unterhaltung nennt.

## Workspaces, Environments und das eingebaute General

| | General | Ein Workspace, den du anlegst |
| --- | --- | --- |
| Container | Ein eigenes Environment für Skills, MCP-Server und Benutzerzugang | Keines eigenes; eine Unterhaltung läuft in dem Environment, das ihr Projekt (oder sie selbst) nennt |
| Datei- und Shell-Tools | Für den Agent nicht verfügbar | Laufen über pi-env in diesem Environment |
| Tools ohne Umgebung | `web_fetch`, `web_search`, `codemode`, `ask_user` | Verfügbar, wenn sie gewährt sind |
| Browser-Terminal | PTY im Environment von General | PTY in dem Environment, in dem eine Unterhaltung läuft |
| Provider-Einrichtung | Installationsweit: jedes Konto und jedes Modell ist auch hier verfügbar | Installationsweit: Konten und Modelle sind nicht pro Workspace |
| Agents | **General**, alle Tools erlaubt (nur Tools ohne Umgebung), plus die globalen Profile | Die globalen **Build**, **Plan** und **Explore**, plus jedes in diesem Workspace angelegte Profil |

`web_fetch` ruft öffentliche HTTP(S)-Ressourcen ab und lehnt private Adressen ab; `web_search` sucht im Web über das in den Settings gewählte Backend. Beides macht General nicht zu einer Shell auf dem Host.

## Der Container eines Environments

Außerhalb von General laufen `read`, `write`, `edit` und `bash` über einen pi-env-Daemon im Docker-Container des Environments. Das Environment von General ist für Skills, MCP-Server und Benutzer-Terminals reserviert; sein Agent hat keine Shell- und Datei-Tools. Es werden keine Host-Ports pro Tool oder pro Environment geöffnet. Das Agent-Harness bittet den Daemon, die Operation auszuführen; Tools laufen nicht stillschweigend im Backend-Prozess.

Der Container tritt dem Docker-Netz `cake-workspaces` bei. Dort erreicht er die Cake-App, nicht aber die Netze von Datenbank, Docker-API oder Secrets. So bleiben diese Dienste außerhalb der normalen Netzreichweite des Workspace.

Das Workspace-Image kommt aus `WORKSPACE_IMAGE`. Eine Production-Installation setzt es auf das veröffentlichte Image `ghcr.io/tctcl/cake-harness/workspace` in derselben Version wie die App. Jedes Environment merkt sich das Image, mit dem es angelegt wurde, und den Ordner, in dem es arbeitet.

**Settings → Environments** listet jedes Environment mit Art, Ordner, den Projekten, die es nennen, und dem Zustand seines Containers. Die Seite eines Environments meldet, ob der Container läuft, gestoppt oder nicht vorhanden ist, startet, stoppt und startet ihn neu, misst CPU-, Speicher-, Netzwerk- und Plattenlast, öffnet sein Terminal und liefert die SSH-Konfiguration, einen VS-Code-Remote-SSH-Link sowie eine laufend aktualisierte Liste der lauschenden Development-Ports. SSH nutzt einen festen Host-Port, der dem Environment zugewiesen ist. Die öffentlichen Keys des Owners werden in den Container geschrieben, wenn er startet und wenn Keys hinzugefügt oder entfernt werden.

## Dauerhaft installierte Tools

Das Image enthält pnpm (über Corepack), GitHub CLI, ripgrep, jq, unzip und eine C/C++-Toolchain. Das globale npm-Präfix des Development-Benutzers ist `/home/dev/.local`, deshalb funktioniert `npm install --global <package>` ohne sudo und übersteht das Neuanlegen des Containers. Das ganze Verzeichnis `/home/dev` ist ein benanntes Volume, inklusive des VS-Code-Servers und der Caches der Paketmanager; das Root-Dateisystem des Containers ist nicht persistent.

Unter **Settings → Environments → Tooling** fügst du apt- und npm-Pakete hinzu oder entfernst sie. Wähle eine genaue Paketversion oder lass `latest` stehen, speichere und starte neu. apt-Pakete werden bei jedem Boot gemeinsam installiert, weil sie auf dem Root-Dateisystem liegen. Globale npm-Pakete werden nur installiert, wenn sie fehlen, weil ihre Dateien im Home-Volume bleiben. Ein fehlgeschlagenes Paket verhindert weder die anderen Pakete noch den Start von SSH; die Tabelle zeigt den zuletzt gemeldeten Zustand installiert, fehlgeschlagen oder fehlend sowie den Fehlertext.

Für den Zugang zu GitHub fügst du unter **Settings → Keys** einen **GitHub token** hinzu. Name und E-Mail für Commits setzt du unter **Settings → Account → Git identity**. Beim nächsten Start des Containers schreibt Cake die Git-Identität, den GitHub-Credential-Helper und die Authentifizierung der GitHub CLI für `gh` und HTTPS-Operationen von Git. Die API gibt Secrets nie zurück.

Die Einrichtung und das Port-Forwarding stehen unter [Mit SSH und VS Code verbinden](../connect-with-ssh-and-vscode/).

## Tools gehören zum jeweiligen Agent

Der Tool-Katalog wird beim Start automatisch aus der Harness-Registry synchronisiert. Im Tab **Agents** des Workspace aktiviert jedes Profil entweder **All tools available here** oder wählt genau die Tools, die es nutzen darf. Eine eigene Tool-Obergrenze im Workspace gibt es nicht.

Jeder neue Workspace startet nicht mit einem eigenen Paar:

- **Build** ist das globale Standard-Profil mit allen verfügbaren Tools;
- **Plan** ist ein rein lesendes Profil mit genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add` und `project_link`;
- **Explore** ist ein Sub Agent mit rein lesenden Grants, den jeder Agent aufrufen kann, ohne vorher einen Sub Agent anzulegen.

Diese drei werden einmal pro Installation angelegt, und jeder Workspace sieht sie. Du kannst die eigenen Profile eines Workspace umbenennen und neu konfigurieren oder weitere hinzufügen, etwa einen Agent **Review**, der nur `read` hat. Globale Profile bearbeitest du unter **Settings → Agents & prompts**; der Tab des Workspace listet sie nur lesend und nennt die Grants, die dieser Workspace nicht verknüpft. Tools, die einen Container brauchen, sind dort als nicht verfügbar markiert, wo die Unterhaltung nirgends läuft. Die Felder eines Profils und die Anweisungen zum Planen stehen unter [Agents](../agents/).

## Was ein Projekt ausblendet

Ein Projekt ist eine Linse auf den geteilten Katalog, keine Kopie davon. Seine Seite hat die Tabs **Overview**, **Agents**, **Skills**, **MCP** und **Settings**; die drei Katalog-Tabs listen die geteilten Einträge mit einem Schalter, sodass ein Projekt mit allem beginnt und ausblenden kann, was es nicht braucht. Einen Übernahmeschritt gibt es nicht: ein ausgeblendeter Eintrag ist ein Ausschluss, und ein Klick holt ihn zurück. Ein Projekt verengt nie einen Tool-Grant — es entscheidet nur, ob ein Skill oder ein Server dort überhaupt angeboten wird.

Ein Projekt kann außerdem eigene Einträge besitzen. **New agent** im Tab Agents legt ein Profil unter dem Projekt an, das der geteilte Profil-Editor verwaltet; dasselbe gilt für einen Skill oder einen MCP-Server, den du dort erstellst, und `Use auth` wählt, welche Auth-Methode eines geteilten Servers die Unterhaltungen dieses Projekts nutzen. Einem Agent, dem ein später ausgeblendeter Skill oder Server gewährt wurde, bleibt der Grant erhalten; ihm wird der Eintrag als nicht verfügbar gemeldet, statt ihn zu verlieren — das Zurückholen stellt ihn ohne Schreibzugriff wieder her.

Eine Unterhaltung, die unter keinem Projekt läuft, sieht die geteilten Einträge und sonst nichts.

## Modelle und das Workspace-Budget

Welches Konto einen Aufruf bezahlt, ist keine Einstellung des Workspace. Konten und ihre Modelle gelten für die ganze Installation: eine Modellliste wird von allen verbundenen Konten bedient, und die Route jedes Modells entscheidet, welches davon zahlt. Ein Agent nennt ein Modell aus dieser Liste. Die Seite ist **Settings → Providers** — ein Tab **Accounts** und einer **Models**. Ein Workspace führt weiterhin sein eigenes Ausgabenlimit.

Secrets sind mit dem Secret-Box-Key der Installation verschlüsselt, und die API gibt sie nie zurück — egal, ob das Konto ein eingefügter Key oder eine Anmeldung ist.

## Lebenszyklus eines Terminals

Ein Browser-Terminal verbindet sich mit `docker exec` und einem TTY in den Container eines Environments. Es nutzt die Shell und den Benutzer des Containers, nicht eine Shell auf dem Host. **Settings → Environments** öffnet eines für jedes Environment; das Terminal-Panel einer Unterhaltung öffnet das, in dem sie läuft.

- Pro Terminal-Session kann sich ein Client verbinden; für einen weiteren Tab öffnest du eine weitere Session.
- Beim erneuten Verbinden wird der konfigurierte Scrollback erneut ausgegeben.
- Wenn du eine Ansicht schließt, läuft der Prozess weiter, bis die Session aufgeräumt wird oder das Backend neu startet.
- Der Standard-Idle-Timeout liegt bei 30 Minuten, das Standardmaximum bei acht Sessions pro Container.

Terminal-Sessions liegen im Speicher und überstehen einen Neustart des Backends nicht. Der dauerhafte Chat-Verlauf ist davon getrennt und bleibt in Postgres.
