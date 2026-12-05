---
title: Chat
description: Das gestreamte Transcript von Cake lesen und Modell oder Thinking-Level pro Unterhaltung wechseln.
sidebar:
  order: 9
  label: Chat
---

Der Chat in Cake ist eine Live-Ansicht einer dauerhaften Pi-Unterhaltung. Er ist darauf ausgelegt, die Arbeit innerhalb eines Turns zu zeigen und nicht nur die endgültige Antwort.

## Eine Unterhaltung starten und wieder öffnen

Wähle **+** neben einem Projekt und wähle auf Nachfrage einen Agent. Die Unterhaltung gehört zu diesem Projekt und startet mit dem ausgewählten Agent-Profil. Liegt sie in keinem Projekt, fragt Cake zusätzlich nach **Run in** — wähle ein Environment oder **Nowhere** für einen Chat, der nur die Tools braucht, die ohne Container laufen.

Enter schickt das Eingabefeld ab, Shift+Enter fügt einen Zeilenumbruch ein. Eine Unterhaltung benennst du über ihre obere Leiste um. Wenn du zum Thread zurückkehrst oder den Browser neu lädst, verbindest du dich wieder mit dem gespeicherten Transcript.

Unterhaltungen werden mit pi-durable in Postgres gespeichert. Ein Neustart des Dienstes kann laufende Arbeit unterbrechen, löscht aber nicht den Verlauf. Browser-Terminal-Sessions haben einen anderen Lebenszyklus und enden mit einem Neustart des Backends.

## Was das Transcript zeigt

Während des Streamings enthält das Transcript:

- die Antwort des Assistenten, während sie eintrifft;
- **Thinking**, wenn das gewählte Modell und Thinking-Level es erzeugen;
- **Tool-Aufrufe innerhalb des Turns**, inklusive der Operation und ihres Ergebnisses oder ihres laufenden Zustands;
- **Kontext-Zeilen** mit den Abschnitten des System-Prompts und den Tools, die dem Modell angeboten wurden; klappe eine Zeile auf, um den genauen aufgezeichneten Text zu sehen;
- **Compaction-Zeilen**, die markieren, wo früherer Kontext per Compaction zusammengefasst wurde, damit die Unterhaltung weitergehen konnte.

Das sind Teile desselben Turns und keine getrennten versteckten Logs. Du kannst nachsehen, welche Datei ein Agent gelesen, welche Änderung er gemacht oder welchen Befehl er ausgeführt hat, bevor du seine Zusammenfassung akzeptierst.
Argumente und Ergebnisse von Tool-Aufrufen werden im Stream auf 4.000 Zeichen gekürzt. Klappe einen gekürzten Aufruf auf, um die vollständige aufgezeichnete Ausgabe zu laden.

Wenn eine Entscheidung den Fortschritt blockiert, kann der Agent `ask_user` aufrufen. Der Run pausiert mit einer Fragekarte im Transcript, bis du eine Option wählst oder eine freie Antwort eingibst; die Antwort wird zum Tool-Ergebnis und der Run läuft weiter. Diese Pause ist dauerhaft und bleibt nach einem Neustart des Backends erhalten.

Wo ein Tool läuft, hängt davon ab, wo die Unterhaltung läuft. Im Container eines Environments laufen Datei- und Shell-Aufrufe dort über pi-env. Ohne Environment sind nur die Tools ohne Umgebung verfügbar, und private Adressen werden abgelehnt. Eine Unterhaltung, die mit **Run in → Nowhere** gestartet wurde, hat gar keine Shell und keine Dateien. Siehe [Tools](../tools/).

## Steuerelemente pro Unterhaltung

Die Steuerelemente der Unterhaltung schalten schnell um:

| Steuerelement | Wirkung |
| --- | --- |
| Agent | Mit einem anderen Profil antworten, das das Projekt sieht — global oder eigenes |
| Modell | Ein anderes Modell aus der Liste der Installation nutzen |
| Thinking-Level | Das Reasoning-Level für diesen Chat ändern |
| Approvals | **Ask** fragt, wenn ein Tool-Call eine Freigabe braucht; **YOLO** lässt solche Calls ohne Nachfrage laufen |

Diese Steuerelemente ändern die Unterhaltung, ohne das wiederverwendbare Agent-Profil neu zu definieren. Sie fügen keine Tool-Grants hinzu und ändern nicht, welches Konto zahlt: Ein Konto gehört zur Installation, und die Route des Modells entscheidet. Profile richtest du also unter **Settings → Agents & prompts** ein, Konten unter **Settings → Providers**.

**YOLO** ist eine Freigabe-Abkürzung, kein Grant: Ein Tool, das der Agent nie hatte, fehlt weiterhin in seinem
Schema, Projekt-Ausschlüsse bleiben in Kraft, und ein `deny` der Policy lehnt weiterhin ab. Übersprungen
werden nur die Rückfragen. Der Schalter steht in Warnfarbe, jede Änderung
erscheint als Kontext-Zeile im Transcript, und jeder so durchgelassene Call steht als *auto-approved* im
Approvals-Record. Beim Umschalten auf YOLO werden die in dieser Unterhaltung bereits wartenden Freigaben
beantwortet; Sub agents, die aus einer YOLO-Unterhaltung gestartet werden, erben den Modus.

## Stoppen, Steuern, Pinnen

Eine Nachricht während eines laufenden Runs reiht sich nicht hinter der Antwort ein, die es noch
nicht gibt. Durable legt sie an der nächsten Grenze des Runs ab — nach der Tool-Runde, auf die er
wartet, vor der Anfrage, die folgt — damit die Korrektur diesen Turn noch erreicht.

Der Button neben dem Senden stoppt den Run. Alles, was bis dahin passiert ist, bleibt im
Transcript, und der Run steht als **Stopped** da, nicht als Fehler.

`state` pinnt einen kurzen Block aus Entscheidungen, offenen Fragen und Sackgassen. Cake stellt
ihn in jedem Turn erneut hin, deshalb übersteht er eine Compaction, die die Mitte einer langen
Unterhaltung zusammenfasst. Ein leerer String löscht ihn; der Block gehört zu einer Unterhaltung.

## Todo-Liste und Snapshots

Die Unterhaltung hat eine Aufgabenliste, und der Agent schreibt sie mit `todo_update`. Ein Item
wird nur über `todo_complete` zu `done`, und das führt die Checks des Items im
Container des Environments aus und wird ohne Container abgelehnt. Ein Check ist ein Shell-Befehl plus
eine Erwartung: Exit-Code, Ausgabe enthält einen Text, oder Ausgabe passt auf ein Regex.

- Höchstens 40 Items, 8 Checks pro Item, ein Completion-Lauf in insgesamt zehn Minuten, und die
  gespeicherte Ausgabe eines Checks wird auf 4.096 Zeichen gekürzt.
- Nur ein Item ist gleichzeitig `in_progress`, solange der Agent selbst daran arbeitet. Parallele
  Arbeit gehört an Sub Agents: `delegate` nimmt die Id des Items, an dem das Kind arbeitet, und
  verlinkt es, und `todo_update` akzeptiert die Delegation-Id direkt. Items, die einem Sub Agent
  gehören, dürfen gleichzeitig `in_progress` sein.
- Ein zugewiesenes Item folgt seinem Sub Agent: ein laufendes Kind macht das Item `in_progress`,
  ein fehlgeschlagenes blockiert es mit dem Grund des Kindes. Fertig werden heißt nicht `done` —
  das bleibt allein `todo_complete` und seinen Checks vorbehalten.
- Ein fehlgeschlagener Check lässt das Item `in_progress`, mit Exit-Code und dem Ende der
  Ausgabe. Eine Check-Zeile erscheint im Transcript nur, wenn die Checks gelaufen sind und das
  Ergebnis vom zuletzt aufgezeichneten abweicht.
- Ein Item ohne Checks wird dem Agent geglaubt; Cake sagt das auch und schreibt keine Evidenz,
  die es nicht hat.
- Jedes Item trägt seinen eigenen Stand: den Assignee (der Agent selbst oder ein Sub Agent), wann
  es gestartet und fertig wurde, das Ergebnis jedes Checks mit einem Auszug der Ausgabe und eine
  kurze Outcome-Notiz, die `todo_complete` setzt. Das **Todos**-Panel zeigt all das; der Chat
  fasst die Liste nicht mehr zusammen.

Ein Repository kann seine Checks einmal deklarieren, in `.cake/checks.json` im Wurzelverzeichnis
des Work Trees, und ein Item kann einen davon nennen, statt den Befehl auszuschreiben:

```json
{
  "checks": {
    "typecheck": { "command": "pnpm typecheck", "expect": { "kind": "exit", "code": 0 }, "timeoutSeconds": 300 },
    "lint": { "command": "pnpm lint", "expect": { "kind": "exit", "code": 0 } }
  }
}
```

Ein Item trägt dann `"checks": [{"use": "typecheck"}]`. Die Datei wird beim Abschließen des
Items gelesen, nicht beim Schreiben, ein Item wird also an der Datei gemessen, wie sie dann ist.

- Namen sind Identifier: Buchstaben, Ziffern, `.`, `:`, `_` oder `-`, höchstens 60 Zeichen.
- Eine Datei, die fehlt, nicht lesbar ist, kein gültiges JSON ist oder nicht zum Format passt,
  ist ein fehlgeschlagener Check mit Begründung — nie ein stillschweigend erledigtes Item.
- Ebenso ein Name, den die Datei nicht deklariert; die Fehlermeldung nennt die, die sie hat.
- Der Reminder des Agenten nennt die deklarierten Checks, damit er einen wählen kann, ohne zu
  raten. Er sagt auch, wenn die Datei nicht brauchbar ist, weil der Agent sonst Namen nennt,
  die scheitern.

Snapshots sind die andere Hälfte. Nach jedem Turn, der etwas unter `/home/dev/workspace` geändert
hat, committet Cake den Tree in einen Shadow-Git-Store unter `/home/dev/.cake/snapshots` im
Container. Das Tool `snapshots` listet diese Turns und holt einen davon zurück; der Abschnitt
**Snapshots** unter **Conversation info** macht dasselbe von Hand.

- Ein Restore speichert den aktuellen Tree vorher als eigenen Turn, ist also durch das
  Zurückholen dieses Turns umkehrbar.
- `paths` holt einen Teilbaum statt des ganzen Trees zurück. Ein Pfad, der das Projekt verlässt
  oder ein Symlink nach draußen ist, wird abgelehnt.
- Nichts außerhalb von `/home/dev/workspace` wird gesnapshottet, und eine Unterhaltung ohne Environment hat
  keinen Tree dafür.

## Die Panels

**+** im rechten Panel öffnet eine Ansicht. Mehrere davon sitzen in Tabs oder in einem Split.

| Panel | Was es zeigt |
| --- | --- |
| Conversation info | Die Unterhaltung, ihre **Snapshots**, die Umgebung und ihre SSH-Daten |
| Insights | Zusammensetzung des Kontexts, Tokens und Kosten über die Turns, Verbrauch pro Modell und Agent, Tool-Zeit |
| Sub agents | Die Kinder dieser Unterhaltung: je eine Zeile mit Modell, Status und Laufzeit, fertige unten eingeklappt |
| Todos | Die Aufgabenliste: der Assignee jedes Items mit Live-Status und Laufzeit des Sub Agents, Start und Ende, die Checks mit Pass/Fail und Ausgabe und das Outcome |
| Terminal | Ein PTY im Container des Environments |
| Files | Der Dateibaum des Environments und eine Datei: hervorgehobener Quelltext oder eine gerenderte Markdown-Datei |
| Provider usage | Die Provider, die dieses Projekt erreicht. Die Zähler stehen noch auf null: bisher schreibt nichts Usage mit |

## Live-Updates und Dauerhaftigkeit

Der Browser bekommt den Run, während er läuft. Thinking, Tool-Aktivität und Compactions bleiben im Transcript sichtbar und verschwinden nicht, wenn die endgültige Antwort eintrifft.

Postgres ist der dauerhafte Speicher. Das unterscheidet sich vom Scrollback eines Terminals im Arbeitsspeicher und vom Dateisystem eines Containers: Der Chat-Verlauf kann einen Neustart überstehen, auch wenn eine laufende Terminal-Verbindung das nicht kann. Ebenso die Todo-Liste, der gepinnte State-Block und eine `ask_user`-Frage, die noch wartet. Ein Run, den ein Neustart unterbrochen hat, wird nicht fortgesetzt.

Dass MCP-Server und Skills Runs erreichen, ist geplant. Ein gespeicherter Server oder ein Skill-Grant ist kein Beleg dafür, dass ein Run ihn genutzt hat.
