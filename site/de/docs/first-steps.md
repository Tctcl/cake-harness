---
title: Erste Schritte
description: Anmelden, ein Provider-Konto hinzufügen, einen Projekt und ein Environment anlegen und die erste Unterhaltung in Cake starten.
sidebar:
  order: 4
  label: Erste Schritte
---

Öffne nach der Installation die HTTPS-URL deiner Domain. Bewahre die generierten Zugangsdaten des Owners in einem Passwort-Manager auf und lösche `/var/lib/cake-harness/first-run-credentials` vom Server.

## 1. Anmelden

Melde dich mit Benutzername und Passwort des Owners an, die der Installer angelegt hat. Cake ist auf einen Benutzer ausgelegt: Dieser Owner ist das einzige Konto einer Installation, und es gibt keine Rollen zum Einrichten.

Für einen zweiten Faktor öffnest du **Settings → Account**, richtest einen Authenticator mit der angezeigten TOTP-URI ein und bestätigst einen Code. Die Zwei-Faktor-Authentifizierung ist erst nach dieser Bestätigung aktiv.

## 2. Ein Provider-Konto hinzufügen

Öffne **Settings → Providers** und füge ein Konto hinzu. Cake bietet jeden Provider an, den `pi-ai` mitbringt — Anthropic, OpenAI, Google, OpenRouter, Bedrock, OpenCode und weitere — und prüft einen Key gegen seinen Provider, bevor es ihn speichert, und lädt danach die Modelle, die er anbietet. Ein abgelehnter Key und ein Key ohne Abdeckung werden abgelehnt statt gespeichert; wo ein Provider keinen Lesezugriff bietet, der einen Key beweisen kann, wird er ungeprüft gespeichert und sagt das auch. Einen Provider ganz ohne API-Key — OpenAI Codex, GitHub Copilot — fügst du stattdessen per Anmeldung hinzu. Welche Einstellungen manche Provider brauchen, steht unter [Provider](../providers/).

Secrets werden verschlüsselt, bevor sie in die Datenbank gelangen, und keine Route gibt sie zurück. Konten gelten für die ganze Installation: jedes Projekt kann jedes Konto ausgeben, und welches zahlt, entscheidet die Route des Modells.

GitHub-, MCP- und Web-Search-Keys sind keine Provider-Konten. Sie liegen unter **Settings → Keys**.

## 3. Einen Projekt anlegen

Nutze **New project** in der Seitenleiste. Der Dialog fragt nach einem Namen, dem Environment und danach, wie der Ordner entsteht: eine Remote-URL klonen, ein leeres Repository starten oder einen Ordner übernehmen, der schon da ist. Cake legt nur das Projekt selbst an. **Build**, **Plan** und **Explore** existieren bereits einmal für die Installation, und jedes Projekt sieht sie, eine Unterhaltung kann hier also sofort starten.

Eine Unterhaltung ohne Environment ist anders: sie bekommt nur Tools ohne Umgebung und hat keine Shell- und Datei-Tools. Für projektbezogenes Lesen, Ändern oder Shell-Befehle durch den Agent nimmst du ein Projekt, das ein Environment nennt.

## 4. Ein Environment anlegen

Ein Container ist ein eigenes Environment, das du unter **Settings → Environments** mit einem Namen und einem Ordner anlegst (Standard ist `/home/dev/workspace`). Gib ihm einen Moment zum Starten; die Seite meldet seinen Zustand, öffnet sein Terminal und trägt die Einstellungen für SSH, VS Code und Tooling. Ein Projekt nennt das Environment, in das es klont, und eine Unterhaltung ohne Projekt wählt beim Start eines.

Kein Environment zu wählen ist auch eine gültige Antwort: Die Unterhaltung funktioniert, sie hat nur keine Shell und keine Dateien.

## 5. Tools der Agents prüfen

**Build**, der globale Standard-Agent mit allen Tools, und **Plan**, der genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add` und `project_link` hat, werden einmal für die Installation angelegt. Der Tab **Agents** des Projekts listet sie nur lesend neben den eigenen Profilen des Projekt; unter **Settings → Agents & prompts** bearbeitest du ein globales. Der Tool-Katalog wird beim Start automatisch synchronisiert.

Lass **All tools available here** für einen normalen Coding-Agent eingeschaltet oder schalte es aus und wähle nur die Tools, die das Profil nutzen soll. Eine Tool-Obergrenze im Projekt musst du vorher nicht konfigurieren.

Das [Beispiel für einen Plan-Agent](../agents/#beispiel-ein-plan-agent) erklärt die rein lesenden Grants und enthält Anweisungen zum Planen.

## 6. Einen Agent einrichten

Im Tab **Agents** des Projekts legst du fest:

- ein Modell aus der Liste der Installation;
- ein Thinking-Level (`off`, `low`, `medium`, `high`, `xhigh` oder `max`);
- einen System-Prompt und dauerhafte Instructions;
- die Tool-Grants des Agent.

Cake lehnt ein unbekanntes Modell ab — oder eines, das kein Konto bezahlen kann —, statt ein Profil zu speichern, das nicht laufen kann. Welches Konto zahlt, ist keine Einstellung des Profils: Die Route des Modells entscheidet.

## 7. Eine Unterhaltung starten

Wähle **+** neben dem Projekt. Eine Unterhaltung außerhalb eines Projekts hat kein Environment, solange sie keines nennt, deshalb fragt Cake zuerst nach **Run in** und du wählst ein Environment — oder **Nowhere**, was nur die Tools anbietet, die keinen Container brauchen. Wenn mehr als ein Agent verfügbar ist, wählst du, welches Profil antworten soll. Enter schickt eine Nachricht ab, Shift+Enter fügt einen Zeilenumbruch ein.

Während die Antwort streamt, zeigt das Transcript Thinking, Tool-Aufrufe mit Ergebnissen innerhalb des Turns und Compaction-Zeilen. Mit den Steuerelementen der Unterhaltung wechselst du für diesen Chat Modell oder Thinking-Level, ohne das zugrunde liegende Profil zu ändern.

Unterhaltungen werden mit pi-durable in Postgres gespeichert. Ein Neuladen der Seite oder ein Neustart des Dienstes verwirft sie nicht.

## 8. Ein Terminal öffnen

Das Terminal des Environments ist ein echtes PTY in seinem Container. Wenn du eine Terminal-Ansicht schließt, läuft ein laufender Build weiter; beim erneuten Verbinden wird der aufbewahrte Scrollback erneut ausgegeben. Pro Terminal-Session kann sich ein Client verbinden. **Settings → Environments** öffnet eines für jedes Environment, und das Terminal-Panel einer Unterhaltung öffnet das, in dem sie läuft.

Standard sind acht Sessions pro Container, 256 KiB erneut ausgegebener Scrollback pro Session und das Aufräumen nach 30 Minuten ohne Client. Ein Neustart des Backends beendet Terminal-Sessions, auch wenn Chat-Unterhaltungen dauerhaft bleiben.
