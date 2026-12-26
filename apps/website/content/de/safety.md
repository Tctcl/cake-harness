---
title: Freigaben und Sicherheit
description: Wie Cake fragt, bevor es etwas tut, und wie du alles stoppst.
---

Agenten machen Fehler. Deshalb entscheidest in Cake du, was wirklich passiert.

## Wann Cake fragt

Im Modus **Build** fragt ein Agent, bevor er einen Befehl ausführt oder Dateien ändert, außer du hast das für den Computer erlaubt. **Ask** und **Plan** können nichts ändern.

![Ein Chat, in dem ein Agent vor einem Befehl nachfragt](/docs/approval.png)

Du hast drei Möglichkeiten:

- **Allow once** führt genau das aus, was du siehst. Ändert der Agent auch nur ein Zeichen, muss er neu fragen.
- **Allow for session** erlaubt es auch später in diesem Chat.
- **Deny** lehnt ab. Du kannst einen Grund dazuschreiben, damit der Agent etwas anderes versucht.

## Wie du entscheidest

- Lies den Befehl. Verstehst du ihn nicht, frag den Agenten im Chat, was er macht.
- Sei vorsichtig bei allem, was etwas löscht, hochlädt oder installiert.
- Bist du unsicher, lehn ab. Davon geht nichts kaputt.

## Automatisch freigeben

Am Textfeld steht der Schalter **Asks first**. Stellst du ihn auf **Auto-approve**, fragt Cake in diesem Chat bei Routinedingen nicht mehr nach. Mach das nur bei Arbeit, die du verlieren könntest, und in einem Ordner, in dem sonst nichts liegt.

## Alles stoppen

**Pause All** stoppt jeden Agenten auf jedem Computer. Den Knopf findest du in der App, am Handy und im Tray-Menü der Desktop-App. Bis du fortsetzt, startet nichts Neues.

## Was Agenten lesen

Eine Website oder eine Datei kann Text enthalten, der einem Agenten Befehle geben will. Cake behandelt solchen Text als Information. Er kann nicht ändern, was ein Agent darf. Täuschen lässt sich ein Agent trotzdem, also lies, was du freigibst.
