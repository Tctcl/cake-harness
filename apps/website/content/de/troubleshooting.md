---
title: Wenn etwas nicht klappt
description: Was du bei Problemen tun kannst.
---

## Die Desktop-App erreicht den Server nicht

Öffne dieselbe Adresse im Browser. Klappt das auch nicht, ist der Server aus oder die Adresse falsch. Klappt es dort, wähle im Tray-Menü **Switch Hub URL...** und gib die Adresse noch einmal ein, mit `https://` davor.

## „Something went wrong“ direkt nach dem Anmelden

Das ist ein Fehler in Alpha 1 und Alpha 2 des Servers. [Aktualisiere den Server](/de/docs/updating/) und lade die Seite neu.

## Cake fragt nach einem Setup token

Der Server ist neu und hat noch kein Konto. Das Token steht im Log. Mehr dazu unter [Server einrichten](/de/docs/server/#5-konto-anlegen).

## Passwort vergessen

Der Admin deines Servers kann dir in den Admin-Einstellungen einen Link erstellen. Öffne ihn und wähle ein neues Passwort.

## Der Agent antwortet nicht

1. Prüfe, ob **Pause All** eingeschaltet ist.
2. Öffne **Settings**, dann **API keys**, und teste deinen Key.
3. Sieh auf der Website deines Anbieters nach, ob du noch Guthaben hast.

## Mein Computer wird als offline angezeigt

- Ist er an und wach?
- Läuft Cake im Tray?
- Ist er mit diesem Server verbunden? Das siehst du unter **Environments**.

Hilft das alles nicht, trenne ihn mit **Revoke** und [verbinde ihn neu](/de/docs/connect-computer/).

## Mein Coding-Tool fehlt in der Liste

Starte das Tool auf diesem Computer einmal im Terminal und melde dich dort an. Starte danach Cake auf dem Computer neu.

## Am Handy kommen keine Benachrichtigungen an

- Öffne **Settings**, dann **Alerts & look**, und sieh nach, ob dieses Gerät eingeschaltet ist.
- Öffne Cake auf dem iPhone über den Home-Bildschirm, nicht in Safari.
- Prüfe die Einstellungen für Benachrichtigungen auf deinem Handy.

## Immer noch ein Problem?

Frag auf [Discord](https://discord.gg/8jUj3m6ceK) oder öffne ein [Issue auf GitHub](https://github.com/Tctcl/cake-harness/issues). Schreib dazu, was du gemacht hast, was passiert ist und welche Version du nutzt. Lass Keys und Passwörter weg.
