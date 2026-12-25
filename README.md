<div align="center">
  <img src="apps/web/public/icons/cake-icon.svg" alt="Cake" width="72" height="72" />
  <h1>Cake</h1>
  <p><strong>A calm, opinionated personal &amp; company AI harness — one self-hosted Hub, three synced surfaces, zero open inbound ports.</strong></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2a1d18?style=flat-square" alt="MIT License" /></a>
    <a href="tsconfig.base.json"><img src="https://img.shields.io/badge/TypeScript-Strict-cc6d00?style=flat-square" alt="TypeScript Strict" /></a>
    <a href="deploy/docker-compose.yml"><img src="https://img.shields.io/badge/Deploy-2--Container%20VPS-2b6e35?style=flat-square" alt="2-Container VPS" /></a>
    <a href="#3-synced-surfaces"><img src="https://img.shields.io/badge/Surfaces-Desktop%20%C2%B7%20Phone%20PWA%20%C2%B7%20TUI-b92e57?style=flat-square" alt="Desktop · Phone PWA · TUI" /></a>
    <a href="https://github.com/Tctcl/cake-harness"><img src="https://img.shields.io/badge/Site%20%26%20Docs-Tctcl%2Fcake--harness-5c4c43?style=flat-square" alt="Site &amp; Docs" /></a>
  </p>
</div>

---

Cake is an always-on AI harness designed for individuals, families, and small companies. Host one lean **2-container VPS Hub** (`cake-hub` + `postgres`) and drive every project seamlessly from **Electron Desktop**, **Phone PWA**, or **Terminal TUI** (`tmux`/`psmux` subagent panes) — backed by outbound-only `cake-worker` nodes on your PC, VPSes, or Android Termux.

It unifies **all 7 ACP coding CLIs** (`OpenCode`, `Claude Code`, `Codex`, `Antigravity`, `GitHub Copilot`, `Grok Build`, `Gemini`), **OpenAI-compatible local/uncensored endpoints**, **live market & subscription ROI tracking**, **4-tier autonomous `/verify` QA**, and clean **Personal vs. Business (GmbH/ZDR)** dual-instance separation in one focused workspace.

## Architecture

```text
+-------------------------------------------------------------------+
|                         3 Synced Surfaces                         |
|  Electron Desktop (Tray + Worker) | Phone PWA (Web Push) | TUI    |
+---------------------------------+---------------------------------+
                                  | HTTPS / SSE / Web Push
                                  v
+-------------------------------------------------------------------+
|                   2-Container VPS Hub (deploy/)                   |
|        cake-hub (Fastify + ChordStore)  <-->  postgres:17         |
+----------------+----------------------------------+---------------+
                 | Outbound WSS (Ed25519 pinned)    | Scoped HTTP MCP
                 v                                  v
+-----------------------------------+   +---------------------------+
|      cake-worker Nodes            |   |  Remote HTTP MCP Servers  |
|  PC / VPS / Termux / Docker       |   |  cake-dash, Context7,     |
|  - 7 ACP Coding CLIs              |   |  GitHub, custom tools     |
|  - NOCA Browser & Desktop GUI     |   +---------------------------+
|  - pi-env Shell, Files & Shadow   |
|    Git Snapshots + policy.json    |
+-----------------------------------+
```

## Highlights

- **3 Synced Surfaces:**
  - **Electron Desktop** with System Tray status, global **Pause All** switch, and 1-click local PC worker pairing.
  - **Phone PWA** with full feature parity and self-hosted VAPID W3C Web Push notifications for approvals and run completions.
  - **Flicker-free `cake` TUI** (`@earendil-works/pi-tui`) with auto-splitting `tmux`/`psmux` subagent panes.
- **Collapsible Right Inspector Sidebar (`Ctrl+.`):**
  - **Live View:** NOCA Browser/Desktop control alongside sandboxed Artifacts and `SEP-1865` MCP Apps.
  - **Files:** Workspace tree and inline diffs with direct `#L42` line jumps.
  - **Agents:** Execution plan, spawned subagents, and live tool stream.
  - **Context:** Active instructions, lessons, memory budget, and attached MCP tools.
- **4 Sacred Zones:**
  - **User Data:** `ChordStore` (`chord-postgres` in production, `node:sqlite` in local dev/tests), scoped Markdown lessons, `runs.jsonl`, and out-of-tree shadow git snapshots.
  - **Secrets & Credentials:** Strict `userId` multi-tenant isolation, per-user HKDF AES-256-GCM encryption at rest, zero plaintext secrets in logs or transcripts.
  - **Permissions & Approvals:** Unified gate across built-in, MCP, ACP, and subagent calls with mode ceilings, exact-call `callHash` verification, and guest isolation.
  - **Env Workers:** Outbound-only WSS (`0` open inbound ports), Ed25519 mutual key pinning, worker-side `policy.json`, Windows Job Objects / process-group teardown, and instant **Pause All** / **Revoke**.
- **Live Market Intelligence & Cost ROI:**
  - Auto-syncs pricing and benchmarks from `models.dev`, OpenRouter, Aider Polyglot, SWE-bench, and the UGI Leaderboard.
  - Tracks exact per-project AI spend and subscription value multipliers across **OpenCode Go**, **Claude Max/Ultra**, **ChatGPT/Codex**, **Copilot AI Credits**, **Chutes**, **Venice**, **NanoGPT**, and local **Ollama** / OpenAI-compatible endpoints.
- **Opinionated Defaults & 4-Tier `/verify`:**
  - Ships `cake-golden-defaults`, `cake-qa-verify` (static checks -> unit/integration tests -> live Desktop + Mobile browser E2E -> parallel multi-persona "Dad Test" & security audit), `cake-standardize`, and `cake-audit-projects`.
  - 1-click Recommended MCP presets for `cake-dash`, Context7, and GitHub, plus **Personal vs. Business (GmbH/ZDR)** dual-instance profiles (`CAKE_INSTANCE_PROFILE`).

## Quickstart

### Prerequisites

- **Node.js 22+** (see `.node-version`)
- **pnpm 12.29+** (`corepack enable`)
- **Docker + Docker Compose** (for VPS production deployment)

### Local Development

```bash
# 1. Install dependencies and build all workspace packages
pnpm install
pnpm build

# 2. Start the Hub (serves API + built web UI on http://127.0.0.1:3100)
pnpm dev:hub
```

Run any surface against your local Hub:

```bash
# Web UI dev server with HMR (optional alongside pnpm dev:hub)
pnpm dev:web

# Electron Desktop app (with embedded local cake-worker)
pnpm desktop

# Terminal TUI (auto-splits tmux/psmux panes for subagents)
pnpm tui
```

Run verification across the monorepo:

```bash
pnpm typecheck
pnpm build
pnpm test
```

### 2-Container VPS Production Deploy

```bash
cp deploy/.env.example deploy/.env
# Set POSTGRES_PASSWORD, CAKE_MASTER_KEY (openssl rand -hex 32), and CAKE_VAPID_SUBJECT
docker compose -f deploy/docker-compose.yml up -d
```

See [deploy/README.md](deploy/README.md) for reverse-proxy WebSocket forwarding and pairing your PC worker.

## Monorepo Layout

| Path | Description |
| --- | --- |
| [`apps/hub`](apps/hub) | Fastify API, `ChordStore` persistence, auth/invites, ACP/MCP orchestration, market sync, and Web Push |
| [`apps/web`](apps/web) | Responsive React PWA shared by browsers, phones, and the Electron shell |
| [`apps/desktop`](apps/desktop) | Thin Electron shell, System Tray, global Pause All, and embedded local PC `cake-worker` |
| [`apps/tui`](apps/tui) | Flicker-free terminal client (`@earendil-works/pi-tui`) with `tmux`/`psmux` subagent pane management |
| [`apps/website`](apps/website) | Public showcase and landing app |
| [`packages/shared`](packages/shared) | Shared TypeScript contracts, protocol frames, and validation helpers |
| [`packages/worker`](packages/worker) | Outbound-only WSS `cake-worker`, `cake-agent --acp` CLI, Ed25519 pinning, and `policy.json` enforcement |
| [`deploy/`](deploy) | Lean 2-container Dockerfiles, Compose manifest, and `.env.example` |
| [`site/`](site) | Static documentation and site assets |

## Contributing & Security

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
- Report security issues privately via [SECURITY.md](SECURITY.md).

## License

[MIT License](LICENSE) — Copyright (c) 2026 Luke Hohlin (tctcl).
