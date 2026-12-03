---
title: Erste Schritte
description: Anmelden, einen Provider-Key hinzufügen, einen Workspace einrichten und die erste Unterhaltung in Cake starten.
sidebar:
  order: 4
  label: Erste Schritte
---

Öffne nach der Installation die HTTPS-URL deiner Domain. Bewahre die generierten Zugangsdaten des Owners in einem Passwort-Manager auf und lösche `/var/lib/cake-harness/first-run-credentials` vom Server.

## 1. Anmelden

Melde dich mit Benutzername und Passwort des Owners an, die der Installer angelegt hat. Cake ist auf einen Benutzer ausgelegt: Der Installer aktiviert die Anmeldung per Passwort für diesen Owner, weitere Konten gibt es noch nicht.

Für einen zweiten Faktor öffnest du **Settings → Account**, richtest einen Authenticator mit der angezeigten TOTP-URI ein und bestätigst einen Code. Die Zwei-Faktor-Authentifizierung ist erst nach dieser Bestätigung aktiv.

## 2. Einen Provider-Key hinzufügen

Öffne **Settings → Credentials** und füge einen **Provider-Key** hinzu. Cake bietet jeden Provider an, den `pi-ai` mitbringt — Anthropic, OpenAI, Google, OpenRouter, Bedrock, OpenCode und weitere — und prüft den Key gegen seinen Provider, bevor es ihn speichert, und lädt danach die Modelle, die er anbietet. Ein abgelehnter Key und ein Key ohne Abdeckung werden abgelehnt statt gespeichert; wo ein Provider keinen Lesezugriff bietet, der einen Key beweisen kann, wird er ungeprüft gespeichert und sagt das auch. Welche Einstellungen manche Provider brauchen, steht unter [Provider](../providers/).

Akzeptierte Keys werden verschlüsselt, bevor sie in die Datenbank gelangen. Ein hier hinzugefügter Key steht nicht automatisch jedem neuen Workspace zur Verfügung; du verknüpfst ihn im nächsten Schritt ausdrücklich.

## 3. Einen Workspace anlegen

Nutze **New workspace…** in der Seitenleiste. Cake legt den Workspace, seinen Container-Eintrag und zwei Agents an: **Build** (alle Tools) und **Plan** (rein lesend).

Der mitgelieferte Workspace **General** ist anders. Sein Container ist für Skills, MCP-Server und Benutzer-Terminals reserviert; sein Agent hat nur Tools ohne Umgebung und keine Shell- oder Datei-Tools. Für projektbezogenes Lesen, Ändern oder Shell-Befehle durch den Agent nimmst du einen anderen Workspace.

## 4. Provider und Modelle freigeben

Öffne den Tab **Providers** des Workspace:

1. Verknüpfe unter **Keys** jeden Provider-Key, den dieser Workspace ausgeben darf.
2. Erlaube unter **Models** die Modelle, die seine Agents nutzen dürfen, oder wähle **Allow every model**.

Nutzbar sind die Modelle, die die verknüpften Keys anbieten, eingeschränkt durch die Modell-Allow-List des Workspace. Wenn du einen Key entfernst, wird einem Agent, der ihn ausdrücklich verwendet hat, nicht stillschweigend ein anderer Key untergeschoben.

## 5. Tools der Agents prüfen

Ein neuer Workspace startet mit **Build**, einem Standard-Agent, dem alle Tools erlaubt sind, und **Plan**, der genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` und `todo_update` hat. Der Tool-Katalog wird beim Start automatisch synchronisiert.

Öffne **Agents**, um die Tools eines Profils zu ändern. Lass **All tools available here** für einen normalen Coding-Agent eingeschaltet oder schalte es aus und wähle nur die Tools, die das Profil nutzen soll. Eine Tool-Obergrenze im Workspace musst du vorher nicht konfigurieren.

Das [Beispiel für einen Plan-Agent](../agents/#beispiel-ein-plan-agent) erklärt die rein lesenden Grants und enthält Anweisungen zum Planen.

## 6. Einen Agent einrichten

Im Tab **Agents** des Workspace legst du fest:

- ein Modell und den Provider-Key, der es bezahlt;
- ein Thinking-Level (`off`, `low`, `medium`, `high`, `xhigh` oder `max`);
- einen System-Prompt und dauerhafte Instructions;
- die Tool-Grants des Agent.

Cake lehnt einen Key ab, der nicht mit dem Workspace verknüpft ist, ebenso ein unbekanntes Modell oder eines außerhalb der Allow-List des Workspace, statt ein Profil zu speichern, das nicht laufen kann.

## 7. Eine Unterhaltung starten

Wähle **+** neben dem Workspace. Wenn mehr als ein Agent verfügbar ist, wählst du, welches Profil antworten soll. Enter schickt eine Nachricht ab, Shift+Enter fügt einen Zeilenumbruch ein.

Während die Antwort streamt, zeigt das Transcript Thinking, Tool-Aufrufe mit Ergebnissen innerhalb des Turns und Compaction-Zeilen. Mit den Steuerelementen der Unterhaltung wechselst du für diesen Chat Modell, Thinking-Level oder Provider-Key, ohne das zugrunde liegende Profil zu ändern.

Unterhaltungen werden mit pi-durable in Postgres gespeichert. Ein Neuladen der Seite oder ein Neustart des Dienstes verwirft sie nicht.

## 8. Ein Terminal öffnen

Das Terminal des Workspace ist ein echtes PTY in seinem Container. Wenn du eine Terminal-Ansicht schließt, läuft ein laufender Build weiter; beim erneuten Verbinden wird der aufbewahrte Scrollback erneut ausgegeben. Pro Terminal-Session kann sich ein Client verbinden.

Standard sind acht Sessions pro Workspace-Container, 256 KiB erneut ausgegebener Scrollback pro Session und das Aufräumen nach 30 Minuten ohne Client. Ein Neustart des Backends beendet Terminal-Sessions, auch wenn Chat-Unterhaltungen dauerhaft bleiben. Der Tab **Environment** von General kann ebenfalls sein Container-Terminal öffnen.
