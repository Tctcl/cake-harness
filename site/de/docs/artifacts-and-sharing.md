---
title: Artefakte und Freigaben
description: Dateien aus einer Unterhaltung senden, als Vorschau ansehen und herunterladen und ein Artefakt oder ausgewählte Nachrichten mit einem Link teilen, für den niemand ein Konto braucht.
sidebar:
  order: 10
  label: Artefakte und Freigaben
---

Ein Artefakt ist eine Datei, die ein Agent dir übergibt: ein Screenshot, ein Diagramm, ein Log, ein Bericht, ein Patch. Cake legt eine Kopie in der Unterhaltung ab, damit Karte und Download auch dann noch funktionieren, wenn der Container, der die Datei erzeugt hat, längst weg ist.

Freigabe-Links sind die andere Hälfte. Ein Link öffnet genau ein Artefakt oder genau eine Unterhaltung — vollständig oder nur die Nachrichten, die du angekreuzt hast — für jemanden ohne Konto und ohne Zugang zum Rest deiner Installation.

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
| PDF | ein Link, der es öffnet |
| Alles andere | Name, Größe, Download |

Die Vorschau ist keine zweite Kopie: es ist dieselbe URL, die auch der Download nutzt, ausgeliefert vom Backend mit dem gespeicherten Typ.

## Ein Artefakt freigeben

Wähle die Freigabe-Schaltfläche auf der Karte eines Artefakts, entscheide, wie lange der Link gelten soll — eine Stunde, einen Tag, sieben Tage, dreißig Tage oder bis du ihn widerrufst — und kopiere die URL. Der Link lautet `https://dein-host/s/<token>`.

## Eine Unterhaltung freigeben

**Teilen** über dem Eingabefeld bietet zwei Möglichkeiten:

- **Die ganze Unterhaltung** — jede Nachricht, die sie enthält.
- **Nachrichten auswählen** — das Transcript zeigt dann an jeder Zeile ein Kästchen, und eine Leiste zählt mit, was du ausgewählt hast. Mit **N teilen** entsteht der Link genau für diese Nachrichten.

Eine geteilte Unterhaltung enthält nur die Worte: deine Nachrichten und die Antworten des Agenten, als Text. Sie enthält kein Thinking, keine Tool-Aufrufe und deren Ausgaben, keine Compaction-Zeilen, keine Ergebnisse von Hintergrund-Jobs, nicht den System-Prompt, nicht die angebotenen Tools, nicht das Projekt-Namen, nicht den Agenten und nicht das Modell. Genau das wäre eine Beschreibung deiner Installation statt der Unterhaltung.

## Was eine Freigabeseite ist

Eine Freigabeseite ist ein Dokument, keine Sitzung:

- sie wird ausgeliefert, ohne dass ein Sitzungs-Cookie gelesen wird, und setzt `X-Robots-Tag: noindex` sowie eine strikte `Content-Security-Policy`;
- sie verlinkt nirgendwohin zurück: keine Unterhaltungsliste, kein Projekt, keine Einstellungen, kein Weg zu einer anderen Freigabe;
- Anfragen darauf werden pro Client-Adresse begrenzt, sechzig pro Minute;
- ein widerrufener Token, ein abgelaufener und einer, den es nie gab, antworten mit demselben 404. Eine Seite „dieser Link wurde widerrufen“ lässt sich also nicht von „diesen Link gibt es nicht“ unterscheiden.

Wer die URL hat, kann lesen, worauf sie zeigt. Behandle einen Freigabe-Link wie ein weitergegebenes Dokument: Zwischen Link und Inhalt steht nur die Zufälligkeit des Tokens (32 Bytes, base64url).

## Widerrufen

Einstellungen → **Geteilte Links** listet jeden aktiven Link, den du erzeugt hast, was er öffnet, wann er abläuft und seine URL. **Widerrufen** beendet ihn sofort: die nächste Anfrage auf diese Seite ist ein 404.

Ein Widerruf löscht weder das Artefakt noch die Unterhaltung, und wer eines von beiden löscht, lässt den Link auf nichts zeigen — auch das ist ein 404.

## Grenzen und was gespeichert wird

| | |
| --- | --- |
| Größe eines Artefakts | 25 MiB |
| Wo die Bytes liegen | Postgres, in einer eigenen Tabelle neben den Metadaten des Artefakts |
| Lebensdauer eines Links | 1 Stunde bis 365 Tage, oder bis zum Widerruf |
| Nachrichten pro geteilter Unterhaltung | alle, die die Unterhaltung hat, oder bis zu 500 ausgewählte |
| Token | 32 zufällige Bytes, base64url |
