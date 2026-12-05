---
title: Tools
description: Wo Cake-Tools ausgeführt werden und wie die Grants eines Agent funktionieren.
sidebar:
  order: 11
  label: Tools
---

Jeder Agent bekommt entweder alle Tools, die dort verfügbar sind, wo die Unterhaltung läuft, oder genau die ausgewählten Grants. Tools, die einen Container brauchen, setzen ein Environment voraus; Tools ohne Umgebung laufen in beiden Fällen.

## Was wo läuft

| Tool | Unterhaltung mit Environment | Unterhaltung ohne |
| --- | --- | --- |
| `read` | Liest über pi-env im Container des Environments | Nicht verfügbar |
| `write` | Schreibt über pi-env im Container des Environments | Nicht verfügbar |
| `edit` | Ändert über pi-env im Container des Environments | Nicht verfügbar |
| `bash` | Läuft über pi-env im Container des Environments | Nicht verfügbar |
| `grep` | Sucht passende Zeilen mit `rg` oder mit `grep`, wenn `rg` fehlt | Nicht verfügbar |
| `find` | Findet Dateien und Verzeichnisse nach Name, Typ und Tiefe | Nicht verfügbar |
| `ls` | Listet Einträge mit Typ und Größe | Nicht verfügbar |
| `git` | Liest Status, Historie, Diffs, Dateihistorie, Branches und Remotes | Nicht verfügbar |
| `web_fetch` | Ruft eine öffentliche URL ab, wenn es gewährt ist | Verfügbar als Tool ohne Umgebung |
| `web_search` | Sucht im Web über das konfigurierte Backend und liefert pro Treffer Titel, URL und Snippet | Verfügbar als Tool ohne Umgebung |
| `codemode` | Führt JavaScript in einer QuickJS-Sandbox aus; Skripte können nur die Tools aufrufen, die dieser Unterhaltung angeboten werden | Verfügbar, aber Skripte können nur die Tools aufrufen, die dieser Unterhaltung angeboten werden |
| `ask_user` | Stellt eine blockierende Frage im Chat und wartet auf eine Antwort | Verfügbar als Tool ohne Umgebung |
| `todo_update` | Schreibt die Aufgabenliste der Unterhaltung, in Reihenfolge, mit den Checks der einzelnen Items und optional der Delegation des Sub Agents, dem ein Item gehört | Verfügbar; die Liste hängt an keinem Container |
| `todo_complete` | Führt die Checks eines Items im Container des Environments aus, schreibt die Outcome-Notiz und ist der einzige Weg zu `done` | Nur für ein Item ohne Checks; mit Checks wird es abgelehnt |
| `snapshots` | Listet die Snapshots pro Turn und holt einen Turn zurück, ganz oder nach Pfad | Nicht verfügbar |
| `render` | Macht aus einem Bild, einem SVG oder einer PDF-Seite im Projekt etwas, das das Modell ansehen kann | Nicht verfügbar |
| `state` | Pinnt einen kurzen Block aus Entscheidungen, offenen Fragen und Sackgassen, der in jedem Turn erneut erscheint | Verfügbar als Tool ohne Umgebung |
| `artifact_send` | Kopiert eine Datei aus dem Projekt oder einen Text als Artefakt in die Unterhaltung, mit Vorschau und Download | Nicht verfügbar |
| `delegate` | Gibt eine abgeschlossene Aufgabe an einen Sub Agent des Projekts und wartet auf seine Antwort | Verfügbar; der Sub Agent hat nur, was sein eigener Projekt bietet |

Ein pi-env-Daemon im Container des Environments führt Datei- und Shell-Operationen aus. Die rein lesenden Tools `grep`, `find`, `ls` und `git` lösen Pfade innerhalb von `/home/dev/workspace` auf, nutzen argv statt zusammengesetzter Shell-Befehle und begrenzen ihre Ausgabe. `git` akzeptiert nur `status`, `log`, `diff`, `show`, `blame`, `branch` und `remote`; es lehnt Optionen ab, die schreiben, auf Pfade außerhalb zugreifen oder Befehle ausführen können. Branch- und Remote-Operationen sind auf rein lesendes Auflisten und Nachschlagen beschränkt. Cake veröffentlicht für keinen Tool-Aufruf einen Container-Port. Das Projekt-Container tritt weder dem Datenbank-Netz noch dem Docker-Socket-Proxy oder dem Secrets-Netz bei.

`bash` hat zwei Modi. Standardmäßig wartet es auf den Befehl und gibt seine Ausgabe zurück. Mit `background: true` wird der Befehl ein Job: der Aufruf antwortet sofort mit einer Job-ID, der Befehl läuft weiter, und seine Ausgabe kommt als Nachricht in den Chat, wenn er fertig ist. Ein Job wird nach einem Neustart des Backends nicht fortgesetzt, denn einen Befehl erneut auszuführen, dessen Seiteneffekte schon passiert sind, ist schlimmer, als seine Ausgabe zu verlieren.

Eine Unterhaltung ohne Environment bekommt nur Tools ohne Umgebung, derzeit `web_fetch`, `web_search`, `codemode` und `ask_user`; er ist keine Shell auf dem Host oder im Container und kann keine Coding-Tools auf eines der beiden Dateisysteme anwenden. Der Code-Modus selbst hat keinen Zugriff auf Dateisystem, Shell oder Netzwerk: JavaScript kann die Tools, die der Unterhaltung angeboten werden, nur als `tools.<name>(args)` aufrufen. Es kann kein Tool aufrufen, das der Agent nicht erhalten hat oder das die Unterhaltung nicht anbieten kann. Der Code-Modus kann keine Modellaufrufe machen. `web_fetch` lehnt private Adressen ab, damit es nicht als Proxy in das private Netz der Installation dient. Es liest eine URL, die du schon kennst.

`web_search` fragt ein Such-Backend und liefert pro Treffer einen Titel, eine URL und ein Snippet. Es nimmt `query`, ein optionales `count` von eins bis zehn (Standard: fünf) und ein optionales `freshness` mit `day`, `week`, `month` oder `year`. Das Backend wählt die Installation in **Settings → Application**:

- **Brave Search API** verbraucht einen Schlüssel, der auf der Seite **Keys** als **Brave Search key** hinterlegt wird. Der Schlüssel wird beim Speichern mit einer Suche geprüft, damit ein Tippfehler dort abgelehnt wird und nicht erst bei der ersten Suche.
- **SearXNG** verbraucht die Basis-URL deiner eigenen Instanz. Aktiviere in ihrer `settings.yml` das Ausgabeformat `json`; das Tool fragt `/search?format=json` und kann eine HTML-Seite nicht lesen.

Solange nichts konfiguriert ist, wird das Tool keinem Agent angeboten, egal was seine Grants sagen, denn eine Suche, die nicht laufen kann, ist schlechter als ein fehlendes Tool. Grants funktionieren wie bei jedem anderen Tool: ein Agent mit allen Tools bekommt `web_search`, sobald ein Backend existiert, ein eingeschränkter Agent braucht den Grant. Ist das Backend aus, verschwindet das Tool ab dem nächsten Turn und kommt zurück, sobald es eingeschaltet wird. Schlüssel und Adresse können nicht durchsickern: die Suche macht das Backend, der Container des Environments erreicht den Suchanbieter nie.

`web_search` ändert nichts, deshalb darf eine `verify`-Delegation es nutzen: ein Sub Agent, der Arbeit prüft, kann das Web lesen, aber weiterhin nicht schreiben, ändern oder eine Shell starten.

## Agents konfigurieren

Die Tools der Registry werden beim Start automatisch in den Katalog synchronisiert. **Build**, **Plan** und **Explore** werden einmal für die Installation angelegt und jedas Projekt sieht sie: **Build** ist der Standard mit allen Tools, **Plan** erhält `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` und `todo_update` plus die lesende und anlegende Hälfte das Projekt-Tools, und **Explore** ist ein rein lesender Sub Agent. Ein neuer Projekt bekommt kein eigenes Paar.

Im Tab **Agents** des Projekt:

1. Wähle ein Profil aus oder lege mit **New agent** eines an.
2. Lass **All tools available here** eingeschaltet, damit alle Tools angeboten werden, die in diesem Projekt laufen können.
3. Oder schalte es aus und wähle einzelne Grants. Der globale **Plan**-Agent erhält genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user`, `todo_update`, `project_read`, `project_item_add` und `project_link`, und eine Kopie davon in einem Projekt sollte nicht mehr bekommen. Er erhält nicht `write`, `edit`, `bash`, `codemode` oder `todo_complete`: die Completion ist das Gate, das die Checks im Container ausführt. Ein Implementierungs-Agent braucht unter Umständen zusätzlich `write`, `edit`, `bash` und `todo_complete`.
4. Speichere das Profil, um seine Grants zu schreiben. Nutze `ask_user`, wenn eine blockierende Entscheidung die Eingabe der Person braucht; wähle bei Bedarf 2–6 kurze Optionen und erlaube standardmäßig freien Text.

In einer Unterhaltung, die mit **Run in → Nowhere** gestartet wurde, bleiben `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` und `git` sichtbar, sind für den Agent aber nicht verfügbar: es gibt keinen Container, in dem sie laufen könnten. Deaktivierte Umgebungs-Tools werden einem Run nie angeboten, auch wenn ein alter Grant sie nennt. Der Code-Modus bleibt dort verfügbar, seine Skripte können aber nur Tools aufrufen, die der Run anbietet und die der Agent erhalten hat.

```text
harness registry
        ↓ automatic startup sync
agent profile: all available tools, or selected grants
        ↓ remove environment-backed tools when no container is available
tools offered to the conversation
        ↓
tool call shown in the live transcript
```

Provider-Rechte sind davon getrennt: **Settings → Providers** verwaltet die Konten und die eine Modellliste, nicht Tools. Ein Wechsel des Modells in einer Unterhaltung ändert keine Tool-Grants.

## Was noch nicht angebunden ist

MCP-Server werden einmal für die ganze Installation unter **Settings → MCP** beschrieben, mit ihren Anmeldemethoden; ein Projekt aktiviert die, die er nutzt, und jeder Agent wählt daraus, wie bei Tools. Die Tools eines freigegebenen Servers bekommt der Run als `mcp__<server>__<tool>`. Freigegebene Skills nennt der Reminder des Turns, und der Agent liest sie mit dem `skill`-Tool. Die oben beschriebenen implementierten Tools führen aus, was dort steht, und erscheinen im Chat-Transcript.
