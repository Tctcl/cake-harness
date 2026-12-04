---
title: Triggers
description: Arbeit, die Cake von selbst startet — nach Zeitplan, per Webhook oder wenn ein Release erscheint.
sidebar:
  order: 12
  label: Triggers
---

Ein Trigger ist Arbeit, die ohne Person ankommt. Etwas passiert — eine Cron-Zeile kommt an die Reihe, ein Repository veröffentlicht ein Release, GitHub liefert einen Webhook — und Cake legt eine Nachricht als Agent in eine Unterhaltung, genau als hättest du sie selbst getippt.

Ein Trigger gehört zu einem Projekt, oder zu keinem. Er gehört nicht zu einem Workspace: Die Unterhaltung, die ein Trigger öffnet, läuft dort, wo dieses Projekt läuft, so wie eine Unterhaltung, die du selbst startest.

## Das Panel

Der Triggers-Tab in der Sidebar listet alle Trigger, mit Kind, Projekt, dem Agent, als der er läuft, und dem, worauf er wartet. Dort kannst du ihn ein- und ausschalten, bearbeiten, die Run History eines Triggers lesen und ihn löschen.

Die Liste hängt nicht an der geöffneten Unterhaltung: Trigger gehören dir, nicht einem Thread.

## Die drei Arten

| Art | Feuert, wenn | Du setzt |
| --- | --- | --- |
| Webhook | etwas mit dem Secret per POST an die URL des Triggers sendet | nichts weiter |
| Schedule | ein Cron-Ausdruck, in einer Zeitzone gelesen, fällig wird | `cron` und `tz` |
| Release Poll | ein GitHub-Repository ein Release veröffentlicht, das Cake noch nicht gesehen hat | `owner/name` und ein Intervall |

Ein Schedule sind fünf Felder — `minute hour day month weekday` — plus eine Zeitzone wie `Europe/Berlin`. Ein Poll prüft alle 5 bis 1440 Minuten, standardmäßig alle 360, und merkt sich das zuletzt gesehene Release (und GitHubs ETag), damit ein unverändertes Repository genau eine Anfrage kostet und nichts feuert.

## Die Nachricht

Schreib die Nachricht so, wie du sie selbst schreiben würdest, und setz `{{field}}` dort, wo etwas aus dem Event hingehört. Mehr Templatesprache gibt es nicht: keine Bedingungen, keine Schleifen. Ein Modell liest das Ergebnis und entscheidet, was es bedeutet.

| Art | Felder |
| --- | --- |
| Webhook | `eventType`, `action`, `repo`, `sender`, `ref`, `title`, `url`, `payload` |
| Schedule | `scheduledFor`, `now`, `project`, `folder` |
| Release Poll | `repo`, `tag`, `name`, `url`, `publishedAt`, `body` |

Ein unbekanntes Feld wird zu nichts, und ein Template, das zu nichts wird, überspringt den Run, statt eine Modellanfrage für einen leeren Turn auszugeben.

## Neue Unterhaltung oder anhängen

Standardmäßig öffnet jeder Run seine eigene Unterhaltung, benannt nach dem Trigger und der Minute, in der er feuerte. Wähle "Append to a thread", und die Runs landen in einer Unterhaltung — das willst du für ein laufendes Log eines Repositorys.

Ein Run ist im Transkript zugeordnet: Es steht dort, welcher Trigger ihn geliefert hat.

## Webhooks

Ein Webhook-Trigger hat ein Secret, das mit ihm erzeugt wird. Cake zeigt Secret und Delivery-URL genau einmal, beim Anlegen, und danach nie wieder — kopiere sie dort, oder ersetze das Secret beim Bearbeiten.

Jede Delivery muss signiert sein: `X-Hub-Signature-256: sha256=` gefolgt vom HMAC-SHA256 des Request-Bodys, berechnet mit dem Secret des Triggers. Alles andere wird abgelehnt, und eine Ablehnung sagt nicht, ob es den Trigger überhaupt gibt.

### Ein Release über GitHub

1. Lege einen Webhook-Trigger mit der Nachricht `New release {{name}}: {{url}}` an, der jedes Mal eine neue Unterhaltung öffnet.
2. Kopiere Secret und URL aus dem Hinweis.
3. Im Repository: Settings → Webhooks → Add webhook, die URL als Payload URL, `application/json` als Content Type, das Secret eintragen und "Releases" als Event wählen.
4. Veröffentliche ein Release. GitHub liefert, Cake prüft, und dein Agent legt los.

## Was unter Last passiert

Ein Trigger feuert höchstens einmal pro Delivery und höchstens einmal pro Schedule-Slot — auch wenn Cake mittendrin neu startet oder zwei Instanzen gleichzeitig laufen. Ein Run, den ein Neustart unterbrochen hat, wird als failed markiert statt wiederholt: Du siehst ihn in der History, statt ihn zweimal zu bezahlen.

Zwei Budgets begrenzen einen durchgehenden Trigger: 30 Runs pro Stunde für einen Trigger und 120 pro Stunde für die ganze Installation. Ein Run, der eines davon trifft, wird als skipped mit Begründung festgehalten, damit die History beantwortet, warum nichts passiert ist.

## Trigger von Agents bauen lassen

Agents können selbst Trigger anlegen, über das Tool `trigger_create`: als Schedule, als Release Poll oder als Webhook. Die Standard-Approval-Policy fragt vorher nach — ein Trigger lebt länger als die Unterhaltung, die ihn gebaut hat, und das passiert nicht still. Einmal freigeben, oder für die Unterhaltung, wie bei jedem anderen Tool-Call.
