---
title: Tools
description: Wo Cake-Tools ausgeführt werden und wie die Grants eines Agent funktionieren.
sidebar:
  order: 10
  label: Tools
---

Jeder Agent bekommt entweder alle in seinem Workspace verfügbaren Tools oder genau die ausgewählten Grants. Tools, die einen Container brauchen, setzen einen Workspace-Container voraus; Tools ohne Umgebung laufen auch in General.

## Was wo läuft

| Tool | Workspace mit Container | Workspace General |
| --- | --- | --- |
| `read` | Liest über pi-env im Workspace-Container | Nicht verfügbar |
| `write` | Schreibt über pi-env im Workspace-Container | Nicht verfügbar |
| `edit` | Ändert über pi-env im Workspace-Container | Nicht verfügbar |
| `bash` | Läuft über pi-env im Workspace-Container | Nicht verfügbar |
| `grep` | Sucht passende Zeilen mit `rg` oder mit `grep`, wenn `rg` fehlt | Nicht verfügbar |
| `find` | Findet Dateien und Verzeichnisse nach Name, Typ und Tiefe | Nicht verfügbar |
| `ls` | Listet Einträge mit Typ und Größe | Nicht verfügbar |
| `git` | Liest Status, Historie, Diffs, Dateihistorie, Branches und Remotes | Nicht verfügbar |
| `web_fetch` | Ruft eine öffentliche URL ab, wenn es gewährt ist | Verfügbar als Tool ohne Umgebung |
| `codemode` | Führt JavaScript in einer QuickJS-Sandbox aus; Skripte können nur die Tools aufrufen, die dieser Unterhaltung angeboten werden | Verfügbar, aber Skripte können nur die Tools aufrufen, die General anbietet |
| `ask_user` | Stellt eine blockierende Frage im Chat und wartet auf eine Antwort | Verfügbar als Tool ohne Umgebung |
| `todo_update` | Schreibt die Aufgabenliste der Unterhaltung, in Reihenfolge, mit den Checks der einzelnen Items | Verfügbar; die Liste hängt an keinem Container |
| `todo_complete` | Führt die Checks eines Items im Workspace-Container aus und ist der einzige Weg zu `done` | Nur für ein Item ohne Checks; mit Checks wird es abgelehnt |
| `snapshots` | Listet die Snapshots pro Turn und holt einen Turn zurück, ganz oder nach Pfad | Nicht verfügbar |
| `render` | Macht aus einem Bild, einem SVG oder einer PDF-Seite im Workspace etwas, das das Modell ansehen kann | Nicht verfügbar |
| `state` | Pinnt einen kurzen Block aus Entscheidungen, offenen Fragen und Sackgassen, der in jedem Turn erneut erscheint | Verfügbar als Tool ohne Umgebung |
| `delegate` | Gibt eine abgeschlossene Aufgabe an einen Sub Agent des Workspace und wartet auf seine Antwort | Verfügbar; der Sub Agent hat nur, was sein eigener Workspace bietet |

Ein pi-env-Daemon im Workspace-Container führt Datei- und Shell-Operationen aus. Die rein lesenden Tools `grep`, `find`, `ls` und `git` lösen Pfade innerhalb von `/home/dev/workspace` auf, nutzen argv statt zusammengesetzter Shell-Befehle und begrenzen ihre Ausgabe. `git` akzeptiert nur `status`, `log`, `diff`, `show`, `blame`, `branch` und `remote`; es lehnt Optionen ab, die schreiben, auf Pfade außerhalb zugreifen oder Befehle ausführen können. Branch- und Remote-Operationen sind auf rein lesendes Auflisten und Nachschlagen beschränkt. Cake veröffentlicht für keinen Tool-Aufruf einen Container-Port. Der Workspace-Container tritt weder dem Datenbank-Netz noch dem Docker-Socket-Proxy oder dem Secrets-Netz bei.

`bash` hat zwei Modi. Standardmäßig wartet es auf den Befehl und gibt seine Ausgabe zurück. Mit `background: true` wird der Befehl ein Job: der Aufruf antwortet sofort mit einer Job-ID, der Befehl läuft weiter, und seine Ausgabe kommt als Nachricht in den Chat, wenn er fertig ist. Ein Job wird nach einem Neustart des Backends nicht fortgesetzt, denn einen Befehl erneut auszuführen, dessen Seiteneffekte schon passiert sind, ist schlimmer, als seine Ausgabe zu verlieren.

General hat einen Container für Skills, MCP-Server und Benutzer-Terminals, aber sein Agent bekommt nur Tools ohne Umgebung, derzeit `web_fetch`, `codemode` und `ask_user`; er ist keine Shell auf dem Host oder im Container und kann keine Coding-Tools auf eines der beiden Dateisysteme anwenden. Der Code-Modus selbst hat keinen Zugriff auf Dateisystem, Shell oder Netzwerk: JavaScript kann die Tools, die der Unterhaltung angeboten werden, nur als `tools.<name>(args)` aufrufen. Es kann kein Tool aufrufen, das der Agent nicht erhalten hat oder das in General nicht verfügbar ist. Der Code-Modus kann keine Modellaufrufe machen. `web_fetch` lehnt private Adressen ab, damit es nicht als Proxy in das private Netz der Installation dient. Es ruft bekannte URLs ab und führt keine Websuche durch.

## Agents konfigurieren

Die Tools der Registry werden beim Start automatisch in den Katalog synchronisiert. Jeder neue Workspace mit Container startet mit **Build**, einem Standard-Agent, dem alle Tools erlaubt sind, und **Plan**, der `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` und `todo_update` erhält.

Im Tab **Agents** des Workspace:

1. Wähle ein Profil aus oder lege mit **New agent** eines an.
2. Lass **All tools available here** eingeschaltet, damit alle Tools angeboten werden, die in diesem Workspace laufen können.
3. Oder schalte es aus und wähle einzelne Grants. Der Agent **Plan** neuer Workspaces erhält genau `read`, `grep`, `find`, `ls`, `git`, `web_fetch`, `ask_user` und `todo_update`. Er erhält nicht `write`, `edit`, `bash`, `codemode` oder `todo_complete`: die Completion ist das Gate, das die Checks im Container ausführt. Ein Implementierungs-Agent braucht unter Umständen zusätzlich `write`, `edit`, `bash` und `todo_complete`.
4. Speichere das Profil, um seine Grants zu schreiben. Nutze `ask_user`, wenn eine blockierende Entscheidung die Eingabe der Person braucht; wähle bei Bedarf 2–6 kurze Optionen und erlaube standardmäßig freien Text.

In General bleiben `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` und `git` sichtbar, sind für den Agent aber nicht verfügbar, obwohl sein Container existiert. Deaktivierte Umgebungs-Tools werden einem Run nie angeboten, auch wenn ein alter Grant sie nennt. Der Code-Modus bleibt dort verfügbar, seine Skripte können aber nur Tools aufrufen, die General anbietet und die der Agent erhalten hat.

```text
harness registry
        ↓ automatic startup sync
agent profile: all available tools, or selected grants
        ↓ remove environment-backed tools in General or when no container is available
tools offered to the conversation
        ↓
tool call shown in the live transcript
```

Provider-Rechte sind davon getrennt: Der Tab **Providers** steuert Keys und Modelle, nicht Tools. Ein Wechsel von Modell oder Key in einer Unterhaltung ändert keine Tool-Grants.

## Was noch nicht angebunden ist

Dass MCP-Server und Skill-Grants Runs erreichen, ist geplant. Auch die Websuche ist geplant. Eine passende Konfiguration zu speichern heißt nicht, dass der heutige Run sie genutzt hat. Die oben beschriebenen implementierten Tools führen aus, was dort steht, und erscheinen im Chat-Transcript.
