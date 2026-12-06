---
title: Konfiguration
description: Referenz für die Installationsdatei von Cake und jede Umgebungsvariable des Backends.
sidebar:
  order: 13
  label: Konfiguration
---

Cake konfiguriert seine Umgebung auf zwei Ebenen:

- `/var/lib/cake-harness/.env` liefert die installationsspezifischen Werte an Docker Compose. Der Installer legt sie mit Modus `0600` an und bewahrt ihre Secrets.
- Der Backend-Prozess liest und validiert seine Umgebung beim Start. Ein ungültiger Wert stoppt den Prozess mit `Invalid environment configuration:` und einer Zeile pro Problem.

Der Installer schreibt bei jedem Lauf Channel, Version und die drei Image-Werte neu. Alle anderen Werte, auch Passwörter und Keys, werden einmal erzeugt und dann nicht angefasst.

## `.env` der Installation

| Schlüssel | Standard- oder generierter Wert | Zweck |
| --- | --- | --- |
| `INSTALL_DIR` | `/opt/cake-harness` | Deployment-Dateien; werden bei Upgrades ersetzt |
| `STATE_DIR` | `/var/lib/cake-harness` | Veränderlicher Zustand; bleibt bei Upgrades erhalten |
| `DOMAIN` | Bei der Erstinstallation erforderlich | Hostname in der Routing-Regel von Traefik und im Zertifikat |
| `CAKE_SSH_HOST` | `DOMAIN` | Öffentlicher Hostname, den Clients für SSH in Environment-Container nutzen |
| `CAKE_SSH_PORT_RANGE` | `22000-22999` | Einschließender TCP-Host-Portbereich, der für SSH in Projekte vergeben wird |
| `ACME_EMAIL` | `admin@$DOMAIN` | Kontaktadresse für Let's Encrypt |
| `POSTGRES_DB` | `cake` | Name der Datenbank |
| `POSTGRES_USER` | `cake` | Benutzer der Datenbank |
| `POSTGRES_PASSWORD` | Erzeugt mit `openssl rand -hex 32` | Datenbankpasswort; wird vom Installer nie neu erzeugt |
| `CAKE_CHANNEL` | `production` | `production` oder `staging`; wird vom Installer neu geschrieben |
| `CAKE_VERSION` | Konkretes Release, bei Staging leer | Version für den Update-Vergleich; wird vom Installer neu geschrieben |
| `CAKE_IMAGE` | `ghcr.io/tctcl/cake-harness:<tag>` | Produkt-Image; wird vom Installer neu geschrieben |
| `CAKE_WORKSPACE_IMAGE` | `ghcr.io/tctcl/cake-harness/workspace:<tag>` | Projekt-Image; wird vom Installer neu geschrieben |
| `CAKE_CIPHERGATE_IMAGE` | `ghcr.io/tctcl/cake-harness/ciphergate:<tag>` | Image des Secrets-Store; wird vom Installer neu geschrieben |
| `UPDATE_CHECK_INTERVAL_MS` | `900000` | Intervall für die Release-Prüfung; `0` schaltet sie ab |
| `CIPHERGATE_TOKEN` | Für den Consumer `cake-backend` erzeugt | Reader-Key des Backends in den Secrets-Store |
| `SECRET_KEY` | Erzeugt mit `openssl rand -hex 32` | Versiegelt TOTP-Secrets und gespeicherte Provider-Keys |

Compose setzt `TRUST_PROXY=true`, weil Traefik TLS beendet. Außerdem setzt es `CIPHERGATE_URL=http://ciphergate:8400`, `DOCKER_HOST=tcp://socket-proxy-rw:2375`, `WORKSPACE_BACKEND_URL=http://app:8080` und `WORKSPACE_NETWORK=cake-workspaces`.

Das Produkt-Image setzt `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=8080` und `FRONTEND_DIR=/app/public`.

## Einstellungen, die die Installation nicht hält

Der gemeinsame **System prompt** wird unter **Settings → Agents & prompts** bearbeitet, nicht in der `.env` der Installation. Cake sendet ihn in jeder Unterhaltung zuerst, danach folgen der System prompt append und die Instructions des Agent. Die Antwort der Einstellungen enthält außerdem den eingebauten Standard für **Reset to default**.

**Web search** wird unter **Settings → Application** gewählt, denn ein Backend bedient die ganze Installation: `web_search` wird einem Agent nur angeboten, solange dieses Backend nutzbar ist. **Off** nimmt es überall weg. **Brave Search API** verbraucht einen Schlüssel, der auf der Seite **Keys** als **Brave Search key** hinterlegt und beim Speichern gegen Brave geprüft wird. **SearXNG** verbraucht die Basis-URL deiner eigenen Instanz, die eine absolute `http://`- oder `https://`-URL sein muss; eine gespeicherte Adresse, die keine ist, wird abgelehnt statt gespeichert, und die Adresse überlebt den Wechsel auf ein anderes Backend. Beide Werte sind keine Umgebungsvariablen, weil sich beide ohne Neustart ändern lassen.

Das **Background model** im selben Abschnitt ist das, was Cake ausgibt, wenn es von selbst arbeitet: ein automatischer Titel für eine Unterhaltung, erzeugt am Ende eines Runs. Es ist eine Liste von Modellen, die der Reihe nach versucht wird; der nächste Eintrag wird nur genutzt, wenn der davor nicht laufen kann. **Settings → Background jobs** zeigt, was diese Jobs getan haben: die Unterhaltung, das Modell, den Zeitpunkt, die Dauer, das Ergebnis und einen Grund oder einen redigierten Fehler. Weder Prompt noch Transkript werden dort gespeichert, und die Zeilen bleiben 30 Tage.

## Referenz der Backend-Umgebung

| Variable | Standard | Validierung und Bedeutung |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test` oder `production` |
| `HOST` | `127.0.0.1` | Listen-Adresse; das Produkt-Image nutzt `0.0.0.0` |
| `PORT` | `8080` | Ganzzahl von 1 bis 65535 |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` oder `silent` |
| `DATABASE_URL` | Erforderlich | URL mit `postgres://` oder `postgresql://`; ohne sie hat Cake keinen dauerhaften Speicher |
| `DATABASE_POOL_SIZE` | `10` | Ganzzahl von 1 bis 100 |
| `DOCKER_HOST` | `unix:///var/run/docker.sock` | `unix:///path` oder `tcp://host:port`; Compose nutzt den Socket-Proxy mit Schreibrechten |
| `WORKSPACE_IMAGE` | `cake/dev-env:dev` | Image für neue Environments, solange keines ein anderes festhält |
| `WORKSPACE_BACKEND_URL` | Nicht gesetzt | HTTP(S)-URL, über die ein Projekt das Backend erreicht; abschließende Schrägstriche werden entfernt |
| `WORKSPACE_NETWORK` | Nicht gesetzt | Docker-Netz, dem ein Projekt beitritt; setze diesen Wert und `WORKSPACE_BACKEND_URL` oder keinen von beiden |
| `CAKE_SSH_HOST` | `DOMAIN`, dann der Docker-Host | Öffentlicher Hostname, den Clients für SSH in Projekte nutzen |
| `CAKE_SSH_PORT_RANGE` | `22000-22999` | Einschließender Bereich `FIRST-LAST` von Host-Ports, die für SSH veröffentlicht werden; muss in 1–65535 passen |
| `CAKE_CHANNEL` | `production` | `production` oder `staging`; Staging hat keine feste Version zum Vergleichen |
| `CAKE_VERSION` | Nicht gesetzt | `X.Y.Z`; ein leerer String gilt als nicht gesetzt |
| `UPDATE_CHECK_INTERVAL_MS` | `900000` | Nicht negative Ganzzahl in Millisekunden; `0` schaltet die Release-Prüfungen ab |
| `FRONTEND_DIR` | Nicht gesetzt | Kompilierte Browser-Anwendung, die ausgeliefert wird; in Development nicht gesetzt |
| `TERMINAL_MAX_SESSIONS` | `8` | 1–32 Sessions pro Container |
| `TERMINAL_SCROLLBACK_BYTES` | `262144` | 0–4194304 Bytes, die beim erneuten Verbinden pro Session erneut ausgegeben werden |
| `TERMINAL_IDLE_TIMEOUT_MS` | `1800000` | Ein nicht verbundenes Terminal nach so vielen Millisekunden aufräumen; `0` schaltet das Aufräumen ab |
| `CIPHERGATE_URL` | Nicht gesetzt | HTTP(S)-URL des Secrets-Store; setze diesen Wert und `CIPHERGATE_TOKEN` oder keinen von beiden |
| `CIPHERGATE_TOKEN` | Nicht gesetzt | Reader-Key des Consumers; ein halb konfigurierter Secrets-Store ist ein Startfehler |
| `SECRET_KEY` | Nicht gesetzt | Mindestens 16 Zeichen; in Production erforderlich und über Neustarts hinweg stabil |
| `TRUST_PROXY` | `false` | Wörtlich `true` oder `false`; vertraut weitergeleiteten Headern und aktiviert sichere Cookies hinter HTTPS |

Außerhalb von Production leitet Cake einen nur für Development gedachten Key aus `DATABASE_URL` ab, wenn `SECRET_KEY` nicht gesetzt ist, und gibt eine Warnung `CAKE_DERIVED_SECRET` aus. Production verweigert diesen Fallback.

## Eine Änderung anwenden

Bearbeite `/var/lib/cake-harness/.env` und erzeuge dann die betroffenen Dienste neu:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml up -d
```

Erzeuge `SECRET_KEY` nicht neu: Vorhandene TOTP-Einrichtungen und Provider-Keys würden unlesbar. Ändere `POSTGRES_PASSWORD` nicht, ohne gleichzeitig das Passwort in der Datenbank zu ändern. Der Installer automatisiert bewusst keine der beiden Operationen.

Für lokale Entwicklung füllt eine `.env` im Checkout die Variablen auf, die im Prozess noch nicht gesetzt sind. Vorhandene Werte im Prozess haben Vorrang; eine fehlende Datei ist im Container normal.
