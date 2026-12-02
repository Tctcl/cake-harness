---
title: Chat
description: Das gestreamte Transcript von Cake lesen und Modell, Thinking-Level oder Provider-Key pro Unterhaltung wechseln.
sidebar:
  order: 8
  label: Chat
---

Der Chat in Cake ist eine Live-Ansicht einer dauerhaften Pi-Unterhaltung. Er ist darauf ausgelegt, die Arbeit innerhalb eines Turns zu zeigen und nicht nur die endgültige Antwort.

## Eine Unterhaltung starten und wieder öffnen

Wähle **+** neben einem Workspace und wähle auf Nachfrage einen Agent. Die Unterhaltung gehört zu diesem Workspace und startet mit dem ausgewählten Agent-Profil.

Enter schickt das Eingabefeld ab, Shift+Enter fügt einen Zeilenumbruch ein. Eine Unterhaltung benennst du über ihre obere Leiste um. Wenn du zum Thread zurückkehrst oder den Browser neu lädst, verbindest du dich wieder mit dem gespeicherten Transcript.

Unterhaltungen werden mit pi-durable in Postgres gespeichert. Ein Neustart des Dienstes kann laufende Arbeit unterbrechen, löscht aber nicht den Verlauf. Browser-Terminal-Sessions haben einen anderen Lebenszyklus und enden mit einem Neustart des Backends.

## Was das Transcript zeigt

Während des Streamings enthält das Transcript:

- die Antwort des Assistenten, während sie eintrifft;
- **Thinking**, wenn das gewählte Modell und Thinking-Level es erzeugen;
- **Tool-Aufrufe innerhalb des Turns**, inklusive der Operation und ihres Ergebnisses oder ihres laufenden Zustands;
- **Kontext-Zeilen** mit den Abschnitten des System-Prompts und den Tools, die dem Modell angeboten wurden; klappe eine Zeile auf, um den genauen aufgezeichneten Text zu sehen;
- **Kompaktierungszeilen**, die markieren, wo früherer Kontext kompaktiert wurde, damit die Unterhaltung weitergehen konnte.

Das sind Teile desselben Turns und keine getrennten versteckten Logs. Du kannst nachsehen, welche Datei ein Agent gelesen, welche Änderung er gemacht oder welchen Befehl er ausgeführt hat, bevor du seine Zusammenfassung akzeptierst.
Argumente und Ergebnisse von Tool-Aufrufen werden im Stream auf 4.000 Zeichen gekürzt. Klappe einen gekürzten Aufruf auf, um die vollständige aufgezeichnete Ausgabe zu laden.

Wenn eine Entscheidung den Fortschritt blockiert, kann der Agent `ask_user` aufrufen. Der Run pausiert mit einer Fragekarte im Transcript, bis du eine Option wählst oder eine freie Antwort eingibst; die Antwort wird zum Tool-Ergebnis und der Run läuft weiter. Diese Pause ist dauerhaft und bleibt nach einem Neustart des Backends erhalten.

Wo ein Tool läuft, hängt vom Workspace ab. In einem Workspace mit Container laufen Datei- und Shell-Aufrufe über pi-env in diesem Container. In General ist nur `web_fetch` verfügbar, und private Adressen werden abgelehnt. Siehe [Tools](../tools/).

## Steuerelemente pro Unterhaltung

Die Steuerelemente der Unterhaltung schalten schnell um:

| Steuerelement | Wirkung |
| --- | --- |
| Modell | Ein anderes Modell nutzen, das der Workspace erlaubt und das über seinen Provider-Zugang verfügbar ist |
| Thinking-Level | Das Reasoning-Level für diesen Chat ändern |
| Provider-Key | Einen anderen verknüpften OpenCode-Go-Key nutzen, der diesen Chat bezahlt |

Diese Steuerelemente ändern die Unterhaltung, ohne das wiederverwendbare Agent-Profil neu zu definieren. Die Modell-Allow-List des Workspace erweitern sie nicht, sie verknüpfen keinen neuen Key und fügen keine Tool-Grants hinzu. Diese Grenzen richtest du zuerst im Workspace ein.

## Live-Updates und Dauerhaftigkeit

Der Browser bekommt den Run, während er läuft. Thinking, Tool-Aktivität und Kompaktierung bleiben im Transcript sichtbar und verschwinden nicht, wenn die endgültige Antwort eintrifft.

Postgres ist der dauerhafte Speicher. Das unterscheidet sich vom Scrollback eines Terminals im Arbeitsspeicher und vom Dateisystem eines Workspace-Containers: Der Chat-Verlauf kann einen Neustart überstehen, auch wenn eine laufende Terminal-Verbindung das nicht kann.

MCP-Server, Skill- und Prompt-Grants, die Runs erreichen, sowie die Websuche sind geplant. Dass sie in der Konfiguration stehen, ist kein Beleg dafür, dass ein Run sie genutzt hat.
