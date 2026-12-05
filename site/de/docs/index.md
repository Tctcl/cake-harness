---
title: Cake-Dokumentation
description: Installation, Betrieb und Nutzung von Cake, dem selbst gehosteten Agent-Harness auf Basis von Pi.
sidebar:
  order: 1
  label: Übersicht
---

Cake ist ein Agent-Harness auf Basis von [Pi](https://pi.dev). Es ergänzt eine Weboberfläche, Projekte, Environments, die jeweils in einem isolierten Docker-Container laufen, und Agent-Profile. Pi hat ein Agent-Profil; in Cake definierst du eigene, darunter einen Agent, der nur lesend plant und sich wie der Plan-Modus verhält.

Eine Installation läuft auf deinem Linux-Server, hinter deiner Domain und einem Let's-Encrypt-Zertifikat. Die Weboberfläche funktioniert auf dem Handy wie auf dem Desktop. Eine gehostete Control Plane gibt es nicht, und du legst kein Konto bei einem Anbieter an.

:::note[Frühe Software]
Cake wird aktiv entwickelt. APIs und Oberflächen können sich ändern. Wenn du eine stabile Installation willst, folge einem veröffentlichten Release statt `staging`.
:::

## Was heute funktioniert

- **Installation und Upgrade mit einem Skript.** Docker Compose betreibt Cake, Postgres, Traefik, einen Secrets-Store und eng begrenzte Docker-Socket-Proxies. Production-Installationen pinnen ein Release, Staging folgt `main`.
- **Anmeldung und Kontoschutz.** Anmeldung per Passwort, eine Anmelde-Drosselung pro Adresse, Cookie-Sessions und optionale Zwei-Faktor-Authentifizierung per TOTP. Cake ist auf einen Benutzer ausgelegt: ein Owner-Konto, keine Rollen zum Einrichten.
- **Projekte und Environments.** Ein Projekt ist der Rahmen, in dem Unterhaltungen und Agent-Profile liegen. Ein Container ist ein eigenes Environment — ein Arbeitsordner, ein Image und ein Terminal —, das ein Projekt oder eine einzelne Unterhaltung nennt und das du unter **Settings → Environments** verwaltest. Die Isolation hält Dateien und Tools auseinander, und kein Container braucht einen veröffentlichten Port.
- **Agent-Profile.** Für jedes Profil legst du Modell, Thinking-Level, System-Prompt, Instructions und Tool-Grants fest. **Build**, **Plan** und **Explore** werden einmal pro Installation angelegt, und jedas Projekt sieht sie.
- **Steuerung pro Unterhaltung.** Wechsle Modell oder Thinking-Level schnell, ohne das Agent-Profil zu bearbeiten.
- **Sichtbarer, dauerhafter Chat.** pi-durable legt Unterhaltungen in Postgres ab. Die Oberfläche streamt Thinking, Tool-Aufrufe innerhalb des Turns und Compaction-Zeilen; Unterhaltungen überstehen Neustarts der Dienste.
- **Provider-Konten.** Füge einen Key oder eine Anmeldung für jeden von `pi-ai` unterstützten Provider hinzu; die Modelle aller Konten landen in einer Liste für die ganze Installation, und die Route jedes Modells entscheidet, welches Konto zahlt. Secrets sind at rest verschlüsselt.
- **Echte Tool-Grants.** Die Registry wird beim Start synchronisiert. Jeder Agent bekommt alle Tools, die dort laufen können, wo die Unterhaltung läuft, oder genau die Grants, die du in seinem Profil auswählst. Agents in einem Environment führen `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `git` und den Rest über einen pi-env-Daemon in dessen Container aus.
- **Sub Agents und eine Todo-Liste.** Ein Agent gibt eine Aufgabe an einen Sub Agent weiter; im Modus `verify` bekommt der Sub Agent nur Tools zum Nachsehen. Jede Unterhaltung hat eine Aufgabenliste, und ein Item wird erst `done`, wenn das Harness seine Checks im Container ausgeführt hat.
- **Snapshots.** Jeder Turn, der Dateien geändert hat, ist ein Commit in einem Shadow-Git-Store im Container des Environments, und jeder davon lässt sich zurückholen, ganz oder nach Pfad.
- **Artefakte und Freigaben.** Ein Agent sendet eine Datei mit `artifact_send`; der Chat zeichnet eine Karte mit Vorschau und Download. Ein Artefakt, eine ganze Unterhaltung oder ausgewählte Nachrichten daraus lassen sich als Link teilen, der sich ohne Konto öffnen lässt, und in den Einstellungen widerrufen.

Eine Unterhaltung ohne Environment ist bewusst anders: sie bekommt nur Tools ohne Umgebung und keine Shell- oder Datei-Tools, während ein genanntes Environment Skills, MCP-Server und Benutzer-Terminals bedient.

## Was noch nicht angebunden ist

- MCP-Server und Skills erreichen noch keine Runs. Das ist geplant.
- Ein Owner-Konto pro Installation. Eine Mehrbenutzer-Betriebsart und eine Admin-Seite gibt es nicht.

## Wie es weitergeht

1. [Voraussetzungen](./requirements/) beschreibt Host, DNS und Ports.
2. [Installation](./install/) installiert eine Production- oder Staging-Instanz.
3. [Erste Schritte](./first-steps/) führen von der Anmeldung bis zur ersten Unterhaltung.
4. [Mit Cake arbeiten](./projects/) erklärt Projekte, Profile, Chat und Tools.
5. [Architektur](./architecture/) beschreibt Dienste, Netze, Images und den Zustand auf der Platte.

Der Quellcode und die Release Notes liegen auf [GitHub](https://github.com/Tctcl/cake-harness). Die Staging-App des Projekts läuft unter [cake.tctcl.de](https://cake.tctcl.de).
