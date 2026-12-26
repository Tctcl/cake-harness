---
title: Cake im Terminal
description: Starte die Terminal-App, melde dich an und lern die wichtigsten Befehle.
---

Die Terminal-App zeigt dieselben Chats wie die anderen Geräte. Einen fertigen Download gibt es noch nicht, du startest sie aus dem Quellcode. Dafür brauchst du [Node.js](https://nodejs.org) ab Version 22 und [pnpm](https://pnpm.io).

## Starten

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
pnpm tui -- --hub https://cake.example.com
```

Nimm in der letzten Zeile deine eigene Adresse. Beim ersten Mal fragt Cake nach Benutzername und Passwort.

## Befehle

Schreib eine Nachricht und drück Enter, um sie abzuschicken. Eine Zeile, die mit `/` beginnt, ist ein Befehl:

| Befehl | Was er macht |
| --- | --- |
| `/new` | Neuen Chat anfangen |
| `/threads` | Zu einem anderen Chat wechseln |
| `/env` | Computer auswählen, auf dem gearbeitet wird |
| `/models` | Modell auswählen |
| `/ask`, `/plan`, `/build` | Modus wechseln |
| `/diff` | Änderungen anzeigen |
| `/approve` | Den letzten Plan freigeben |
| `/help` | Alle Befehle und Tasten anzeigen |
| `/quit` | App beenden |

`Alt+P` pausiert jeden Agenten auf jedem Gerät.
