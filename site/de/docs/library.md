---
title: Die Library
description: Die Pantry durchsuchen und Agents, Sub Agents, Skills und MCP-Server installieren und aktuell halten.
sidebar:
  order: 18
  label: Library
---

Die Library ist der Ort, an dem Cake aus der Pantry liest, der veröffentlichten
Sammlung von Agent-Profilen, Sub Agents, Skills, MCP-Servern und Recipes.
**Settings → Library** listet, was die Pantry enthält, beschreibt jeden Eintrag und
installiert den gewählten als eigenes Cake-Objekt. Installieren kopiert den Eintrag;
es verbindet die beiden nicht.

## Durchsuchen

Jede Karte nennt die Art, die Version und ein Trust-Badge:

- **First-party** — von den Maintainern der Pantry veröffentlicht.
- **Verified** — von jemand anderem veröffentlicht, in den Versionen, die die Maintainer geprüft haben.
- **Community** — alles andere.

Ein Eintrag, der im Environment, in dem er benutzt wird, Code ausführt, sagt das auf
seiner Karte. Ein Klick öffnet README, verfügbare Versionen, Autor, Lizenz, den Link
zur Veröffentlichung und was der Eintrag braucht: Binaries, Environment-Variablen und
die Auth-Methoden, die ein MCP-Server unterstützt. Die Suche filtert nach Namen, die
Arten über der Liste grenzen weiter ein.

## Installieren

Was der Eintrag wird, hängt von seiner Art ab.

| Eintrag | wird |
| --- | --- |
| Agent | ein globaler Agent mit seinen Instructions und Tool-Grants |
| Sub Agent | ein globaler Sub Agent |
| Skill | ein Skill mit den mitgelieferten Dateien |
| MCP-Server | ein Server für die ganze Installation mit seinen Auth-Methoden, **nicht** verbunden |
| Recipe | noch nichts — Recipes kommen später |

Cake lädt die Dateien der gewählten Version und prüft jede Prüfsumme, bevor etwas
gespeichert wird; eine Abweichung bricht die Installation ab. Modell- und
Thinking-Hints aus dem Manifest werden nur übernommen, wenn ein Modell dieses Namens
in deiner Installation existiert, sonst bekommt der Agent die Vorgaben.

Ein Eintrag, der Code ausführt oder nicht first-party ist, fragt zuerst: ein Dialog
nennt den Grund, und die Installation läuft nur nach Bestätigung weiter. Ein
installierter MCP-Server ist noch nicht verbunden — öffne **Settings → MCP**, wähle
den Server und drücke Connect mit dem Credential, das er benutzen soll.

:::note
Die Dateien eines Skills werden mit dem Skill gespeichert. Nichts kopiert sie bisher
in ein Environment, ein Skill gibt einem Agent also seine Instructions, aber nicht
seine Skripte.
:::

## Installiert und Updates

Der Tab **Installed** listet, was diese Installation aus der Pantry und aus Dateien
übernommen hat, mit Version und dem Trust zum Zeitpunkt der Installation. Veröffentlicht
die Pantry eine neuere Version, sagt die Zeile das, zeigt den Changelog-Eintrag und
eine Zusammenfassung der Änderungen und bietet **Update** oder **Stay**. Ein Update
ersetzt, was der Library gehört — Instructions, Prompt, Dateien, Tools, Requirements,
Auth — und lässt deine eigenen Änderungen stehen. **Stay** ändert nichts; es blendet
den Hinweis für diesen Eintrag nur aus.

## Export, Import und Quellen

**Export** schreibt einen installierten Agent, Sub Agent, Skill oder MCP-Server in eine
JSON-Datei, die das Manifest und jede Datei eingebettet enthält. **Import a bundle**
installiert eine solche Datei. Eine Datei erhebt keinen Trust-Anspruch, ein Import
zeigt also immer zuerst die Bestätigung.

Der Tab **Sources** enthält den Index, aus dem Cake liest. Der Index der Pantry ist
standardmäßig dabei; du kannst einen weiteren im selben Format hinzufügen, einen
selbst hinzugefügten entfernen und **Only show items the pantry itself publishes**
einschalten, um Community-Einträge aus der Liste auszublenden. Eine Quelle, die sich
nicht lesen lässt, wird neben der Liste gemeldet und lässt die Seite nicht scheitern.

## Recipes

Ein Recipe beschreibt eine Menge von Agents, Skills, MCP-Servern und Checks, und eine
Installation würde das alles auf einmal einrichten. Cake listet und liest Recipes
heute und kann sie nicht installieren; das kommt später.
