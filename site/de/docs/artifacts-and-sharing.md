---
title: Artefakte und Freigaben
description: Dateien aus einer Unterhaltung senden, als Vorschau ansehen und herunterladen und ein Artefakt oder eine Unterhaltung mit einem Link teilen, für den niemand ein Konto braucht.
sidebar:
  order: 10
  label: Artefakte und Freigaben
---

Ein Artefakt ist eine Datei, die ein Agent dir übergibt: ein Screenshot, ein Diagramm, ein Log, ein Bericht, ein Patch. Cake legt eine Kopie in der Unterhaltung ab, damit Karte und Download auch dann noch funktionieren, wenn der Container, der die Datei erzeugt hat, längst weg ist.

Freigabe-Links sind die andere Hälfte. Ein Link öffnet genau ein Artefakt oder genau eine Unterhaltung und genau die Teile davon, die du gewählt hast — für jemanden ohne Konto und ohne Zugang zum Rest deiner Installation.

## Ein Artefakt senden

Der Agent benutzt dafür das Tool `artifact_send`. Es nimmt entweder einen Pfad innerhalb von `/home/dev/workspace` oder den Text selbst, dazu den Namen, den die Karte zeigt:

```text
artifact_send { path: "reports/coverage.png", name: "coverage.png" }
artifact_send { content: "# Wochenbericht\n\nAlle Checks sind grün.", name: "wochenbericht.md" }
```

- Ein Pfad wird über dieselbe Umgebung gelesen wie bei den anderen Datei-Tools und muss innerhalb von `/home/dev/workspace` bleiben. Die Bytes werden kopiert; eine spätere Änderung an der Datei ändert nicht, was in der Unterhaltung liegt.
- Ein Artefakt fasst **höchstens 25 MiB**. Eine größere Datei wird mit dem Limit und der tatsächlichen Größe in der Meldung abgelehnt, damit der Agent sie verkleinern oder aufteilen kann, statt es einfach erneut zu versuchen.
- Der Typ kommt aus der Signatur der Datei, wo sie bekannt ist — PNG, JPEG, GIF, WebP, PDF — und sonst aus der Endung. Er entscheidet über die Vorschau.
- Das Tool wird nur in einer Unterhaltung mit Container angeboten: ohne ihn gibt es keinen Baum zum Lesen und deshalb auch kein `artifact_send`.

Zweimal senden erzeugt zwei Artefakte. Nichts wird überschrieben.

## Ein Artefakt ansehen

Ein Artefakt erscheint im Transcript als Karte an der Stelle des Tool-Aufrufs, der es gesendet hat, und im Tab **Info** der Unterhaltung unter **Artefakte**. Beide zeigen Name, Größe und einen **Download**.

| Typ | Vorschau |
| --- | --- |
| Bilder (PNG, JPEG, GIF, WebP) | direkt in der Karte |
| Markdown und Text | der Anfang des Textes, Markdown gerendert |
| PDF | ein Download, weil die Bytes sandboxed ausgeliefert werden |
| Alles andere | Name, Größe, Download |

Die Vorschau ist keine zweite Kopie: es ist dieselbe URL, die auch der Download nutzt, ausgeliefert vom Backend mit dem gespeicherten Typ.

## Ein Artefakt freigeben

Wähle die Freigabe-Schaltfläche auf der Karte eines Artefakts, entscheide, wie lange der Link gelten soll — eine Stunde, einen Tag, sieben Tage, dreißig Tage oder bis du ihn widerrufst — und kopiere die URL. Der Link lautet `https://dein-host/s/<token>`.

## Eine Unterhaltung freigeben

Teilen ist Sache der Unterhaltung, deshalb liegt es auf ihrer Zeile in der Sidebar. Ein Rechtsklick auf eine Unterhaltung — oder der **⋯**-Button, der beim Hovern erscheint — öffnet ein Menü mit **Umbenennen**, **Teilen…**, **Freigaben verwalten…** und **Archivieren**.

**Teilen…** fragt zuerst, was der Link zeigen darf:

| Teil | Auswahl |
| --- | --- |
| Nachrichten | immer enthalten — deine Zeilen und die Antworten des Agenten, als Text |
| Tool-Aufrufe | an oder aus, jeweils mit Argumenten und Ausgabe |
| Sub-Agents | an oder aus, jeder mit den Worten seines eigenen Transcripts |
| Artefakte und Dateien | an oder aus, und dann lässt sich jede gesendete Datei einzeln weglassen |

Danach wählst du, wie lange der Link gelten soll — eine Stunde, einen Tag, sieben Tage, dreißig Tage oder bis du ihn widerrufst — und kopierst die URL. Der Link lautet `https://dein-host/s/<token>`.

Was angekreuzt wurde, ist das, was die Seite enthält: das Backend speichert den Scope am Link und filtert bei jedem Lesen danach. Ein Teil, der nicht gewählt wurde, fehlt auf der Seite und im JSON dahinter. Eine weggelassene Datei antwortet mit 404, genau wie eine, die es nicht gibt.

Unabhängig vom Scope enthält eine geteilte Unterhaltung nie Thinking, Compaction-Zeilen, Ergebnisse von Hintergrund-Jobs, den System-Prompt, die angebotenen Tools, den Projekt-Namen, den Agenten, das Modell oder irgendetwas aus einer anderen Unterhaltung.

**Freigaben verwalten…** listet die aktiven Links zu dieser Unterhaltung — was jeder zeigt, wann er erzeugt wurde, wann er abläuft und seine URL — mit **Kopieren**, **Scope bearbeiten** und **Widerrufen**. Ein geänderter Scope behält die URL, die jemand schon hat; ein Widerruf beendet den Link sofort, die nächste Anfrage auf diese Seite ist ein 404.

## Was eine Freigabeseite ist

Eine Freigabeseite ist ein Dokument, keine Sitzung:

- sie wird ausgeliefert, ohne dass ein Sitzungs-Cookie gelesen wird, und setzt `X-Robots-Tag: noindex` sowie eine strikte `Content-Security-Policy`;
- die Dateien, die sie trägt, werden sandboxed ausgeliefert — ihre Bytes bekommen eine eigene Policy, `sandbox` ohne `allow-scripts`, eine geteilte HTML- oder SVG-Datei ist also inert und kann nicht als Cake agieren. Bilder, Text und Markdown werden weiterhin angezeigt; ein PDF lädt stattdessen herunter, weil eine sandboxed Seite es nicht überall darstellen kann;
- sie verlinkt nirgendwohin zurück: keine Unterhaltungsliste, kein Projekt, keine Einstellungen, kein Weg zu einer anderen Freigabe;
- Anfragen darauf werden pro Client-Adresse begrenzt, sechzig pro Minute;
- ein widerrufener Token, ein abgelaufener und einer, den es nie gab, antworten mit demselben 404. Eine Seite „dieser Link wurde widerrufen“ lässt sich also nicht von „diesen Link gibt es nicht“ unterscheiden.

Wer die URL hat, kann lesen, worauf sie zeigt. Behandle einen Freigabe-Link wie ein weitergegebenes Dokument: Zwischen Link und Inhalt steht nur die Zufälligkeit des Tokens (32 Bytes, base64url).

## Link-Vorschauen

Ein Freigabe-Link, den du in Discord, WhatsApp, Slack, Telegram oder iMessage einfügst, kommt als Karte an: der Titel der Unterhaltung oder der Name der Datei, die erste Zeile der Unterhaltung (oder Typ und Größe der Datei) und ein Cake-Bild.

Die Tags stehen im HTML, mit dem die Seite antwortet, weil keiner dieser Clients JavaScript ausführt. Was auf der Karte steht, ist das, was die Seite zeigt, und nichts darüber hinaus: der Auszug kommt aus den Worten der Unterhaltung, nie aus einem Tool-Aufruf, einem Sub-Agent oder einer Datei, die der Scope des Links weggelassen hat, und nie aus dem Projekt, der Umgebung oder dem Agenten. Ein Bild-Artefakt ist seine eigene Karte; jede andere Cake-URL bekommt eine Karte für die Seite.

Eine Vorschau ist keine Indexierung: die Seite behält `noindex`, und ein Widerruf nimmt ihre Karte mit.

## Widerrufen

Einstellungen → **Geteilte Links** listet jeden aktiven Link, den du erzeugt hast, was er öffnet, wann er abläuft und seine URL. Die Links einer Unterhaltung findest du außerdem direkt über **Freigaben verwalten…** in ihrem Menü in der Sidebar. **Widerrufen** beendet einen Link sofort: die nächste Anfrage auf diese Seite ist ein 404.

Ein Widerruf löscht weder das Artefakt noch die Unterhaltung, und wer eines von beiden löscht, lässt den Link auf nichts zeigen — auch das ist ein 404.

## Grenzen und was gespeichert wird

| | |
| --- | --- |
| Größe eines Artefakts | 25 MiB |
| Wo die Bytes liegen | Postgres, in einer eigenen Tabelle neben den Metadaten des Artefakts |
| Lebensdauer eines Links | 1 Stunde bis 365 Tage, oder bis zum Widerruf |
| Nachrichten pro geteilter Unterhaltung | alle, die die Unterhaltung hat |
| Token | 32 zufällige Bytes, base64url |
