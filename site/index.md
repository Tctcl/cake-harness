# Cake

**An always-on, self-hosted AI harness for coding, research, and everyday work — with live parity across Desktop, Phone PWA, and Terminal.**

Cake keeps a lightweight Hub running 24/7 on your VPS (or locally on SQLite) while pairing your PC, secondary servers, or Android Termux over outbound WebSockets. You can start a task at your desk, review diffs or approve a tool call from your phone, and watch parallel subagents split across terminal panes — all against one durable timeline.

---

## What Cake Is

- **Lean 2-container VPS Hub:** Runs `cake-hub` (Node 26, Fastify, TypeScript strict) and `postgres:17-alpine` using `chord-postgres` — with a 5-line switch to `node:sqlite` for zero-Docker local development.
- **Invite-only multi-tenant from day one:** One VPS Hub serves you plus invited friends or teammates. Every database row, API key, knowledge file, and worker is strictly scoped by `userId`.
- **Dual agent engine:** Run Cake's built-in **Pi engine** (`@earendil-works/pi-durable` + `pi-ai`) 24/7 on the Hub, or drive **7 local ACP coding CLIs** (`opencode`, `claude`, `codex`, `agy`, `copilot`, `grok`, `gemini`) running natively on your paired PC.
- **Calm 5-screen surface + Right Inspector Sidebar:** `Start`, `Chat`, `Changes`, `Environments`, and `Learning` — paired with a collapsible `Live | Files | Agents | Context` inspector so the main canvas stays uncluttered.
- **Measurable self-learning & live market data:** Every run logs to `runs.jsonl` and `ChordStore`, tracks subscription ROI and per-project cost rollups, pulls live benchmarks from 6 market feeds, and only keeps lessons that prove better pass rate, speed, or cost.

---

## 3 Synced Surfaces

Every surface connects to the exact same Hub state via `?afterSeq=N` SSE replay, idempotent mutations, and synced composer drafts:

| Surface | Package | Best For |
| --- | --- | --- |
| **Desktop (Electron)** | `@cake/desktop` | Native window, system tray, local **Pause All**, Hub URL switcher, and 1-click PC worker pairing. |
| **Web & Phone PWA** | `@cake/web` | Same React SPA served from the Hub, installable on Android/iOS with self-hosted VAPID Web Push notifications. |
| **Terminal UI (`cake`)** | `@cake/tui` | `@earendil-works/pi-tui` differential rendering, `tmux`/`psmux` auto-splitting subagent panes, `--mini`, and headless `-p` print mode. |

---

## Outbound Workers (`cake-worker`)

Your machines connect **outbound over `wss://`** — no router port forwarding, no inbound firewall holes, and no forced Docker socket on the Hub:

- **Files & Shell (`pi-env`):** Cross-platform file ops, `fd`-backed search, ConPTY terminals, and Windows Job Object process-tree cleanup.
- **Browser & Desktop GUI (NOCA):** Chrome/Edge CDP DOM observation and OS accessibility control (Windows UIA, macOS AX, Linux AT-SPI) bound by observation `state_id` checks.
- **Local ACP & MCP Bridges:** Exposes local ACP CLIs and loopback `127.0.0.1` MCP servers (such as Ghosthands for Android) under strict worker-side `policy.json` enforcement, plus `cake-agent --acp` for external ACP clients.

---

## 60-Second Install

Run the 2-container Hub on a VPS behind Caddy or Traefik:

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
# Set POSTGRES_PASSWORD, CAKE_MASTER_KEY (openssl rand -hex 32), and CAKE_VAPID_SUBJECT
docker compose up -d --build
```

Verify the Hub is healthy on `http://127.0.0.1:3100/api/health`, point your reverse proxy with TLS and WebSocket upgrades at `127.0.0.1:3100`, and open the URL to create your admin account.

Want zero Docker for local hacking? See [Install](docs/install.md) for the 30-second `node:sqlite` dev setup.

---

## Architecture Overview

```text
┌──────────────────────────────────┐     ┌──────────────────────────────────┐
│  Desktop (Electron)              │     │  Phone PWA / Web Browser         │
│  ├─ Embedded React SPA           │     │  └─ Same React SPA + Web Push    │
│  ├─ Tray + Pause All + Switcher  │     └────────────────┬─────────────────┘
│  └─ Embedded cake-worker         │                      │ HTTPS + SSE (?afterSeq=N)
└────────────────┬─────────────────┘                      │
                 │ Outbound WSS (Ed25519 pinned)          │
┌────────────────▼────────────────────────────────────────▼─────────────────┐
│  Cake Hub (`cake-hub` — Fastify, TypeScript strict)                       │
│  ├─ Storage: ChordStore (`chord-postgres` in prod / `node:sqlite` in dev) │
│  ├─ Agents:  Pi Engine + ACP Bridge + Remote HTTP MCP + Approval Gate     │
│  ├─ Logs:    `runs.jsonl` + Scoped Markdown (`me/`, `project/`, `skills/`)│
│  └─ Feeds:   models.dev, OpenRouter, Aider, SWE-bench, UGI, Art. Analysis │
└───────────────────────────────────────────────────────────────────────────┘
                 │ Outbound WSS
┌────────────────▼──────────────────────────────────────────────────────────┐
│  Standalone `cake-worker` (PC, remote VPS, Docker container, Termux)      │
│  └─ `pi-env` + NOCA Browser/Desktop + 7 ACP CLIs + Localhost MCP Bridge   │
└───────────────────────────────────────────────────────────────────────────┘
```

---

## Where to Look Next

- [Documentation Index](docs/index.md) — full guide map
- [Install](docs/install.md) — VPS Docker Compose, local SQLite dev, Desktop & `cake` TUI
- [First Steps](docs/first-steps.md) — admin bootstrap, keys/OpenCode Go/Ollama, 1-click PC pairing, `/audit-projects`, `/verify`, MCP presets
- [Architecture](docs/architecture.md) — Hub, `ChordStore`, `?afterSeq=N` SSE, outbound `cake-worker`, and the Right Inspector Sidebar
- [Security & The 4 Sacred Zones](docs/security.md) — data isolation, HKDF AES-256-GCM, `callHash` approvals, and worker policies
- [Agents & Models](docs/agents-and-models.md) — Pi engine, 7 ACP CLIs, local/ZDR endpoints, live market feeds, and subscription ROI
- [TUI & Desktop](docs/tui-and-desktop.md) — Electron tray/pairing and `cake` TUI with `tmux`/`psmux` subagent panes
- [Verification & Self-Learning](docs/verification-and-learning.md) — 4-tier `/verify`, shadow snapshots, hooks, lessons, `SKILL.md`, and Personal vs. Business mode
