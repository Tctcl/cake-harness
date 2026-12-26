---
title: Agenten auf deinem Computer
description: Verbinde einen Computer, wähle den Ordner und leg fest, was Agenten dort dürfen.
---

Ein Agent kommt nur an Dateien auf einem Computer, den du verbunden hast. Dein Computer baut die Verbindung zum Server selbst auf, am Router musst du nichts ändern.

## Mit der Desktop-App

1. Öffne Cake auf diesem Computer und geh auf **Environments**.
2. Wähle **Choose folder** und dann den Ordner mit deinen Projekten. Außerhalb davon können Agenten nicht arbeiten.
3. Wähle **Pair this PC**.

Lässt du Schritt 2 aus, nimmt Cake deinen ganzen Benutzerordner. Ein kleinerer Ordner ist besser.

## Ohne die Desktop-App

So verbindest du auch einen weiteren Server.

1. Öffne Cake im Browser und geh auf **Environments**.
2. Wähle **Pair a worker**. Du bekommst einen sechsstelligen Code und einen Befehl.
3. Wähle dein System, kopier den Befehl und führe ihn auf dem Computer aus, den du verbinden willst.
4. Jetzt zeigen beide Seiten einen Schlüssel. Sind sie gleich, bestätige in Cake. Wenn nicht, brich ab.

Der Code gilt einmal und nur für ein paar Minuten.

## Festlegen, was Agenten dürfen

Unter **Environments** siehst du jeden verbundenen Computer mit seinen Rechten. Am Anfang gilt:

| Recht | Am Anfang |
| --- | --- |
| Dateien lesen | Erlaubt |
| Dateien ändern | Fragt dich |
| Befehle ausführen | Fragt dich |
| Andere Tools nutzen (MCP) | Fragt dich |
| Browser oder Desktop steuern, Netzwerk nutzen | Aus |

Lass die letzte Zeile aus, solange du sie nicht brauchst.

## Verbindung trennen

Wähle neben dem Computer **Revoke**. Die Verbindung endet sofort, und was ein Agent dort gerade ausführt, wird gestoppt.
