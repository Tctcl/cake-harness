---
title: Upgrade
description: Cake mit dem Installer aktualisieren oder zurückrollen und wissen, welcher Zustand erhalten bleibt.
sidebar:
  order: 14
  label: Upgrade
---

Du aktualisierst Cake, indem du seinen Installer erneut ausführst. Derselbe Weg holt die Deployment-Dateien, aktualisiert `CAKE_VERSION` und die Image-Einstellungen, zieht die ausgewählten Images und legt den Stack neu an.

## Production

Ein bestimmtes Release installieren:

```bash
sudo /opt/cake-harness/install.sh --version 0.2.0
```

Oder bewusst das neueste Release auflösen und pinnen:

```bash
sudo /opt/cake-harness/install.sh --version latest
```

Production-Images nutzen nach dem Auflösen genaue Versionen `X.Y.Z`. Ein späteres Release ändert die laufende Installation nicht, bis du sie aktualisierst.

## Staging

Aktualisiere den Checkout und führe den Installer erneut aus:

```bash
cd cake-harness
git pull
sudo bash deploy/install.sh --channel staging
```

Staging folgt dem beweglichen Tag `staging`. `CAKE_VERSION` bleibt leer, weil es kein festes Release zum Vergleichen gibt. Wenn du `--channel` weglässt, bleibt auch der bereits in der `.env` eingetragene Channel erhalten.

## Was ein Upgrade erhält

- `/var/lib/cake-harness/.env`, einschließlich Datenbankpasswort, `SECRET_KEY` und `CIPHERGATE_TOKEN`;
- der Zertifikatszustand von Traefik;
- Datenbank und Keyfile des Secrets-Store;
- `workspaces/`, `backups/` und die Datei mit den Zugangsdaten des ersten Starts, falls du sie noch nicht gelöscht hast;
- das benannte Volume `cake_postgres-data`;
- das Owner-Konto und sein Passwort.

Dateien unter `/opt/cake-harness` sind Deployment-Code und werden ersetzt. Lege dort keinen lokalen Zustand ab.

## Vor dem Upgrade sichern

Cake führt derzeit keine automatischen Backups oder Wiederherstellungen aus. Erstelle vor einem Upgrade einen logischen Postgres-Dump:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml exec -T postgres \
  pg_dump -U cake -d cake > pre-upgrade.sql
```

Sichere auch Datenbank und Keyfile des Secrets-Store und bewahre das Keyfile getrennt von anderem Backup-Material auf. Das Kopieren eines laufenden Postgres-Datenverzeichnisses ist kein sicherer Ersatz für `pg_dump`.

## Rollback

Wenn zwischen den Releases keine inkompatible Schema-Migration liegt, führst du den Installer mit der älteren Version erneut aus:

```bash
sudo /opt/cake-harness/install.sh --version 0.1.0
```

**Lass kein älteres Backend gegen ein neueres Schema laufen.** Migrationen laufen vorwärts. Wenn das neuere Release die Datenbank migriert hat, spiele den Dump von vor dem Upgrade ein, statt an Ort und Stelle herunterzustufen.

Stoppe die App während der Wiederherstellung, lass Postgres aber laufen:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml stop app

docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml exec -T postgres \
  psql -U cake -d cake < pre-upgrade.sql
```

Eine Wiederherstellung in eine Datenbank, die bereits Objekte enthält, kann fehlschlagen oder Zustände vermischen. Für eine vollständige Wiederherstellung nach einem Ausfall spielst du in eine frisch initialisierte Datenbank ein und folgst den Migrationshinweisen des Release.

## Release-Prüfungen sind Hinweise, keine Updates

Das Backend fragt GitHub standardmäßig alle 15 Minuten nach dem neuesten Release. `UPDATE_CHECK_INTERVAL_MS=0` schaltet die Prüfung ab. Die Oberfläche kann melden, dass die Installation zurückliegt, sie lädt das Release aber nicht herunter und spielt es nicht ein.

Die Unit `cake-updater.socket` auf dem Host besitzt `/run/cake/updater.sock`, und der Update-Helper schreibt nach `/var/lib/cake-harness/updater.log`. Ein Update einzuspielen bleibt ein ausdrücklicher Lauf von `install.sh` auf dem Host.
