---
title: Server einrichten
description: Betreibe deinen eigenen Cake-Server mit Docker.
---

Diese Seite brauchst du nur, wenn du Cake selbst betreiben willst. Hat dich jemand eingeladen, geht es bei [Erste Schritte](/de/docs/first-steps/) weiter.

Für diesen Teil brauchst du etwas Kommandozeile und:

- einen Linux-Server, der immer läuft, mit Docker und Docker Compose
- eine Domain, die auf ihn zeigt, zum Beispiel `cake.example.com`

## 1. Cake holen

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
```

## 2. Einstellungen ausfüllen

Erzeuge einen geheimen Schlüssel:

```bash
openssl rand -hex 32
```

Öffne die Datei `.env` in einem Editor und setze diese Zeilen:

| Einstellung | Was hineingehört |
| --- | --- |
| `POSTGRES_PASSWORD` | Ein langes Passwort aus Buchstaben und Zahlen. Du musst es nicht noch einmal eintippen. |
| `CAKE_MASTER_KEY` | Der geheime Schlüssel, den du gerade erzeugt hast. |
| `CAKE_VAPID_SUBJECT` | `mailto:` und dahinter deine E-Mail-Adresse. Das ist für die Benachrichtigungen am Handy nötig. |

:::caution
Heb eine Kopie von `CAKE_MASTER_KEY` in deinem Passwortmanager auf. Ohne ihn kann niemand die gespeicherten API-Keys wieder lesen.
:::

## 3. Starten

```bash
docker compose up -d --build
```

Der erste Start dauert ein paar Minuten. Prüfe danach, ob Cake antwortet:

```bash
curl http://127.0.0.1:3100/api/health
```

## 4. HTTPS davorschalten

Cake ist zunächst nur auf dem Server selbst erreichbar. Ein Webserver leitet Besucher weiter und kümmert sich um HTTPS. Mit [Caddy](https://caddyserver.com) reicht dafür diese Konfiguration:

```text
cake.example.com {
  reverse_proxy 127.0.0.1:3100
}
```

Nimmst du etwas anderes, achte darauf, dass es WebSocket-Verbindungen durchlässt.

## 5. Konto anlegen

Öffne deine Adresse im Browser. Cake fragt nach einem **Setup token**, damit niemand anderes den Server vor dir übernimmt. Es steht im Log:

```bash
docker compose logs cake-hub | grep "setup token"
```

Gib das Token ein und wähle einen Benutzernamen und ein Passwort. Dieses erste Konto ist der Admin.

Weiter geht es mit [Erste Schritte](/de/docs/first-steps/).

## Nur mal ansehen?

Du kannst Cake auch auf deinem eigenen Computer ausprobieren, ohne Docker und ohne Domain. Dafür brauchst du [Node.js](https://nodejs.org) ab Version 22 und [pnpm](https://pnpm.io).

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
pnpm dev:hub
```

Öffne dann `http://127.0.0.1:3100`. Andere Geräte erreichen diesen Server nicht, am Handy klappt es also nicht.
