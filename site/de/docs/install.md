# Installation

Cake läuft flexibel: vom einzelnen lokalen SQLite-Prozess auf deinem Laptop bis zum 2-Container-VPS-Setup für Desktop-App, Phone-PWA und eingeladene Mitnutzer.

---

## Voraussetzungen

- **VPS / Produktion:** Docker Engine + Docker Compose v2 sowie ein Reverse-Proxy (Caddy, Traefik oder Coolify) für HTTPS und WebSocket-Upgrades (`Upgrade` / `Connection`).
- **Lokale Entwicklung / Desktop / TUI:** Node.js 22+ (im Container-Image läuft Node 26) und `pnpm` (`pnpm@12.29.0` über Corepack oder global installiert).

---

## Option 1: 2-Container-VPS-Deployment (Docker Compose)

Der Produktions-Stack startet genau zwei Container: `postgres:17-alpine` in einem abgeschotteten internen Netz (`cake_internal`) und `cake-hub` gebunden an `127.0.0.1:3100`. Standardmäßig wird kein Docker-Socket in den Hub gemountet (`CAKE_ENABLE_HUB_DOCKER=0`).

### 1. Repository klonen und `.env` anlegen

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
```

Erzeuge einen 32-Byte-Hex-Master-Key für die benutzerspezifische Verschlüsselung von Secrets:

```bash
openssl rand -hex 32
```

Trage die Pflichtwerte in `deploy/.env` ein:

```ini
POSTGRES_PASSWORD=replace-with-strong-postgres-password
CAKE_MASTER_KEY=<64-hex-zeichen-aus-openssl>
CAKE_VAPID_SUBJECT=mailto:you@example.com
PORT=3100
CAKE_ENABLE_HUB_DOCKER=0

# Optional: Profil für Personal/Business-Instanz & Begleit-Dashboard-MCP
CAKE_INSTANCE_NAME=Cake
CAKE_INSTANCE_PROFILE=personal
```

### 2. Hub starten

```bash
docker compose up -d --build
```

Prüfe den Health-Endpunkt direkt auf dem VPS:

```bash
curl http://127.0.0.1:3100/api/health
```

### 3. Caddy oder Traefik vorschalten

Leite deine Domain per TLS mit aktivierter WebSocket-Weiterleitung auf `127.0.0.1:3100`, damit sowohl SSE-Streams als auch ausgehende `cake-worker`-WSS-Verbindungen stabil laufen.

Beispiel für ein **Caddyfile**:

```caddyfile
cake.example.com {
  reverse_proxy 127.0.0.1:3100
}
```

Caddy übernimmt automatisch TLS sowie das Durchreichen von HTTP, SSE und WebSocket-Upgrades (`wss://`). Bei Traefik oder Nginx müssen `Upgrade`- und `Connection`-Header durchgereicht und Lese-Timeouts ausreichend hoch gewählt werden, damit langlebige SSE-Verbindungen nicht abbrechen.

---

## Option 2: Lokale Entwicklung (`node:sqlite`, ganz ohne Docker)

Lässt du `DATABASE_URL` weg, nutzt Cake über `ChordStore` automatisch `node:sqlite` im Verzeichnis `DATA_DIR` (Standard `./.cake-data`).

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
```

Starte Hub und Web-UI in zwei Terminals:

```bash
# Terminal 1: Cake Hub (http://127.0.0.1:3100, SQLite unter ./.cake-data)
pnpm dev:hub

# Terminal 2: Web-SPA-Dev-Server (Vite)
pnpm dev:web
```

In der Entwicklung (`NODE_ENV` ungleich `production`) legt der Hub automatisch eine Datei `.dev-master-key` (`0600`) in `DATA_DIR` an, falls `CAKE_MASTER_KEY` fehlt. In Produktion (`NODE_ENV=production`) ist `CAKE_MASTER_KEY` zwingend erforderlich – ohne Key bricht der Start sofort ab.

---

## Option 3: Electron-Desktop-App

Die Electron-App (`@cake/desktop`) lädt die Web-SPA des Hubs, bettet einen lokalen `cake-worker`-Daemon für deinen PC ein und bleibt mit einem globalen **Pause All**-Schalter im System-Tray aktiv.

```bash
# Pakete vorab bauen, falls noch nicht geschehen
pnpm build

# Electron gegen den Standard-Hub (http://127.0.0.1:3100) starten
pnpm desktop
```

Für einen entfernten VPS-Hub beim Start `CAKE_HUB_URL` setzen:

```bash
CAKE_HUB_URL=https://cake.example.com pnpm desktop
```

Über das Tray-Menü (**Switch Hub URL...**) lässt sich der Hub jederzeit wechseln. Ein gepacktes App-Verzeichnis erzeugst du mit:

```bash
pnpm --filter @cake/desktop pack
```

---

## Option 4: `cake` Terminal-UI (TUI)

Die `cake`-CLI (`@cake/tui`) bietet ein schnelles Terminal-Interface mit differenziellem Rendering, automatischen `tmux`/`psmux`-Subagenten-Splits und Headless-Scripting.

```bash
# Direkt aus dem Monorepo starten
pnpm tui -- --hub https://cake.example.com

# Oder gebaut als `cake`-Binary nutzen
pnpm --filter @cake/tui build
cake --hub https://cake.example.com
```

Alle Optionen zu `--mini`, `-p` und `tmux`/`psmux`-Layouts stehen unter [TUI & Desktop](tui-and-desktop.md).

---

## Option 5: Headless `cake-worker` (Remote-VPS, Termux oder Server)

Um einen Linux-Server ohne GUI, einen weiteren VPS, einen Docker-Container oder Android Termux anzubinden:

1. Öffne in Cake **Environments -> Pair machine**, um einen 6-stelligen Kopplungscode zu erzeugen.
2. Kopple und starte den Worker auf dem Zielsystem:

```bash
pnpm --filter @cake/worker worker -- pair \
  --hub https://cake.example.com \
  --code 123456 \
  --root ~/Projects \
  --kind remote

pnpm --filter @cake/worker worker -- start
```

Bestätige den passenden Ed25519-Fingerprint in der Hub-Oberfläche – ab sofort hält der Worker eine ausgehende `wss://`-Verbindung.
