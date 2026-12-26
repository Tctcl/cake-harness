---
title: Sicherheit im Detail
description: Wie Cake Nutzer trennt, Schlüssel speichert, Freigaben prüft und Worker begrenzt.
sidebar:
  order: 3
---

Hier geht es um die Technik. Die einfache Fassung steht unter [Freigaben und Sicherheit](https://candleon.top/de/docs/safety/) in der Anleitung für Nutzer.

## Konten

Konten gibt es nur per Einladung. Jede Zeile, jeder Schlüssel, jede Notiz und jeder Worker gehört zu einer Benutzer-ID, und jede Abfrage filtert danach. Wer ein Projekt teilt, teilt Chats, Notizen und Seiten, aber nie Schlüssel oder Worker.

Das erste Konto auf einem neuen Server braucht ein Setup-Token aus dem Log des Hubs. So kann niemand den Server vor dir übernehmen.

## Schlüssel

API-Keys sind mit AES-256-GCM verschlüsselt. Der Schlüssel dafür wird per HKDF aus `CAKE_MASTER_KEY` abgeleitet, für jeden Benutzer ein eigener, und die Benutzer-ID wird mit authentifiziert. Ein gespeicherter Wert lässt sich für einen anderen Benutzer nicht entschlüsseln. Der Code steht in [`crypto.ts`](https://github.com/Tctcl/cake-harness/blob/main/apps/hub/src/security/crypto.ts).

Wer den Server betreibt, hat den Master-Key und die Datenbank und kann deshalb lesen, was dort liegt. Cake schützt die Benutzer voreinander, nicht vor dem Besitzer des Rechners.

## Freigaben

Jeder Tool-Aufruf geht durch dieselbe Prüfung, egal ob er vom Agenten von Cake, einem Coding-Tool, einem MCP-Server oder einem Subagenten kommt. Der Code steht in [`approval-gate.ts`](https://github.com/Tctcl/cake-harness/blob/main/apps/hub/src/security/approval-gate.ts).

- **Der Modus setzt die Grenze.** Ask kann nichts tun, Plan nur lesen, Build lesen, schreiben und Befehle ausführen. Automatisches Freigeben hebt diese Grenze nicht an.
- **Eine Freigabe gilt für genau einen Aufruf.** Der Hub bildet einen Hash aus dem Namen des Tools und den Argumenten. Die Antwort muss denselben Hash enthalten. Zwischen Frage und Zusage kann sich also nichts ändern.
- **Erst speichern, dann weitermachen.** Der Hub speichert die Antwort, bevor der Agent weiterarbeitet, und entfernt die Frage dann auf den anderen Geräten.

## Fremder Text

In Websites, Dateien, Tool-Ausgaben und Nachrichten von Gästen kann Text stehen, der wie eine Anweisung aussieht. Er kann beeinflussen, was ein Modell vorschlägt. Rechte werden aber außerhalb des Modells geprüft, und kein Text kann sie ändern.

## Geteilte Links

Ein Link zu einem Chat enthält ein langes zufälliges Token. Unbekannte, abgelaufene und widerrufene Links antworten alle mit demselben 404. Gäste sehen weder Schlüssel noch System-Prompts oder Angaben zu Workern, und sie können nichts freigeben.

## Worker

Ein Worker prüft jede Anfrage gegen seine [lokale Policy](../workers/#lokale-policy), auch wenn der Hub sie schon erlaubt hat. **Revoke** trennt die Verbindung und stoppt, was gerade läuft. **Pause All** stoppt alle Läufe auf allen Workern.

## Eine Lücke melden

Bitte kein öffentliches Issue öffnen. Schreib an [security@tctcl.de](mailto:security@tctcl.de) oder nutze die private Meldung auf [GitHub](https://github.com/Tctcl/cake-harness/security/advisories).
