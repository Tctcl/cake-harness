---
title: Cake aktualisieren
description: Bring den Server und die Desktop-App auf den neuesten Stand.
---

## Der Server

:::caution
Mach zuerst ein Backup. Während der Alpha kann ein Update etwas kaputt machen oder alte Daten unlesbar machen.
:::

Führe das im Ordner `deploy` aus. Es speichert die Datenbank in eine Datei:

```bash
docker compose exec -T postgres pg_dump -U cake cake > cake-backup.sql
```

Hol dann die neue Version und starte sie:

```bash
git pull
docker compose up -d --build
```

Deine Chats und Einstellungen liegen außerhalb der Container und bleiben erhalten, wenn die Container ersetzt werden. Führe nie `docker compose down -v` aus, denn `-v` löscht sie.

## Die Desktop-App

Lade die neueste Datei aus dem [Download-Bereich](/de/#download) und installiere sie über die alte. Du bleibst angemeldet.

Während der Alpha bemerkt **Check for updates...** im Tray-Menü neue Alpha-Versionen nicht. Sieh stattdessen im Download-Bereich nach.

## Handy und Browser

Sie werden zusammen mit dem Server aktualisiert. Sieht etwas veraltet aus, schließ Cake und öffne es neu.

## Die Terminal-App

Im Ordner `cake-harness`:

```bash
git pull
pnpm install
pnpm build
```
