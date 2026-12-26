---
title: Mitarbeiten
description: Was du vor einem Pull Request wissen solltest.
sidebar:
  order: 5
---

Kleine Korrekturen kannst du direkt als Pull Request schicken. Bei allem, was größer ist, frag bitte vorher auf [Discord](https://discord.gg/8jUj3m6ceK) oder in einem [Issue](https://github.com/Tctcl/cake-harness/issues). Cake lässt vieles mit Absicht weg, und es wäre schade um deine Arbeit.

## Code

- TypeScript im Strict Mode, nur ES-Module, und `node:` vor den Modulen von Node.js.
- Schreib lieber einen kleinen Helfer, bevor du eine Abhängigkeit oder eine neue Schicht einbaust.
- In `apps/web/src` gelten die Farbvariablen. Die CI lehnt Hex-Farben außerhalb der Theme-Dateien ab.

## Wo Vorsicht nötig ist

Änderungen an diesen vier Bereichen brauchen Tests:

1. Daten eines Benutzers und ihre Trennung von anderen
2. Schlüssel und andere Geheimnisse
3. Freigaben und Modi
4. Worker: Koppeln, lokale Policy, Stoppen und Trennen

Wie sie funktionieren, steht unter [Sicherheit im Detail](../security/).

## Vor dem Pull Request

Führ die [Prüfungen](../local-development/#prüfungen) aus. Beschreib dann, was du geändert hast und warum, und welche Befehle du mit welchem Ergebnis ausgeführt hast. Schlüssel, `.env`-Dateien und der Ordner `.cake-data` gehören nie in einen Commit.

Die vollständigen Regeln stehen in [`CONTRIBUTING.md`](https://github.com/Tctcl/cake-harness/blob/main/CONTRIBUTING.md). Cake steht unter der MIT-Lizenz, Beiträge ebenso.
