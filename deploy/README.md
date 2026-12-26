# Cake v2 — Lean 2-Container VPS Deployment

## 1. Configure & Launch on VPS
```bash
cd deploy
cp .env.example .env
# Generate a 32-byte master key and set POSTGRES_PASSWORD + CAKE_VAPID_SUBJECT in .env:
openssl rand -hex 32
docker compose up -d --build
```
The Hub listens on `127.0.0.1:3100` (check `http://127.0.0.1:3100/api/health`). Point Coolify, Caddy, or Traefik with HTTPS + WebSocket forwarding (`Upgrade`/`Connection`) to `127.0.0.1:3100`, then open the URL to create your admin account.

## 2. Pair Your PC Worker (Outbound WSS, Zero Inbound Ports)
1. In the Cake web UI (or Electron app), open **Workers -> Pair Worker** to get a 6-digit code.
2. **Option A — Electron Desktop App:** Click **Pair Local PC** in the app and enter the code.
3. **Option B — Headless CLI (`cake-worker`):**
```bash
pnpm --filter @cake/worker worker -- pair --hub https://cake.example.com --code 123456 --root ~/Projects
pnpm --filter @cake/worker worker -- start
```
Confirm the matching Ed25519 fingerprint in the Hub UI. Your PC worker now connects outbound over `wss://` and survives disconnects automatically.
