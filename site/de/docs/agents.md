---
title: Agents
description: Agent-Profile in Cake konfigurieren und einen rein lesenden Plan-Agent mit eigenem System prompt append und eigenen Tool-Grants bauen.
sidebar:
  order: 8
  label: Agents
---

Ein Agent ist ein wiederverwendbares Profil in einem Workspace. Mit Profilen kann dasselbe Pi-Harness als Builder, Reviewer, Researcher oder Planer arbeiten. Jeder Agent bekommt zuerst den Basis-System-Prompt der Anwendung; du bearbeitest ihn unter **Settings → Application settings**.

## Einstellungen eines Profils

| Einstellung | Was sie steuert |
| --- | --- |
| Name und Beschreibung | Wie das Profil beim Start einer Unterhaltung erscheint |
| Modell | Das Modell, das das Profil nutzt; es muss vom Workspace erlaubt und von einem verknüpften Provider-Key angeboten werden |
| Provider-Key | Der [Provider](../providers/)-Key, der Aufrufe bezahlt, oder der Standard des Workspace |
| Thinking-Level | `off`, `low`, `medium`, `high`, `xhigh` oder `max` |
| System prompt append | Zusätzlicher Kontext oder eine Persönlichkeit, die nach Cakes Basis-System-Prompt angehängt wird |
| Instructions | Dauerhafte Anweisungen für die Arbeit des Agent |
| Tool-Grants | Alle verfügbaren Tools oder genau die Capabilities, die dieses Profil nutzen darf |

Ein Modell oder ein Key, das der Workspace nicht zulässt, wird beim Speichern des Profils abgelehnt. Cake fällt nicht stillschweigend auf ein fremdes Credential zurück. Wenn kein Provider-Key einen Agent erreicht, fügst du unter **Settings → Credentials** einen hinzu, verknüpfst ihn unter **Providers** und wählst ein erlaubtes Modell.

Nach dem Basis-Prompt folgen der System prompt append und die Instructions des Agent. Neue Agents starten mit einem leeren Anhang. Eine Änderung am Profil schreibt frühere Nachrichten im Transcript nicht um; für eine Änderung in einem einzelnen Chat nutzt du die Steuerelemente der Unterhaltung für Modell, Thinking-Level und Key.

## Beispiel: ein Plan-Agent

Dieses Profil untersucht Code und öffentliche Dokumentation und gibt dann einen Plan zurück. Seine Grants sind strikt lesend; es kann keine Dateien ändern, keine Shell-Befehle ausführen und den Code-Modus nicht nutzen.

### 1. Profil anlegen und Tools auswählen

Neue Workspaces mit Container enthalten bereits ein Profil **Plan** mit genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` und `todo_update`. Für ein eigenes Profil öffnest du **Agents**, wählst **New agent** und nennst es **Plan**. Schalte **All tools available here** aus und vergib nur diese acht Tools. Vergib nicht `write`, `edit`, `bash` oder `codemode`.

Der Tool-Katalog der Registry wird beim Start synchronisiert, ein manueller Sync-Schritt entfällt. Andere Agents im selben Workspace können unabhängig davon Bearbeitungs- und Shell-Tools behalten.

### 2. Laufzeit-Einstellungen wählen

Nimm eine Beschreibung wie „Code ansehen und planen, ohne Dateien zu ändern“. Wähle das Modell, das Thinking-Level und den Provider-Key, die Planungs-Unterhaltungen nutzen sollen. Ein höheres Thinking-Level kann nützlich sein, ist aber nicht nötig.

### 3. System prompt append ergänzen

Der gemeinsame Basis-Prompt von Cake beschreibt das Harness und seine Grenzen bereits. Die Rolle dieses Plan-Agent trägst du in **System prompt append** ein:

```text
You are Plan, a read-only software planning agent.

Inspect the relevant code and configuration before proposing changes. Use read,
grep, find, and ls to examine the workspace; use git only for status, history,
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
Unterhaltung: der Tab **Sub agents** des Workspace legt ihn an, ein Agent ruft ihn mit dem Tool
`delegate` auf, und die Antwort kommt als Ergebnis dieses Tool-Aufrufs zurück.

| Feld | Was es steuert |
| --- | --- |
| Name und Beschreibung | Wie das Profil im Workspace und in der Erinnerung des Kindes erscheint |
| Modell und Thinking-Level | Worauf der Sub Agent läuft, solange der Aufruf beides nicht überschreibt |
| Allowed models | Die Modelle, auf die ein `delegate`-Aufruf wechseln darf |
| System prompt append, Instructions | Der eigene Text des Kindes, getrennt vom App-Prompt und vom aufrufenden Agent |
| Tool-Grants | Alle Tools oder genau die, die dieser Sub Agent nutzen darf |
| Callable by | Welche Agents des Workspace es in einem `delegate`-Aufruf nennen dürfen |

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

Das Panel **Sub agents** einer Unterhaltung listet ihre Kinder mit Modell, Status und bisheriger
Ausgabe, direkt neben dem Transcript des Parents.

Jeder Sub Agent ist ein eigener Modellaufruf, bezahlt über denselben Key des Workspace. Ein
Verify-Sub-Agent auf einem günstigeren Modell ist der billige Weg zu einem zweiten Blick; es kostet,
was dieses Modell kostet.

## Profile und Überschreibungen pro Unterhaltung

Ein **Profil** nutzt du für eine dauerhafte Rolle, die du wiederverwendest. Die **Steuerelemente pro Unterhaltung** nutzt du für eine vorübergehende Änderung von Modell, Thinking-Level oder Provider-Key. Die Provider-Regeln des Workspace bilden weiterhin die äußere Grenze für Keys und Modelle.
