---
title: Desktop-App installieren
description: Lade Cake für Windows, macOS oder Linux herunter und verbinde es mit deinem Server.
---

Cake läuft auch im Browser. Die Desktop-App bringt dazu ein Symbol im Tray, einen Schalter für Pause All, der immer da ist, und einen einfachen Weg, Agenten auf diesem Computer arbeiten zu lassen.

## Herunterladen

Die Datei für dein System findest du im [Download-Bereich](/de/#download).

- **Windows:** `Cake.Setup.0.1.0.exe`
- **macOS:** `Cake-0.1.0-arm64.dmg`, nur für Macs mit Apple-Chip
- **Linux:** `Cake-0.1.0.AppImage`

## Installieren

Die Alpha ist noch nicht signiert, deshalb warnt dich dein System. Bei einer Datei von unserer GitHub-Seite ist das normal. Bei einer Kopie von woanders solltest du die Warnung ernst nehmen.

**Windows.** Starte die Datei. Meldet ein blaues Fenster, dass der Computer durch Windows geschützt wurde, wähle **Weitere Informationen** und dann **Trotzdem ausführen**.

**macOS.** Öffne die Datei und zieh Cake in den Ordner Programme. Weigert sich macOS, die App zu öffnen, geh in den **Systemeinstellungen** zu **Datenschutz & Sicherheit**, scroll nach unten und wähle **Dennoch öffnen**.

**Linux.** Mach die Datei ausführbar und starte sie:

```bash
chmod +x Cake-0.1.0.AppImage
./Cake-0.1.0.AppImage
```

## Mit deinem Server verbinden

Beim ersten Start fragt Cake nach der Adresse deines Servers. Gib dieselbe Adresse ein wie im Browser, zum Beispiel `https://cake.example.com`, und melde dich an.

Willst du später zu einem anderen Server wechseln, klick mit der rechten Maustaste auf das Symbol im Tray und wähle **Switch Hub URL...**. „Hub“ heißt in Cake der Server.

## Gut zu wissen

- Schließt du das Fenster, läuft Cake im Tray weiter. Mit **Quit** beendest du es dort ganz.
- **Open at login** im selben Menü startet Cake zusammen mit deinem Computer.

Weiter geht es mit [Agenten auf deinem Computer](/de/docs/connect-computer/).
