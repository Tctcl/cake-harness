---
title: Agents
description: Agent-Profile in Cake konfigurieren und einen rein lesenden Plan-Agent mit eigenem System prompt append und eigenen Tool-Grants bauen.
sidebar:
  order: 8
  label: Agents
---

Ein Agent ist ein wiederverwendbares Profil. Es liegt in einem Projekt oder — wenn es zu keinem Projekt gehört — ist **global**: einmal für die Installation angelegt und in jedem Projekt sichtbar. **Build**, **Plan** und **Explore** sind die globalen. Mit Profilen kann dasselbe Pi-Harness als Builder, Reviewer, Researcher oder Planer arbeiten. Jeder Agent bekommt zuerst den Basis-System-Prompt der Anwendung; du bearbeitest ihn unter **Settings → Agents & prompts**.

## Einstellungen eines Profils

| Einstellung | Was sie steuert |
| --- | --- |
| Name und Beschreibung | Wie das Profil beim Start einer Unterhaltung erscheint |
| Modell | Das Modell, das das Profil nutzt; es muss aus der Modellliste der Installation stammen |
| Thinking-Level | `off`, `low`, `medium`, `high`, `xhigh` oder `max` |
| System prompt append | Zusätzlicher Kontext oder eine Persönlichkeit, die nach Cakes Basis-System-Prompt angehängt wird |
| Instructions | Dauerhafte Anweisungen für die Arbeit des Agent |
| Tool-Grants | Alle verfügbaren Tools oder genau die Capabilities, die dieses Profil nutzen darf |
| Callable by (Sub Agents) | Die Agents, die es in einem `delegate`-Aufruf nennen dürfen; *every agent in every project* hebt das auf alle in Reichweite |

Welches Konto einen Aufruf bezahlt, ist keine Einstellung des Profils. Konten gelten für die ganze Installation, und die Route jedes Modells entscheidet über den Zahler; falsch machen kann ein Profil hier also nur ein unbekanntes Modell. Wenn kein Konto irgendein Modell bezahlen kann, fügst du unter **Settings → Providers** eines hinzu; GitHub-, MCP- und Web-Search-Keys gehören stattdessen unter **Settings → Keys**.

Nach dem Basis-Prompt folgen der System prompt append und die Instructions des Agent. Neue Agents starten mit einem leeren Anhang. Eine Änderung am Profil schreibt frühere Nachrichten im Transcript nicht um; für eine Änderung in einem einzelnen Chat nutzt du die Steuerelemente der Unterhaltung für Modell und Thinking-Level.

Die globalen Profile bringen ihren Rollen-Absatz schon in den **Instructions** mit: **Build** trägt die Builder-Charter (erst lesen, dann schreiben; nur das Gefragte ändern; es mit dem Check beweisen, den das Projekt deklariert; den Branch als geteilt behandeln; berichten, was nicht geprüft werden konnte), **Plan** die Planungs-Charter und **Explore** die rein lesende. Jede davon ist unter **Settings → Agents & prompts** editierbar, und eine Änderung erreicht den nächsten Turn jedes Chats, den dieser Agent führt, weil die Instructions live gelesen werden und nicht aus dem Prompt-Snapshot der Unterhaltung.

Die Grants eines globalen Profils werden zur Laufzeit pro Projekt aufgelöst: `Grant ∩ was das Projekt verknüpft ∩ was die Registry anbietet`. Das lässt **Build** überall arbeiten, während ein Skill oder MCP-Server, den ein Projekt nie verknüpft hat, für diesen Lauf einfach entfällt. Der Tab des Projekts zeigt ein solches Profil nur lesend und nennt, was dort nicht verfügbar ist.

## Beispiel: ein Plan-Agent

Dieses Profil untersucht Code und öffentliche Dokumentation und gibt dann einen Plan zurück. Seine Grants sind strikt lesend; es kann keine Dateien ändern, keine Shell-Befehle ausführen und den Code-Modus nicht nutzen.

### 1. Profil anlegen und Tools auswählen

**Plan** existiert einmal für die Installation und jedes Projekt sieht es, mit genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add` und `project_link`. Für ein eigenes Profil öffnest du **Agents**, wählst **New agent** und nennst es **Plan**. Schalte **All tools available here** aus und vergib nur diese elf Tools. Vergib nicht `write`, `edit`, `bash`, `codemode` oder die schreibenden `project_*`-Tools: ein Plan schreibt die Liste, die er plant, er schließt keine Arbeit ab, die er nie getan hat.

Der Tool-Katalog der Registry wird beim Start synchronisiert, ein manueller Sync-Schritt entfällt. Andere Agents im selben Projekt können unabhängig davon Bearbeitungs- und Shell-Tools behalten.

### 2. Laufzeit-Einstellungen wählen

Nimm eine Beschreibung wie „Code ansehen und planen, ohne Dateien zu ändern“. Wähle das Modell und das Thinking-Level, die Planungs-Unterhaltungen nutzen sollen. Ein höheres Thinking-Level kann nützlich sein, ist aber nicht nötig.

### 3. System prompt append ergänzen

Der gemeinsame Basis-Prompt von Cake beschreibt das Harness und seine Grenzen bereits. Die Rolle dieses Plan-Agent trägst du in **System prompt append** ein:

```text
You are Plan, a read-only software planning agent.

Inspect the relevant code and configuration before proposing changes. Use read,
grep, find, and ls to examine the project; use git only for status, history,
diffs, file history, branches, and remotes; use web_fetch for specific public
documentation URLs. Never modify files, run shell commands, or claim to have
done so.

Ask a question when a requirement changes the implementation materially.
Otherwise, return:
1. A short statement of the problem and the constraints you found.
2. The relevant existing files and behaviour.
3. An ordered implementation plan, small enough to verify step by step.
4. The tests and operational checks that would prove the change.
5. Risks, migrations, and explicitly out-of-scope work.

Do not invent APIs or files. Say what you could not inspect.
```

Projektspezifische dauerhafte Anweisungen gehören in **Instructions**. Verweise zum Beispiel auf den Contributor Guide des Projekts oder nenne den Testbefehl, den ein späterer Implementierungs-Agent ausführen soll; der Plan-Agent selbst kann diesen Befehl nicht ausführen, weil er keinen `bash`- oder Code-Modus-Grant hat.

### 4. Profil verwenden

Starte eine Unterhaltung mit **Plan** und bitte um einen Implementierungsplan. Das Transcript zeigt sein Thinking, jeden Tool-Aufruf und aufklappbare Kontext-Zeilen mit den Prompt-Abschnitten und den Tools, die dem Modell angeboten wurden. Wenn der Plan steht, startest du eine Unterhaltung mit einem Profil, das die gewünschten Bearbeitungs- und Test-Grants hat, oder wechselst dorthin.

## Sub Agents

Ein Sub Agent ist ein Profil, an das ein Agent Arbeit übergibt. Du startest ihn nicht in einer
Unterhaltung: der Tab **Sub agents** des Projekts legt ihn an, ein Agent ruft ihn mit dem Tool
`delegate` auf, und die Antwort kommt als Ergebnis dieses Tool-Aufrufs zurück.

| Feld | Was es steuert |
| --- | --- |
| Name und Beschreibung | Wie das Profil im Projekt und in der Erinnerung des Kindes erscheint |
| Modell und Thinking-Level | Worauf der Sub Agent läuft, solange der Aufruf beides nicht überschreibt |
| Allowed models | Die Modelle, auf die ein `delegate`-Aufruf wechseln darf |
| System prompt append, Instructions | Der eigene Text des Kindes, getrennt vom App-Prompt und vom aufrufenden Agent |
| Tool-Grants | Alle Tools oder genau die, die dieser Sub Agent nutzen darf |
| Callable by | Welche Agents es in einem `delegate`-Aufruf nennen dürfen: globale und die des Projekts, in dem der Lauf stattfindet |

Was ein `delegate`-Aufruf tut:

- Er wartet auf die letzte Nachricht des Kindes und gibt sie als Tool-Ergebnis zurück. Aufrufe
  in derselben Runde laufen parallel, drei Kinder können also gleichzeitig arbeiten.
- `mode: "verify"` tauscht die Grants des Kindes gegen ein festes rein lesendes Set — `read`,
  `grep`, `find`, `ls`, `git`, `web_fetch` und `snapshots` (nur auflisten; ein Restore wird
  abgelehnt). Ein Tool, das später dazukommt oder dem Profil gewährt wird, gilt nicht als
  lesend, bevor es jemand beurteilt hat; der Modus verengt also, statt zu vertrauen.
- `worktree: true` startet den Sub Agent in einem neuen Git-Worktree auf einem eigenen Branch. Das
  Ergebnis nennt Pfad und Branch; gemergt wird von dir.
- `todoId` hängt den Fortschritt des Kindes unter ein Item der Todo-Liste dieser Unterhaltung,
  sichtbar im Panel **Todos**.
- Ein Sub Agent bekommt nie `ask_user` oder `delegate`: es kann dich nichts fragen und keine weiteren
  Kinder starten. Sein Prompt sagt ihm dasselbe.

Das Panel **Sub agents** einer Unterhaltung listet ihre Kinder direkt neben dem Transcript des
Parents: eine Zeile pro Kind mit Name, Modell, Status und der Zeit, die es schon arbeitet. Ein
laufendes Kind zählt seine Dauer im Panel hoch, und ein Kind, das auf deine Freigabe oder Antwort
wartet, sagt `waiting`. Eine Zeile klappt den Chat des Kindes auf; fertige Kinder liegen eingeklappt
im Abschnitt **Finished** ganz unten, damit oben bleibt, was noch läuft.

Jeder Sub Agent ist ein eigener Modellaufruf, bezahlt von dem Konto, auf das sein Modell geroutet ist. Ein
Verify-Sub-Agent auf einem günstigeren Modell ist der billige Weg zu einem zweiten Blick; es kostet,
was dieses Modell kostet.

## Profile und Überschreibungen pro Unterhaltung

Ein **Profil** nutzt du für eine dauerhafte Rolle, die du wiederverwendest. Die **Steuerelemente pro Unterhaltung** nutzt du für eine vorübergehende Änderung von Modell oder Thinking-Level. Welches Konto zahlt, ist keines von beidem: Die Route des Modells entscheidet.
