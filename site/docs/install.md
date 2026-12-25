# Install

Cake runs anywhere from a single local SQLite process on your laptop to a 2-container VPS deployment serving your Desktop app, Phone PWA, and invited friends.

---

## Prerequisites

- **VPS / Production:** Docker Engine + Docker Compose v2, plus a reverse proxy (Caddy, Traefik, or Coolify) for HTTPS and WebSocket upgrades (`Upgrade` / `Connection`).
- **Local Development / Desktop / TUI:** Node.js 22+ (Node 26 in the container image) and `pnpm` (`pnpm@12.29.0` via Corepack or global install).

---

## Option 1: 2-Container VPS Deployment (Docker Compose)

The production stack runs strictly two containers: `postgres:17-alpine` on an isolated internal network (`cake_internal`) and `cake-hub` bound to `127.0.0.1:3100`. No Docker socket is mounted on the Hub by default (`CAKE_ENABLE_HUB_DOCKER=0`).

### 1. Clone and configure `.env`

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
```

Generate a 32-byte hex master key for per-user secret encryption:

```bash
openssl rand -hex 32
```

Edit `deploy/.env` and set the required values:

```ini
POSTGRES_PASSWORD=replace-with-strong-postgres-password
CAKE_MASTER_KEY=<64-hex-chars-from-openssl>
CAKE_VAPID_SUBJECT=mailto:you@example.com
PORT=3100
CAKE_ENABLE_HUB_DOCKER=0

# Optional: dual-instance profile & companion dashboard MCP preset
CAKE_INSTANCE_NAME=Cake
CAKE_INSTANCE_PROFILE=personal
```

### 2. Start the Hub

```bash
docker compose up -d --build
```

Verify the health endpoint locally on the VPS:

```bash
curl http://127.0.0.1:3100/api/health
```

### 3. Put Caddy or Traefik in front

Point your domain at `127.0.0.1:3100` with TLS and WebSocket support enabled so both SSE streams and outbound `cake-worker` WSS connections work cleanly.

Example **Caddyfile**:

```caddyfile
cake.example.com {
  reverse_proxy 127.0.0.1:3100
}
```

Caddy automatically terminates TLS and proxies HTTP, SSE, and WebSocket (`wss://`) upgrades. For Traefik or Nginx, ensure `Upgrade` and `Connection` headers are forwarded and proxy read timeouts do not prematurely drop SSE streams.

---

## Option 2: Local Development (`node:sqlite`, Zero Docker)

For local development or single-machine testing, omit `DATABASE_URL` and Cake automatically uses `node:sqlite` via `ChordStore` inside `DATA_DIR` (default `./.cake-data`).

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
```

Start the Hub and Web dev servers in two terminals:

```bash
# Terminal 1: Cake Hub (http://127.0.0.1:3100, SQLite in ./.cake-data)
pnpm dev:hub

# Terminal 2: Web SPA dev server (Vite)
pnpm dev:web
```

In development (`NODE_ENV` not `production`), if `CAKE_MASTER_KEY` is unset, the Hub automatically creates a `0600` `.dev-master-key` file inside `DATA_DIR`. In production (`NODE_ENV=production`), `CAKE_MASTER_KEY` is mandatory and the Hub refuses to start without it.

---

## Option 3: Electron Desktop App

The Electron desktop app (`@cake/desktop`) loads the Hub's web SPA, embeds a local `cake-worker` daemon for your PC, and stays in your system tray with a global **Pause All** switch.

```bash
# Build workspace packages first if not already built
pnpm build

# Launch Electron pointing at default http://127.0.0.1:3100
pnpm desktop
```

To point Electron at your VPS Hub on launch, set `CAKE_HUB_URL`:

```bash
CAKE_HUB_URL=https://cake.example.com pnpm desktop
```

You can also switch Hubs at any time from the tray menu (**Switch Hub URL...**) or build a packaged app directory with:

```bash
pnpm --filter @cake/desktop pack
```

---

## Option 4: `cake` Terminal UI (TUI)

The `cake` CLI (`@cake/tui`) gives you a fast differential-rendered terminal interface with automatic `tmux` / `psmux` subagent splits and headless scripting support.

```bash
# Run from the monorepo
pnpm tui -- --hub https://cake.example.com

# Or install/link the @cake/tui bin (`cake`) globally
pnpm --filter @cake/tui build
cake --hub https://cake.example.com
```

See [TUI & Desktop](tui-and-desktop.md) for `--mini`, `-p` print mode, and `tmux`/`psmux` layout flags.

---

## Option 5: Headless `cake-worker` (Remote VPS, Termux, or Server)

If you want to connect a headless Linux box, secondary VPS, Docker container, or Android Termux environment without Electron:

1. In Cake, open **Environments -> Pair machine** to generate a 6-digit pairing code.
2. On the target machine, pair and start the worker:

```bash
pnpm --filter @cake/worker worker -- pair \
  --hub https://cake.example.com \
  --code 123456 \
  --root ~/Projects \
  --kind remote

pnpm --filter @cake/worker worker -- start
```

Confirm the matching Ed25519 key fingerprint in the Hub UI and your worker stays connected over outbound `wss://`.
