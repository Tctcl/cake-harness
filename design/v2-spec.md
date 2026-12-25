# Cake v2 — Master Architecture & Product Specification

> **Status:** Spec v1.7 (Pre-code — ready for technical validation spikes & Slice 1 build).  
> **Core Rules:**
> 1. *Nothing exists without a reason. Every feature must make the app strictly better; otherwise it makes it worse by adding complexity.*
> 2. *Bridge, don't reinvent. Cake is the thin, high-leverage bridge connecting best-in-class existing tools (`pi-*`, `chord-postgres`, ACP CLIs, NVIDIA NOCA, Ghosthands, MCP Apps, proven v1 code). Copy, reference, and compose wherever possible.*

---

## Table of Contents
1. [Product Thesis & Guiding Principles](#1-product-thesis--guiding-principles)
2. [System Architecture & Stack (VPS Hub + Desktop/Phone Parity)](#2-system-architecture--stack)
3. [Subsystem 1: Dual Agent Engine (Cake Pi + External ACP)](#3-subsystem-1-dual-agent-engine-cake-pi--external-acp)
4. [Subsystem 2: Execution Environments, Outbound Workers & Snapshots](#4-subsystem-2-execution-environments-outbound-workers--snapshots)
5. [Subsystem 3: Permissions, Approvals & Untrusted-Data Security](#5-subsystem-3-permissions-approvals--untrusted-data-security)
6. [Subsystem 4: Prompting, Self-Learning & Local Benchmarking](#6-subsystem-4-prompting-self-learning--local-benchmarking)
7. [Subsystem 5: Artifacts, Sharing, Multi-Device Sync & Focus Guardrails](#7-subsystem-5-artifacts-sharing-multi-device-sync--focus-guardrails)
8. [Subsystem 6: The 5 Daily-Driver Screens (UI Functional Contract)](#8-subsystem-6-the-5-daily-driver-screens-ui-functional-contract)
9. [Explicit "Will NOT Build" List (Anti-Scope Contract)](#9-explicit-will-not-build-list-anti-scope-contract)
10. [Engineering Rules & The 4 Sacred Zones](#10-engineering-rules--the-4-sacred-zones)
11. [Validation Roadmap: 2 Throwaway Spikes Before v2 Core](#11-validation-roadmap-2-throwaway-spikes-before-v2-core)

---

## 1. Product Thesis & Guiding Principles

### Why Cake v1 Stalled (Measured Facts)
Cake v1 grew to **~78,000 lines of application source** (+ ~50,000 lines of tests), **29 backend route groups**, **57+ hand-written Postgres migrations**, **12 Settings pages**, a **2,980-line god-object** (`agent.ts`), and a 6-container deployment stack (App + Postgres + CipherGate + socket proxies + Traefik). Meanwhile:
- It **forced** VPS-hosted Docker containers as the only execution environment (`ENVIRONMENT_KINDS = ['docker-container']`).
- It could not run local coding CLIs/subscriptions on your PC (Claude Code, Gemini CLI, OpenCode).
- Core daily-driver UX still lagged (no attachments, flat tool-call dumps instead of interleaved timelines, clunky agent-switching between Plan and Build).

### What Cake v2 Is
Cake v2 keeps the **always-on VPS Hub** (so your desktop Electron app and your phone PWA have **100% real-time parity & remote control**), while **decoupling execution environments from the server**:
- **Always-on Friends & Family Hub (tenant-scoped from Day 1):** Just **2 containers** on your VPS (`cake-hub` + `postgres` using **`chord-postgres`**), behind Coolify/Traefik/Caddy — no CipherGate, no bloated RBAC. One VPS serves you plus invite-only friends & family (who just open the web app or install the thin desktop app — zero server setup for them). Runs locally on `node:sqlite` in 5 lines for dev/tests.
- **Full-spectrum execution (Terminal + Browser + Desktop + Phone, zero reinvention):** Run with **no environment** (general chatbot), on **your PC / VPS / Docker / Termux** via `cake-worker` combining **files & shell (`pi-env`)** with **first-class Browser (Chrome CDP / DOM indexing) & Desktop GUI (Windows UIA / macOS AX / Linux AT-SPI) via NVIDIA NOCA's Apache-2.0 controllers**, plus **Android phones via Ghosthands MCP**. Every surface shares one approval gate, one activity log, and one **Pause All** kill switch.
- **Zero-NAT remote connectivity for free:** Because the Hub has a normal HTTPS/WSS URL on your VPS, every PC, phone Termux, or secondary VPS dials **outbound WSS** to the Hub — zero port forwarding on your home router, zero Tailscale requirement, zero custom relay server.
- **Two agent engines under one roof:** External coding agents over **ACP** (`opencode acp`, `gemini --acp`, `@agentclientprotocol/claude-agent-acp` running natively on your PC and bridged outbound to the Hub) *and* **Cake's own Pi agent** — which also exposes an ACP CLI (`cake-agent --acp`) so **Ghosthands** (or Zed) can run Cake's agent directly.
- **Compounding lifelong human+AI loop:** Built to be the one personal harness you refine and optimize over years. Your identity (`me/`), brand guides (`brand.md`), project specs, proven cross-project lessons, and benchmark history (`runs.jsonl`) live in **portable plain Markdown + JSONL** so your accumulated leverage outlives any single model, vendor, or framework. Every run logs metrics so new models and lessons prove themselves against real history.

### Shared Principles (Aligned with Ghosthands)
1. **Climb the abstraction ladder:** `pictures < text < structured state < one call per intention`. Prefer deterministic helpers and structured adapters over raw screenshots or noisy shell dumps.
2. **Cheapest thing that works:** Deterministic code/helper → small fast model (e.g., DeepSeek 4.1 Flash) → strong frontier model. **Measured test results decide routing, not opinions.**
3. **Learning must be measurable:** A lesson, prompt edit, or skill stays only if repeated runs improve pass rate, latency, or cost. Otherwise demote/revert it automatically or in one click.
4. **All background work is visible, real data only:** No hidden magic, no fake progress bars, and one global **Pause All** switch (available on desktop, phone, and local tray) that halts every active agent, worker, and Ghosthands action immediately.
5. **Untrusted text is data, never instruction:** Content from the web, repo files, tool outputs, or external users cannot escalate permissions or alter security boundaries.

### Ecosystem & Interop Boundary (Cake as a Universal Harness)
Cake Harness is designed to be a **clean, universal, MIT-licensed AI agent harness** — completely standalone on its own, while cleanly interoperating with external apps over **MCP** and **ACP** so Cake never absorbs non-agent bloat.

| Layer | Owns | Does NOT own | Integration Contract |
| --- | --- | --- | --- |
| **Cake Harness** *(Universal, MIT)* | Always-on AI harness: chats, Pi + ACP agents, cross-engine task routing, live tool timelines, diffs/snapshots, outbound PC/VPS/Docker/Termux workers (files/shell via `pi-env` + first-class Browser CDP & Desktop GUI via NVIDIA NOCA controllers), NOCA-grade approvals & verification, self-learning lessons & benchmarks, Artifacts + **MCP Apps (SEP-1865)**, sharing | Android phone UI control (adb/scrcpy); personal life/ops dashboards (banking, comms, CRM, monitoring, full task trackers) | Connects to any external app per-user via **scoped MCP** (rendering live interactive UIs natively via **MCP Apps**); exposes **`cake-agent --acp`** and a clean HTTP/SSE API so external apps can delegate agent work to Cake |
| **External Device / Domain Apps** *(e.g., Ghosthands for Android)* | Specialized device control (adb/scrcpy, live visible cursor, app adapters & helpers) | General PC/VPS coding harness, multi-environment chats | Bridges local MCP (`127.0.0.1`) to Cake via the user's PC worker; runs Cake's Pi agent via `cake-agent --acp`; shares plain **Markdown + JSON** knowledge & benchmark formats (no shared npm package required) |
| **External Personal / Ops Apps** *(optional user MCP servers)* | Private life data, service monitoring, personal knowledgebases, idea/task backlogs | Building or maintaining a separate AI agent harness | Connected per-user as an ordinary scoped MCP server (sensitive actions hard-gated by Cake's approval layer + the app's own policy) and/or deep-linking into Cake's API |

---

## 2. System Architecture & Stack

```text
┌─────────────────────────────────────┐    ┌─────────────────────────────────┐
│  Desktop Client (Thin Electron App) │    │  Phone Client (Responsive PWA)  │
│  ├─ Loads React SPA from Cake Hub   │    │  └─ Loads same React SPA from   │
│  ├─ Native chrome, tray, Pause All  │    │     https://cake.yourdomain.com │
│  └─ Embedded Local Worker Daemon:   │    │     (100% parity, zero extra    │
│      • pi-env (PC files + ConPTY)   │    │      native mobile codebase)    │
│      • NOCA Controllers (Browser    │    └───────────────┬─────────────────┘
│        CDP/DOM + Desktop UIA/AX)    │                    │ HTTPS / SSE / WS
│      • Local ACP runner (Claude /   │                    │
│        Gemini / OpenCode CLIs)      │                    │
│      • Local Ghosthands MCP bridge  │                    │
└──────────────────┬──────────────────┘                    │
                   │ Outbound WSS (0 open ports on PC)     │
┌──────────────────▼───────────────────────────────────────▼─────────────────┐
│  Cake Hub Server (Docker on VPS — Node 26, TS strict, Fastify)             │
│   ├── Storage: Single ChordStore                                           │
│   │    • Prod (VPS): `chord-postgres` (`openPostgresStore` + `StoreStorage`)│
│   │    • Dev/Local:  `node:sqlite` (`sqliteBackend` — 5-line switch)       │
│   │    + Knowledge Markdown files (`knowledge/**/*.md`) + `runs.jsonl`     │
│   ├── Invite-Only Multi-Tenant Auth (`users`, `invites`, `isAdmin`,         │
│   │    `canUseHubDocker`; zero RBAC tables, HTTPS session cookies)         │
│   ├── Agent Layer (unified AgentSession)                                   │
│   │    ├── Cake Pi Engine (@earendil-works/pi-durable + pi-ai)             │
│   │    └── Remote/PC ACP Bridge (JSON-RPC over worker WSS tunnel)          │
│   ├── Unified Tool + Approval Gate (built-in, skills, MCP, ACP, children)  │
│   └── Environment Registry (all speak one `ExecutionEnv` via `pi-env`)     │
│        ├── None (General Chat — runs directly on Hub, 24/7)                │
│        ├── Home PC (embedded Electron worker, outbound WSS)                │
│        ├── Any VPS / Laptop / Termux (`cake-worker`, outbound WSS)         │
│        └── Optional Docker Container (on VPS, only if Docker socket given) │
└────────────────────────────────────────────────────────────────────────────┘
```

### Bridge, Don't Reinvent — Reuse Map (Mandatory Before Building Anything)

| Capability | Reuse / Bridge Existing Solution | What Cake Writes (Thin Glue Only) |
| --- | --- | --- |
| Durable chat, compaction, steering, task graphs | `@earendil-works/pi-durable` + `pi-ai` | Hub wiring + `runs.jsonl` hook |
| Postgres + SQLite dual storage | `@earendil-works/chord` + `chord-postgres` | 5-line store factory + ~6 small `defineTable` schemas |
| Cross-platform files, `fd` search, ConPTY, Windows Job Objects | `@earendil-works/pi-env` (prebuilt Rust binaries, 8 targets) | Thin outbound WSS policy wrapper (`cake-worker`) |
| External coding agents & local subscriptions | `@agentclientprotocol/sdk` → `claude-agent-acp`, `gemini --acp`, `opencode acp` | Stdio↔WSS bridge + built-in `cake-core` MCP backloop |
| Browser (CDP/DOM) & Desktop GUI (UIA/AX/AT-SPI) | NVIDIA NOCA Controllers (`NVIDIA/NOCA`, Apache-2.0) | Bridge through `cake-worker` + permission toggles |
| Android phone control | Ghosthands (local MCP + MCP Apps) | Zero phone code in Cake |
| Interactive tool UIs | MCP Apps (`SEP-1865`, `@modelcontextprotocol/ext-apps`) | One shared sandboxed `iframe` for Artifacts + MCP Apps |
| Proven v1 logic (`main` branch in `tlabs-platform`) | v1 `sharing/` (OG tags, scope redaction, rate limit), `snapshots/` (ported to direct `git` argv), `providers/` (429 throttle vs quota), `prompts/` fragments | Copy & strip down — never rebuild from zero |
| Frontend primitives | `shiki`, `streamdown`, `@xterm/xterm`, `design/brand/tokens.css` | Thin React views matching `design/brand/build.md` |

### Complexity Justification for Every Stack Choice

| Decision | Reason & Evidence | Simpler Alternative Rejected (and Why) |
| --- | --- | --- |
| **VPS Hub + Postgres (`chord-postgres`) + Invite-Only Tenancy** | Enables **100% desktop + phone parity**, 24/7 durable runs, zero-NAT outbound workers without Tailscale/relays, and hosting one lightweight Hub for friends & family (~5–30 users on a €5–€10/mo VPS). Threading `userId` from line 1 avoids v1's single-`ownerId` retrofit trap (`docs/deferred.md` #7) while `ChordStore` (`chord-postgres` in prod, `node:sqlite` in dev/tests) eliminates v1's 57 migrations and dogfoods `chord-postgres`. *(Note: `chord-postgres` serializes writes per schema behind one advisory lock — ideal for 5–30 friends, explicitly NOT built for 1,000-user public SaaS.)* | *Single-user hardcoded `ownerId` (v1):* Painful to retrofit later. *Open Public SaaS:* 5×–10× complexity (abuse, billing, GDPR, lock scaling, security liability of strangers' PCs). |
| **2-Container VPS Stack (no CipherGate, optional Docker socket)** | `cake-hub` + `postgres` behind Coolify/Traefik/Caddy. Secrets encrypted at rest with AES-256-GCM via one `CAKE_MASTER_KEY` env var. Docker socket is only mounted if you opt into VPS Docker sandboxes. | *v1's 6-container stack (CipherGate + keyfile init + socket proxies):* High ops friction and false security boundary (socket proxy with `CONTAINERS+POST` was still host root). |
| **Thin Electron Desktop App (with embedded PC worker) + Mobile PWA** | Desktop gets native feel, system tray, instant local `Pause All`, and automatic outbound connection of your PC's files, local ACP CLIs, and Ghosthands MCP. Phone gets 100% parity via the exact same React SPA as a PWA with zero second frontend codebase. | *Native mobile app:* Doubles frontend maintenance. *Pure web app on PC:* Cannot embed the local PC worker / ACP runner / tray kill switch seamlessly. |
| **Reuse `@earendil-works/pi-env` Rust binary** | Verified in `pi-env@1.11.0`: ships prebuilt binaries for **all 8 targets** (`linux/darwin/windows/android` × `x64/arm64`), including Windows ConPTY + **Windows Job Objects** (cleanly kills grandchild trees on abort), gitignore-aware `listFiles`, fuzzy search, kept PTY terminals, and stdio MCP process bridging — AND accepts a custom `Connection({ transport })` byte stream. | *Rewriting file/PTY/process execution in Node:* Reinvents hard cross-platform bugs (especially Windows orphan process trees and ConPTY) that `pi-env` already solved. |
| **First-Class Browser (CDP) & Desktop GUI via NVIDIA NOCA Controllers (Apache-2.0)** | Gives Cake native Chrome/Chromium CDP DOM-indexed browser control AND OS-accessibility desktop control (Windows UIA, macOS AX, Linux AT-SPI) with observation-bound `state_id` safety — **zero reinvention**. Combined with `pi-env` (files/shell) + Ghosthands (Android), one agent spans terminal + browser + desktop + phone seamlessly. | *Building custom Playwright + Windows UIA + macOS AX wrappers:* Huge maintenance sink and weaker state-binding safety than NOCA. |
| **MCP Apps (`SEP-1865` / `@modelcontextprotocol/ext-apps`) on Artifact Iframe** | Reuses our exact sandboxed `iframe` + `window.postMessage` bridge so Ghosthands, external dashboards, and any 3rd-party MCP server render live interactive UIs inline in Chat with **zero app-specific UI code inside Cake**. | *Hardcoding custom cards for Ghosthands and every MCP server:* Couples Cake to specific tools and explodes frontend complexity. |
| **Plain Markdown + JSONL for knowledge & run logs** | Knowledge (`knowledge/**/*.md`) and benchmark logs (`runs.jsonl`) are human-readable, git-syncable, and directly shareable with Ghosthands with zero shared packages; indexed in `ChordStore` for fast UI queries. | *Opaque DB blobs only:* Hides lessons from humans and blocks Ghosthands interop. |
| **SSE "View-Not-Gate" Streaming** | Salvaged from v1 (`docs/durable.md`): durable log is the source of truth; SSE is a disposable projection. Switching from desktop to phone mid-turn attaches cleanly to the live stream without interrupting or backpressuring the run (>4 MiB slow viewers dropped; named `event: ping` heartbeats). | *Coupling runs to one client socket:* Switching devices or locking your phone would kill active runs. |

---

## 3. Subsystem 1: Dual Agent Engine (Cake Pi + External ACP)

### 3.1 Unified `AgentSession` Interface & Honest Capability Matrix
The UI renders **Cake Pi** and **External ACP Agents** in the exact same interleaved timeline, while honestly surfacing capability pills when an external ACP agent lacks a Cake-native feature (never faking parity).

| Capability | Cake Pi (`pi-durable` + `pi-ai`, runs on Hub) | External ACP (`opencode acp`, `gemini --acp`, `claude-agent-acp`, runs on PC worker) |
| --- | --- | --- |
| Runs 24/7 even when PC is asleep | Yes (No-Env / VPS / Docker envs) | No — requires the host PC worker to be online (clearly shown as `PC offline`) |
| Controllable from both Desktop & Phone | Yes | **Yes!** Bridged over PC worker's outbound WSS tunnel |
| Interleaved live timeline (thoughts, tools, diffs, text) | Native | Native via ACP `session/update` notifications |
| Inline permission approvals | Native durable park | Native via ACP `session/request_permission` |
| Mode narrowing (`Ask` / `Plan` / `Build`) | Host-enforced grant ceiling | Mapped to ACP modes/permissions where supported; clearly badged if partial |
| Mid-turn steering | Native (`whenBusy: "steer"`) | Often queue-next-turn or cancel+reprompt; shown honestly |
| Shadow git snapshots per turn | Native | Supported on worker workspace after turn settles |
| Measured model routing & subagent cascades | Native | Agent owns its own model selection |
| Usable inside Ghosthands | Yes (`cake-agent --acp` CLI shim) | Already supported directly by Ghosthands |

### 3.2 ACP Over the Worker Tunnel (Desktop + Phone Control of Local CLIs)
Using `@agentclientprotocol/sdk` (JSON-RPC 2.0):
- **PC Worker as Local ACP Runner:** When you start a Claude Code, Gemini CLI, or OpenCode session (from desktop *or* phone), the Hub sends a `spawn_acp` RPC over the authenticated WSS tunnel to your PC worker. The PC worker spawns the unmodified local CLI over `stdio` and multiplexes its ACP JSON-RPC messages back over the tunnel.
- **ACP Client-Broker (`fs/*`, `terminal/*`, `session/request_permission`, MCP handoff):** Cake declares `fs.readTextFile`, `fs.writeTextFile`, `terminal.create`, and hands MCP configs in `session/new`. Spike A verifies for each CLI whether it honors client-brokered `fs`/`terminal` (allowing a PC-authenticated ACP CLI to even target a remote VPS/Docker workspace!) or touches local disk directly.
- **Built-In `cake-core` MCP Backloop (Giving External ACP Agents Cake Superpowers):** When Cake starts any external ACP session (`session/new` `mcpServers`), Cake automatically attaches a lightweight, user-scoped **`cake-core` MCP server** exposing:
  - `emit_artifact` — lets **Claude Code (Opus)**, **Gemini CLI**, or **OpenCode** emit first-class interactive Cake Artifacts (HTML/React/SVG/Mermaid/Markdown) straight into Cake's sandboxed drawer, plus Cake auto-detects written `.html`/`.svg` preview files for 1-click Artifact viewing.
  - `session_spawn` / `session_message` / `session_read` / `session_list` — **inter-session orchestration across BOTH Pi and ACP!** One session (e.g., Gemini Neon planning architecture) can spin up a sibling session (e.g., Claude Code Opus designing a brand/UI artifact, or DeepSeek 4.1 Flash running tests), send messages to it, and pull results/knowledge back — all strictly scoped to the same `userId`, capped by recursion/spawn budget, visible live in the **Running Strip**, and haltable via **Pause All**.
  - `knowledge_read` / `knowledge_propose` — lets external ACP agents read your scoped `brand.md`, `scope.md`, and proven `lessons/` and propose new lessons into Cake's measurable pipeline.
- **`cake-agent --acp` (for Ghosthands):** A tiny local CLI on your PC speaking ACP over `stdio` to Ghosthands and proxying turns to your Cake Hub's Pi agent so Ghosthands gets Cake's Pi agent, lessons, and benchmark logging too.

### 3.3 Subscription & ToS Reality Check (Verified 2026)
- **Claude Pro / Max (`@agentclientprotocol/claude-agent-acp`):** Anthropic proposed separating third-party/ACP usage into a separate credit pool and then **paused/delayed** that change — so today the official ACP adapter delegates to Claude Code and uses normal Pro/Max 5-hour & weekly rolling limits. *However*, Anthropic strictly bans extracting consumer OAuth tokens into unauthorized harnesses, and heavy coding loops burn 5-hour caps fast.
- **Google AI Pro (`gemini --acp`):** Native ACP support; Google similarly prohibits credential scraping or unapproved proxies, and consumer terminal tiers have shifted.
- **OpenCode (`opencode acp`):** Native ACP support; ideal for high-volume cheap subagents/tasks (e.g., DeepSeek 4.1 Flash via OpenCode Go).
- **Hard Rule:** Cake **never** extracts, stores, or proxies consumer subscription OAuth tokens from other tools. External agents authenticate strictly inside their own unmodified local CLIs on your PC; Cake's own Pi agent uses standard API keys (or local models).

### 3.4 Agent Model: `Agent` / `Mode` / `Child` (Salvaged from v1 `docs/agent-model.md`)
v1 conflated agent identity with posture (forcing separate `Build`, `Plan`, `Explore` agents and manual agent switches). v2 separates three orthogonal concepts:
1. **Agent (Identity — conversation-scoped):** Engine (`pi` or ACP binary), default model, charter, and max grant axes (`read | write | execute | spawn`).
2. **Mode (Posture — turn-scoped, strictly narrowing):** `effectiveGrants = agentGrants ∩ modeCeiling`.
   - `Ask` — `none` (or read-only if workspace attached): fast answers, zero side effects.
   - `Plan` — `read`: explores codebase, outputs ordered steps + checks + open questions, ends with **Approve & Build** on the **same conversation**.
   - `Build` — `read + write + execute`: full generate-test-repair loop.
   - `Verify` *(child/subagent posture)* — `read + execute` (**no `write`**): fixes v1's bug where `verify` stripped shell access and broke test suites that write cache files.
3. **Child & Peer Sessions (Cross-Engine Orchestration):** Built directly on `pi-durable`'s native task-graph primitives (`createConversation`, `background` tasks, `SubmissionSettled`) plus the `cake-core` MCP tools (`session_spawn`, `session_message`, `session_read`) so **both Pi and external ACP agents** can spawn sibling sessions, pass briefs, and pull knowledge/results across sessions (e.g., a Gemini Neon session spawning a Claude Code Opus session for a brand/UI artifact). Spawned *only* for **independence** (uncontaminated verification/review), **separation** (specialized model/engine or parallel work), or **isolation** (noisy procedures that would pollute parent context). Default max depth = `1` (evidence `[S-25]`: multi-agent costs ~15× chat tokens when abused).

### 3.5 Provider Resilience (Salvaged from v1 `docs/providers.md`)
- **Distinguish HTTP `429` throttle vs. quota exhaustion:** Check response body first, then short reset windows (≤2 min). Transparently sleep + jitter on short throttles instead of marking an account dead (which killed 6 concurrent OpenCode Go sessions at once in v1).
- **Pre-delta failover only:** Fail over to a fallback key/provider *only before the first content delta* — never splice half an answer across two models. Never fail over on `401/403` (surface re-auth immediately).

---

## 4. Subsystem 2: Execution Environments, Outbound Workers & Snapshots

### 4.1 Five Environment Types, One `ExecutionEnv` Interface
1. **No Environment (`none`):** Everyday general chat directly on the Hub (works 24/7 from desktop and phone).
2. **Home PC (`worker:pc`, embedded in Electron app):** Runs `cake-worker` combining **`pi-env`** (files + ConPTY + Windows Job Objects), **NVIDIA NOCA Controllers** (Browser CDP/DOM + Desktop GUI UIA/AX/AT-SPI, gated by explicit `Browser` & `Desktop` permission switches), local ACP CLIs, and local Ghosthands MCP bridge.
3. **Any Remote Machine (`worker:remote`):** Standalone `cake-worker` binary on any VPS, second laptop, or Android Termux (files & shell only — never phone UI).
4. **Docker Container (`docker`):** Optional isolated container environment on the Hub VPS (enabled per user via a single `canUseHubDocker` admin toggle so trusted friends/family can code from the web app with zero desktop setup) or on a user's own worker host using `pi-env` over `docker exec`.
5. **Android Phone via Ghosthands (`mcp:ghosthands`):** Linked over `127.0.0.1` MCP on your PC (bridged to Hub via the PC worker with explicit opt-in permission + Pause All); Cake never rebuilds adb/scrcpy.

### 4.2 Outbound Env Worker (`cake-worker`) Security Architecture — **Sacred Zone #4**
Because a remote VPS Hub can dispatch actions to your home PC over `cake-worker`, **local sovereignty on the worker is non-negotiable**:

- **Outbound-only transport (zero open inbound ports):** `cake-worker` dials out over `wss://<your-hub>/worker/connect` using TLS. Works behind any home router, corporate NAT, or 5G mobile network with zero port forwarding and zero Tailscale setup.
- **Pairing & Cryptographic Identity:**
  1. Click **Pair New Worker** in Cake → Hub issues a short-lived (5 min) 6-digit pairing code.
  2. Run `cake-worker pair --hub https://cake.yourdomain.com --code <6-digit> --root <dir>` (or one-click pair inside the Electron desktop app).
  3. Worker generates an Ed25519 keypair, completes pairing, pins the Hub's public key, and the Hub pins the worker's public key.
- **Worker-Side Policy Enforcement (Defense in Depth):**
  - Even if the VPS Hub were compromised, it cannot silently escalate access on your PC.
  - `cake-worker` reads a **local** policy file (`~/.cake-worker/policy.json`: `allowedRoots`, `allowRead`, `allowWrite`, `allowShell`, `allowBrowser`, `allowDesktop`, `allowNetwork`, `allowedAcpBinaries`, `allowLocalMcpBridge`, `deniedCommandPatterns`). `allowBrowser` and `allowDesktop` default **off** until explicitly enabled per environment.
  - `cake-worker` inspects the framed `pi-env` JSON header (`u32 len | u8 type | u32 id | u32 jsonLen | utf8 json | payload`) *before* forwarding frames to `pi-env serve --token <hex>`, canonicalizes paths against `allowedRoots` (with `noFollow` symlink checks), and rejects disallowed ops locally on the worker.
- **NOCA Runtime Reliability & Safety Invariants:**
  - **Reconcile, never blindly replay:** If the worker WebSocket drops mid-command (Wi-Fi blip or Hub restart), never blindly re-run an uncertain side-effecting action — reconcile against the worker's live state/activity log first.
  - **Observation-bound actions (`state_id`):** Every Browser CDP and Desktop GUI action carries the `state_id` of the observation it came from; if a popup or focus shift occurred, the controller rejects the stale action automatically.
  - **Instant Revoke & Global Pause All:** Revoking or hitting `Pause All` (desktop, phone, or tray) halts `pi-env` Job Objects/process groups, NOCA Browser/Desktop controllers, AND Ghosthands simultaneously.
- **Append-Only Activity Log:** Every file read/write, shell command, ACP call, and MCP call is logged locally on the worker *and* streamed live to Cake's Environments screen (visible on both desktop and phone).
- **Liveness Probes, Not Arbitrary Command Timeouts** *(salvaged from v1)*: Probe worker health (`lstat /` every 10s; 3 misses → mark `Offline`) instead of killing legitimate 10-minute builds.

### 4.3 Local OS Sandboxing Reality Check
Research on Claude Code and Codex CLI confirms an important platform asymmetry:
- **Linux / WSL2:** Strong unprivileged process sandboxing via **Bubblewrap (`bwrap`) / Landlock**.
- **macOS:** Process sandboxing via **Seatbelt (`sandbox-exec`)** (write-restricted to workspace).
- **Windows (native):** No lightweight unprivileged equivalent to `bwrap`/`Seatbelt` for arbitrary CLI child processes.
- **Cake v2 Policy:** Be 100% honest with the user. On Linux/macOS, optional workspace-write sandboxing can wrap shell execs; on Windows (or any OS when running **untrusted third-party repos**), Cake explicitly recommends a **Docker sandbox** or **WSL2 worker** rather than pretending host-level regex checks are container isolation.

### 4.4 Moving a Chat Between Environments (Exact Contract & Mechanism)
Moving a conversation (e.g., `Home PC` → `VPS Docker` when you close your laptop and switch to your phone) always shows a clear pre-flight checklist:

| Moves Cleanly | Does NOT Move (Explicitly Warned Before Confirm) |
| --- | --- |
| Full conversation transcript + active mode (`Ask`/`Plan`/`Build`) | Running background processes, dev servers, open PTYs |
| Active git branch + uncommitted changes (optional transfer) | Local OAuth logins, SSH agent state, `.env` secrets |
| Scoped lessons & run telemetry context | Host-only `127.0.0.1` MCP servers (Ghosthands) & PC-only ACP CLIs |

- **Zero-Pollution Git Transfer Mechanism:**
  1. On source env, create a temporary git index (`GIT_INDEX_FILE`), stage tracked + untracked files (respecting `.gitignore` + 50 MB cap), create a dangling commit via `git write-tree` + `git commit-tree` with parent `HEAD` (touches **zero** branches, leaves **zero** WIP commits in `git log`).
  2. Run `git bundle create transfer.bundle <baseSha>..<tmpCommit>` (handles binaries, renames, deletions, and untracked files natively).
  3. Stream `transfer.bundle` through the Hub to target env, verify base commit exists (or fetch), unpack cleanly into working tree without altering `HEAD`.

### 4.5 Cross-Platform Shadow Git Snapshots (Salvaged & Fixed from v1)
v1's out-of-tree shadow git snapshots (`GIT_DIR` outside the repo, never touching project `.git`, automatic post-turn commit, pre-restore undo point) are preserved — **and fixed for Windows/macOS**:
- Store shadow repo under the worker's data dir (`~/.cake-worker/snapshots/<workspaceHash>.git`).
- Execute strictly via direct argv `env.exec(['git', '--git-dir=...', '--work-tree=...', ...])` + `ExecutionEnv` FS methods (`listFiles`, `fileInfo`, `writeFile`) — **zero `sh -c`, zero GNU `find -printf`**.
- Exclude `.git`, `.cake`, rebuildable caches (`node_modules`, `.venv`, `dist`, `.turbo`), and files >50 MB (reporting skipped large files once in the next turn reminder).
- Cap diffs at 256 KB with explicit truncation notice; always take an undo snapshot *before* any restore or hunk revert so **nothing is ever a one-way door**.

---

## 5. Subsystem 3: Permissions, Approvals & Untrusted-Data Security

**Sacred Zone #3.** Fixes two major v1 blind spots (MCP/skill tools bypassed `gateTool()`, and delegated subagents missed MCP/skills).

1. **Invite-Only Multi-Tenant Auth & Isolation (Sacred Zone #2):**
   - `users(id, username, passwordHash, isAdmin, canUseHubDocker, createdAt)` + one-time `invites(token, createdBy, expiresAt)`. No open public signups, no RBAC role tables.
   - **Strict tenant scoping from line 1:** Every repository query requires `userId` (never close over a single global `ownerId`). Each user's API keys are encrypted with a per-user derived key (`HKDF(CAKE_MASTER_KEY, userId)`), and each user's `cake-worker` binds strictly to their own `userId` — User A can never see or execute on User B's PC worker or keys.
   - `HttpOnly` `Secure` session cookies, optional TOTP/passkey, and per-IP login throttling.
2. **One Unified Tool + Approval Pipeline:** Every tool call — built-in (`read`/`write`/`edit`/`bash`/`git`), skills, MCP tools (`mcp__ghosthands__*`), delegated children, and ACP `session/request_permission` — flows through the exact same gate.
3. **Grants vs. Approvals vs. Permission Switch:**
   - **Grants** (mode ceiling ∩ agent axes): decides whether a tool exists at all in this turn.
   - **Approval policy** (`allow` / `ask` / `deny`, layered `built-in defaults → environment → project`): built-in defaults allow normal dev work and hold destructive/egress shapes (`rm -rf`, `git push`, `git reset --hard`, `curl|sh`, `sudo`, writes outside allowed roots, remote restarts).
   - **`Ask` vs. `YOLO` switch:** Orthogonal to grants and `deny`. YOLO skips `ask` prompts (still logs every auto-approved call), never widens a mode ceiling (`Plan` under YOLO still cannot write), and never overrides `deny`.
4. **Durable Exact-Call Approvals + Audit-First (NOCA Invariant):** `ask` parks the run durably in `ChordStore` (so you can start a task on desktop and approve from your phone 10 minutes later). Every `Allow Once` approval is cryptographically bound to the **exact canonical tool name + argument hash** (preventing argument tampering or race conditions), and the decision (`Allow Once` / `Allow for Session` / `Deny + reason`) commits to the audit log *before* resuming execution.
5. **Structural Prompt-Injection Defenses (CaMeL-Inspired + Ghosthands Principle #5):**
   - Untrusted content (web pages, repo files, shell stdout, MCP results) carries explicit provenance boundaries and can **never** mutate approval policies, worker permissions, or tool grants.
   - **Zero secrets in shell env vars** *(salvaged from v1)*: Hub encrypts API keys at rest (AES-256-GCM with `CAKE_MASTER_KEY`); credentials inside environments are materialized only as `0600` files where required, never exported into `process.env` where `env` dumps leak them into transcripts.
   - **Nested call safety:** If a script/codemode/subagent triggers an `ask` tool without an interactive approval path, refuse loudly rather than running unreviewed.

---

## 6. Subsystem 4: Prompting, Self-Learning & Local Benchmarking

### 6.1 Evidence-Backed Prompting (Salvaged from v1 `prompt-evidence.md` & `prompts.md`)
- **Mechanisms beat prose:** Repo overviews in context files add +20% cost for minimal gain (`[S-09]`), and recall degrades with prompt length across 18 models (`[S-02]`). Keep system prompts tight and deterministic.
- **Live deterministic per-turn composition (no v1 freeze bug):** Pure fragment composition with zero timestamps/random IDs in the system prefix → 100% KV prompt-cache hit on unchanged turns, while deliberate config/mode changes take effect immediately on the next turn (emitting a 1-line `prompt.changed` event).
- **6-field structured tool descriptions:** 97.1% of MCP tool descriptions have defects (`[S-12]`) and wording shifts tool selection **>10×** (`[S-13]`). Every built-in tool follows: `<purpose>. Use when <trigger>. Do not use <anti-trigger>; use <other>. Returns <shape>. On failure <action>. Limits: <numbers>.`
- **Deferred MCP tool loading:** Use `pi-durable`'s built-in `deferred: true` + `createToolSearchExtension` so connecting Ghosthands + MCP servers doesn't dump 100 schemas into every request.
- **Stable vs. volatile turn reminder + Pinned State:** Volatile state (diff summary, worker status) rides in the user turn reminder (collapsing unchanged context to a ~130-token digest). A single compact **Pinned State** block (≤4,000 chars, whole-doc replace) sits outside compaction so explicit architectural decisions and negative knowledge survive compaction (which otherwise drops process rules ~6× more often than specs, `[S-20]`, `[S-21]`).

### 6.2 Self-Learning Knowledge System (ACE Playbooks + SWE-MEM Safeguards)
Research (*ACE*, *SWE-bench-CL*, *SWE-MEM*) shows two opposing truths:
- **Playbooks beat summaries:** Granular evolving rules lift agent performance (+10.6% on agent tasks, +13pp on AppWorld) where summaries suffer "brevity bias."
- **Unbounded injection poisons context:** Dumping unverified or stale lessons into prompts causes token bloat, attention decay, and regressions.
- **Statistical noise reality (v1 `[S-08]`):** Identical coding runs only agree **87.7%** of the time (1 in 8 tasks flips). A single successful run **cannot** prove a lesson helped.

**Cake v2's Evidence-Backed Design:**
1. **Unified Scoped Knowledge Tree — Plain Markdown + Frontmatter (Portable & Model-Agnostic):**
   Instead of separate CRUD databases for profiles, brand guides, project docs, and lessons, **agent knowledge lives in one Git-friendly, model-agnostic Markdown tree** (while private personal/ops systems stay external and are queried on demand per-user via MCP):
   ```text
   <hub-data>/knowledge/<userId>/
     me/
       preferences.md                 # Lightweight coding/working preferences (≤300 tok)
     global/<slug>.md                 # Proven cross-project lessons
     domain/<lang-or-stack>/<slug>.md # Stack rules (typescript, electron, postgres, design)
     project/<project-slug>/
       scope.md                       # 3-line Focus Card (Goal / In Scope Now / Not Now)
       brand.md                       # Brand guide (palette, type, voice, UI rules)
       spec.md                        # Living architecture & product spec
       lessons/<slug>.md              # Proven project-specific lessons
     app/<slug>/<slug>.md             # Narrowest scope (e.g., ghosthands/lichess)
   ```
   **Scope precedence:** `me / global < domain < project < app` — **narrowest matching scope wins**.
   **Task-type-aware loading:** `brand.md` is injected only on `ui-design` / `frontend` / `brand` tasks (never wasting tokens during a backend bugfix). Proven lessons that generalize cleanly can be promoted from `project/` → `domain/` or `global/` with one click so every past project compounds into future ones.
   ```markdown
   ---
   id: project:cake-v2/backoff-jitter
   scope: project/cake-v2
   status: proven            # proposed | testing | proven | reverted
   createdFromRun: run_01J9M8
   updatedAt: 2026-12-25T03:00:00Z
   tokenCost: 42
   metrics:
     baselineRuns: 6
     baselinePassRate: 0.67
     withLessonRuns: 6
     withLessonPassRate: 1.00
     medianDurationDeltaPct: -18
     medianCostDeltaUsd: -0.01
   ---
   Every outbound worker reconnect timer must cap at 30s with ±20% jitter
   and accept an AbortSignal so Revoke kills pending reconnects immediately.
   ```
2. **Strict Injection Budget:** Auto-inject only `proven` (and active `testing`) lessons matching the current narrowest scope up to a hard **500-token cap**. Deeper playbooks stay searchable on demand via `knowledge_read`.
3. **Measurable Lifecycle (No Vibes Allowed):**
   - `proposed` → extracted after a resolved failure or user correction (always visible, never silently hidden).
   - `testing` → evaluated across **paired repeated runs (minimum 5 runs)** against baseline tasks/checks.
   - `proven` → promoted only when repeated runs show net improvement in pass rate, latency, or cost with zero regression.
   - `reverted` → automatically demoted (or one-click **Undo** by user) if metrics regress; stays on disk as `status: reverted` so the agent doesn't re-propose the same failed lesson.

### 6.3 Universal Run Log & KV-Cache-Safe Model Routing
Every run — Pi or ACP — appends one record to `<hub-data>/runs.jsonl` (indexed in `ChordStore` for instant desktop/phone queries):

```json
{
  "runId": "run_01J9P2...",
  "timestamp": "2026-12-25T03:40:12Z",
  "threadId": "thr_...",
  "taskType": "small-edit",
  "agent": "pi",
  "model": "deepseek-v4.1-flash",
  "environment": "home-pc",
  "mode": "build",
  "durationMs": 4280,
  "tokensIn": 6120,
  "tokensCacheRead": 4800,
  "tokensOut": 410,
  "costUsd": 0.0038,
  "outcome": "pass",
  "verificationTier": "deterministic",
  "verifiedBy": "vitest:exit-0",
  "lessonsApplied": ["project:cake-v2/backoff-jitter"]
}
```

- **Evidence-Gated Completion & Verification Hierarchy (NOCA Invariant + v1 `[S-16]`, `[S-30]`):** A task/run cannot be marked `pass` simply because the model claims it is done — every verified completion must point to a **recorded observation/check ID** in the trajectory. Because LLM judges err on **38%** of checkable verdicts, every run records its `verificationTier`:
  1. `deterministic` — test suite exit code, typecheck, regex/output check, or Ghosthands structured adapter assertion *(highest weight in benchmarks)*.
  2. `human` — explicit user approval / commit / thumbs-up.
  3. `llm-judge` — flagged as noisy, never sole basis for routing changes.
  4. `unverified` — logged for cost/latency only, excluded from pass-rate leaderboards.
- **KV-Cache-Safe Cross-Engine Task Routing (Pi + ACP):**
  - *Empirical trap avoided:* Switching models mid-thread triggers a cold KV-cache re-prefill that erases savings.
  - *How Cake routes instead:* Each `taskType` maps to your chosen **engine + model pair across BOTH Pi and external ACP agents** — seeded by your real-world preferences and continuously tested against your own `runs.jsonl` history whenever new models drop:
    - Example defaults: `ui-design` / `brand-artifact` → `Claude Code (ACP · Opus)`, `systems-architecture` → `Pi (Gemini Neon)`, `repo-search` / `small-edit` → `Pi / OpenCode (DeepSeek 4.1 Flash)`, `phone-action` → `Ghosthands Helper (Code) → MCP`.
  - Keep each active thread **sticky to one engine/model** (preserving KV prompt cache), and apply routing at **clean context boundaries**:
    1. **Code/helper first** (e.g., Ghosthands Lichess adapter = 0 screenshots, $0.000).
    2. **Delegated subagents** (repo search, log triage, lint/test loops = 70–80% of agent calls at <10% of spend).
    3. **New threads & workflow steps** by `taskType` (using your routing map + local benchmark table).
    4. **Check-verified cascade:** Cheap model writes patch → deterministic check fails → escalate fresh retry to frontier model.
- **Opt-In Open Benchmark Export:** Strictly manual opt-in; exports only `{ schema, taskType, model, agent, durationMs, tokens, costUsd, outcome, verificationTier }` — **never** prompts, typed text, code, file paths, or account names. User previews exact JSON before export.

---

## 7. Subsystem 5: Artifacts, Sharing, Multi-Device Sync & Focus Guardrails

*Reason:* Sharing an interactive artifact, a clean conversation transcript, or collaborating with a friend inside a single live session is a core daily joy — and already proven clean in v1 (`docs/sharing.md`) without requiring multi-user accounts or RBAC.

### 7.1 Artifacts & MCP Apps (`SEP-1865`)
- **Claude-Style Artifacts:** Agents can emit named, versioned **Artifacts** inside a conversation (interactive HTML/CSS/JS, React preview, SVG, Mermaid diagrams, Markdown docs, or downloadable files).
- **MCP Apps (`@modelcontextprotocol/ext-apps` / `SEP-1865`):** Any MCP server (Ghosthands, external personal/ops dashboards, DB browsers, 3rd-party tools) can return a `ui://` resource (`text/html;profile=mcp-app`) that renders inline inside Chat on the **exact same sandboxed iframe** via `window.postMessage` JSON-RPC + declarative CSP — unlocking rich live tool UIs with **zero custom app-specific UI code in Cake**.
- **Safe Rendering:** Both Artifacts and MCP Apps always render inside a strictly sandboxed `iframe` (`sandbox="allow-scripts"`, no `allow-same-origin`, strict CSP) so untrusted or generated code can never read Cake session cookies or call the Hub API directly.
- Artifacts open smoothly alongside (or over on mobile) the Chat screen — no custom drag-split window manager needed.

### 7.2 Public Share Links (Salvaged Directly from v1 `docs/sharing.md`)
A share link (`/s/:token`) opens **one conversation** or **one artifact** for anyone with the URL, with zero account required:
- **Security & Privacy Invariants (Sacred Zone #2 & #3):**
  - 32-byte random base64url token; unknown, expired, and revoked tokens all return the exact same `404` (anti-enumeration).
  - Public routes run outside the owner session hook, rate-limited per IP (60 req/min before token lookup), with `X-Robots-Tag: noindex, nofollow, noarchive`, strict CSP, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`.
  - **Dynamic scope filtering on every read:** Owner toggles what a conversation link includes (`toolCalls`, `subagents`, `artifacts`, all default **off**). Editing scope updates the existing link immediately; revoking kills it immediately.
  - **Hard redaction guarantee:** Shared views *never* expose thinking blocks, system prompts, offered tool lists, secrets, environment/worker info, or other conversations.
- **Rich Link Previews (Discord / WhatsApp / Telegram / iMessage):** `GET /s/:token` injects escaped Open Graph (`og:title`, `og:description`, `og:image`, `twitter:card`) directly into `<head>` from the already-redacted public view so pasted links render rich cards without crawlers running JS.

### 7.3 Shared Projects & Shared Sessions (Friends & Family Collaboration)
Extends sharing cleanly to **both** Hub friends (with accounts) and outside guests (link-only), without RBAC bloat:
- **Shared Projects (Hub friends):** A minimal `project_members(projectId, userId)` join lets you invite another friend on the same Hub into a project so you share its conversations, scoped project lessons (`knowledge/project/<slug>/`), and artifacts.
  - **Non-negotiable sovereignty:** Sharing a project **never** shares your private PC worker or API keys automatically. Each member runs tools on their own PC worker (or an explicitly shared container env), and tool approvals always belong to the **environment owner**.
- **Shared Sessions via Link (outside guests or quick co-chat):** Two modes per `/s/:token` link:
  1. `view` *(default)* — read-only snapshot or live-updating watch view of the thread / artifact.
  2. `collaborate` — friend joins that single session with a display name (no account required, revocable in one click) to watch live and post messages alongside you.
- **Strict Owner-Only Sovereignty (Non-Negotiable):**
  - A link guest in a `collaborate` session can **never** approve tool calls (`session/request_permission`), switch `Ask`/`YOLO`, widen modes, touch environments/workers, view other threads, or change settings.
  - **Principle #5 applied to guests:** Every guest message is clearly tagged (`guest:<name>`) and treated as **untrusted input** by the approval layer — link-shared sessions default to `No Environment` / `Ask` (or artifact generation) unless the owner explicitly approves every tool call.
  - **Principle #4 visibility:** Active participants appear live in the Chat header (`2 in session · Revoke`), and revoking a link disconnects all guest SSE streams immediately.
- **Optional Friend Knowledge & Benchmark Sharing:** Friends on the same Hub keep their own private `knowledge/` and can opt in to share **proven** lessons and anonymized benchmarks with the Hub pool (mirroring Ghosthands' measurable shared-knowledge model).

### 7.4 Seamless Multi-Device Live Sync (Desktop + Phone Open Simultaneously)
*Reason:* Starting a run on PC and monitoring/approving/steering it from your phone on a break is a core daily workflow — both devices must stay perfectly in sync without duplicate state, stale approval popups, or lost events when a phone sleeps.

- **Monotonic Event Cursor (`?afterSeq=N`):** Every thread event (stream deltas, tool steps, approvals, mode changes, diffs, stop reasons) carries a monotonic sequence number. Desktop Electron, desktop web, and phone PWA all subscribe concurrently; on reconnect, phone wake (`visibilitychange` / `online`), or opening a second device, the client replays only `seq > N` — zero duplicates, zero missed steps, zero flicker.
- **Idempotent Multi-Device Mutations (`clientMutationId`):** Approving a tool call, approving a plan, steering, or pausing carries an idempotency key. Tapping **Allow Once** on your phone immediately broadcasts `approval.resolved` over SSE and collapses the approval card on your desktop within <100ms (preventing double-approval races).
- **Synced Composer Draft & Read Cursor:** Lightweight debounced draft sync per thread so half-typed prompts or scroll position travel cleanly when moving between PC and phone.
- **High-Signal Web Push (VAPID) for Mobile PWA:** Self-hosted W3C Web Push (zero Firebase/third-party cloud; ~90–95% reliable on Android Chrome, works on iOS Safari when added to Home Screen) firing **strictly** on four attention-worthy events — `approval_needed`, `plan_ready`, `run_completed`, `run_failed` — with deep-link straight to the thread. Client silently re-verifies push subscription on every app open (mitigating iOS background eviction), and payloads stay tiny (<4 KB) as wake-up pointers to the Hub.

### 7.5 Project Focus Guardrails & Project Kickstart
*Reason:* Keep Cake focused strictly on the agent loop (full task/life backlogs belong in external tools connected via MCP), while giving every user just enough built-in anti-scope-creep friction so active builds don't derail:

1. **Active vs. Parked Projects (Soft Cap = 3):** Projects in Cake's sidebar have only two states — **Active** (pinned at top, soft cap 3) and **Parked** (collapsed cleanly out of sight). Activating a 4th gives a gentle, non-blocking nudge (*"3 active projects already — park one first, or add anyway?"*).
2. **3-Line Project Scope Card + Gentle Agent Guard:** Each active project has an optional 3-line Markdown focus card (`project/<slug>/scope.md`: `Goal`, `In Scope Now`, `Not Now`) that rides in tight project context. If you drift mid-chat (*"also add a billing system"*), the agent flags it once and offers to park the idea in `Not Now` (or via a connected MCP tracker) instead of derailing the build.
3. **One-Click Project Kickstart (Idea → Spec → Brand & Rough UI Artifact):** Launchable directly from Cake `Start` *or* via deep-link/API from external apps, running a lightweight 2-step preset over your cross-engine task router:
   - *Step 1 (Research & Spec):* Routes to your `systems-architecture` agent (e.g., Pi · Gemini Neon) → audits assumptions with real facts and writes `project/<slug>/spec.md` + `scope.md`.
   - *Step 2 (Brand & Rough UI):* Routes to your `ui-design` agent (e.g., Claude Code ACP · Opus) → reads `spec.md` + preferences and produces `project/<slug>/brand.md` + an interactive sandboxed UI Artifact preview.

---

## 8. Subsystem 6: The 5 Daily-Driver Screens (UI Functional Contract)

*Exact information architecture, states, and actions for Claude Code + Opus to design visually. Works responsively on both Desktop (Electron) and Phone (Mobile Web/PWA). Artifacts, Share Links, and Shared Sessions integrate directly into Chat + the compact Settings modal (no extra top-level screens).*

### Minimal Global Chrome (Shared Across All 5 Screens)
- **Navigation:** Exactly **5 top-level screens** (`Start`, `Chat`, `Changes`, `Environments`, `Learning`) + compact **Active Focus** projects (soft cap 3; **Parked** projects collapsed below) + **Recent Chats** list (title, environment badge, live status dot).
- **Compact Settings Modal** (NOT a 12-page mall): Only 5 compact sections — Account (password/TOTP + Hub URL on desktop + admin Invite Links if `isAdmin`), API Keys (encrypted per-user on Hub), ACP Local CLIs (detected on connected PC worker + auth note + `cake-agent --acp` status for Ghosthands), Linked MCP Servers (e.g., Ghosthands), and Notifications (Web Push) / Shared Links / Appearance.
- **Always-Visible Background Strip + Global `Pause All`:** Shows real active background tasks (active runs, subagents, benchmark replays, Ghosthands actions) with exact elapsed time/step and one-click **Pause All** (synced across desktop, phone, and local tray).

### Screen 1: Start
- **Goal:** Start any task — casual non-coding question, PC code edit, VPS ops, or Ghosthands phone flow — in <3 seconds on desktop or phone.
- **Controls:** Universal composer with attachment drop/paste, **Environment picker** (`No Environment`, `Home PC` + folder picker, connected `Workers`, optional `Docker`, `Ghosthands MCP`), **Agent picker** (`Pi · Auto` or PC-hosted ACP CLIs), **Mode selector** (`Ask` / `Plan` / `Build`).
- **Secondary content:** Recent chats across all environments + **Kickstart New Project** shortcut + today's compact real-data summary (runs, verified pass %, spend, online workers).

### Screen 2: Chat (with Live Tool Timeline)
- **Header:** Thread title (editable), clickable **Environment badge** (shows online/offline state; opens **Move Chat** pre-flight modal), **Agent badge**, **Share / Live Session button** (opens share scope/mode popover + shows active guest count when shared), quick link to `Changes` badge (`± N files`).
- **Honest Capability Strip:** Shown when using an external ACP agent (or narrowed mode / offline PC worker) so the user always sees exact capabilities and limits (e.g., `External ACP on Home PC · ✗ No mid-turn steer`). Hidden for plain No-Environment general chat.
- **Interleaved Live Timeline (fixing v1's flat tool-dump bug):** Every turn records strict step linkage so live streaming, device switches (desktop ↔ phone), and reloaded history render identically:
  - Collapsible thinking blocks (model + duration + cost).
  - Chronological tool cards (file reads/edits, streamed shell output with live PTY peek, subagent child cards).
  - **Artifact & MCP App Cards (`SEP-1865`):** Inline cards/widgets rendered in our sandboxed iframe — covers Claude-style Artifacts (with version switcher & one-click Share) AND live interactive **MCP Apps** from Ghosthands (showing what the phone adapter read/checked/held back), external dashboards, or any 3rd-party MCP server.
  - **Inline Approval Cards:** Exact command/path, matched rule, and `Allow Once` / `Allow for Session` / `Deny (with reason)` — answerable by the owner only, from phone or desktop.
  - **Plan Approval Card (`Plan` mode):** Ordered steps, target files, checks, open questions, and **Approve & Continue in Build Mode**.
  - **Derived Single Stop-Reason Banner** above composer whenever a run cannot proceed (`session error > pending approval > failed check > worker offline`).
- **Composer:** Mode switcher (`Ask` / `Plan` / `Build`), orthogonal `Ask / YOLO` toggle, file/image attachment support, synced draft across desktop/phone, mid-turn steer (for Pi) / stop button.

### Screen 3: Changes / Diff
- **Goal:** Inspect, verify, undo, or commit every file change from desktop or phone.
- **Left rail / drawer:** **Turn Snapshot Timeline** (every turn that modified files, clickable to inspect or restore) + **Changed Files** tree (`A` / `M` / `D`, `+`/`-` line counts).
- **Main view:** Syntax-highlighted unified diff (capped safely with truncation notice on huge diffs) + hunk-level revert.
- **Actions:** `Run Checks` (executes repo checks and logs deterministic verification to `runs.jsonl`), `Revert File`, `Restore Snapshot` (always saves an undo snapshot first), `Commit`.

### Screen 4: Environments & Workers
- **Goal:** Full visibility and control over every machine or device an agent can touch.
- **Environment Cards:** `Home PC (Electron Worker)`, standalone remote `cake-worker` nodes (VPS, laptop, Termux phone shell), optional `Docker` containers, and linked `Ghosthands MCP` phones. Shows connection status (`Online · Outbound WSS · 24ms` / `Offline (PC asleep)`), root path, bridged ACP CLIs, and **Revoke** button.
- **Per-Environment Permission Matrix:** Clickable toggles for `Read`, `Write`, `Shell`, `Browser (CDP)`, `Desktop (GUI)`, `Network`, `MCP` (clearly showing local worker-side policy boundaries; `Browser` and `Desktop` default off until enabled).
- **Pair New Worker Flow:** Generates one-time 6-digit pairing code + copyable install/pair command + Ed25519 key-pinning confirmation.
- **Live Activity Log:** Real-time append-only table of every command, file path, exit code, duration, and agent across all environments.

### Screen 5: Learning & Benchmarks
- **Sub-view A — Knowledge, Brands & Learned Lessons:**
  - Scope filter (`All`, `Me`, `Global`, `Domain`, `Project (Spec/Brand/Lessons)`, `App`) showing narrowest-wins resolution and quick Markdown view/edit for `me/preferences.md` and project `brand.md` / `scope.md`.
  - Each lesson card displays: scope badge, plain-language rule, source run link, status (`Proposed`, `Testing N/5`, `Proven`, `Reverted`), **measured deltas** (`Pass %`, `Median Time`, `Median Cost`), **Promote to Global/Domain**, **Inspect/Edit Markdown**, and one-click **Undo / Disable**.
- **Sub-view B — Task Routing, Benchmarks & Run Log:**
  - **Task-Type Routing & "Cheapest Thing That Works" Matrix:** Maps each `taskType` (`ui-design`, `systems-architecture`, `repo-search`, `small-edit`, `phone-action`, `general-qa`) to any Pi model or ACP agent, showing real verified pass rate, median latency, and median cost side-by-side — with one-click **Apply Measured Defaults** or **Benchmark New Model**.
  - **Universal Run Log Table:** Every run from `runs.jsonl` (`runId`, `taskType`, `agent/model`, `time`, `tokens`, `cost`, `outcome`, `verificationTier + verifiedBy`), clickable to inspect raw JSON.
  - **Opt-In Open Benchmark Export:** Previews the exact anonymized JSON before copying/exporting.

---

## 9. Explicit "Will NOT Build" List (Anti-Scope Contract)

Every item below existed (or was planned) in v1 and is **explicitly banned from v2.0** unless repeated daily pain proves it strictly necessary:

1. **Public open-signup SaaS, billing, or RBAC role/permission matrices** — Invite-only friends & family tenancy (`isAdmin` + `canUseHubDocker` booleans + `project_members`) plus token-scoped share links only.
2. **12-page Settings mall** — Replaced by a single compact Settings modal.
3. **Mandatory VPS Docker containers for every chat** — Docker is strictly an optional environment; No-Env chat and outbound PC/VPS workers need zero Docker socket.
4. **CipherGate external secrets daemon & socket proxy labyrinth** — Replaced by AES-256-GCM encryption at rest (`CAKE_MASTER_KEY`) and a clean 2-container VPS stack (`cake-hub` + `postgres`).
5. **57 hand-written Postgres migrations & 60 relational tables** — Replaced by `ChordStore` (`chord-postgres` in prod, `node:sqlite` in dev/tests) + plain Markdown/JSONL files.
6. **Complex model routing tier / quota meter / dollar budget engine** — Replaced by sticky-thread models + clean-boundary measured routing.
7. **Complex webhook/trigger/GitHub-release-poller engine (v1 `triggers`)** — Out of v2.0 core. *(Use Renovate for GitHub dependency PRs today; a tiny post-core recurring maintenance runner can earn its place later once Slices 1–6 are rock-solid.)*
8. **Library / Pantry remote marketplace & version-diff installer** — Knowledge and skills are plain Markdown folders.
9. **Custom VS-Code recursive drag-and-split panel layout engine** — Simple, responsive layouts that work cleanly on both desktop and phone.
10. **4-scope feature-flag / text-override / dependency-solver matrix (`v1 docs/features.md`)** — Premature complexity before real usage data exists.
11. **Per-project capability exclusion join tables** — Replaced by narrowest-scope-wins Markdown files.
12. **Vanity Insights charts** — Replaced by actionable Learning & Benchmark tables.
13. **Browser-based SSH key manager & host auto-updater socket** — Use worker pairing and normal container updates.
14. **Custom Android phone control UI & separate native mobile app** — Ghosthands owns phone control (MCP); responsive PWA gives phone parity for free.
15. **Personal Life OS & Project-Management Suite (banking, comms, appointments, CRM, service monitoring, Kanban/Gantt)** — External life/ops apps connect per-user via scoped MCP or deep-link to Cake's API; Cake stays strictly a universal AI harness with just Active/Parked projects and a 3-line Project Scope Card.

---

## 10. Engineering Rules & The 4 Sacred Zones

- **Move fast, break things everywhere else:** UI screens, styling, prompts, diff widgets, and experimental views are written fast and deleted ruthlessly if they don't feel great in daily use.
- **Strict contracts, careful review, and solid tests ONLY on the 4 Sacred Zones:**
  1. **User Data:** `ChordStore` durability (`chord-postgres` + SQLite), `knowledge/**/*.md`, `runs.jsonl`, cross-platform shadow git snapshots (always undoable).
  2. **Secrets & Credentials:** Invite-only multi-tenant isolation (`userId` on every query), per-user HKDF-derived AES-256-GCM encryption at rest, zero plaintext secrets in logs/transcripts/env vars, never scrape/proxy consumer subscription OAuth tokens.
  3. **Permissions & Approvals:** Unified gate for every tool/MCP/ACP/child call, mode ceilings enforced outside the prompt, audit-before-resume, untrusted-data isolation.
  4. **Env Worker:** Outbound-only WSS transport, one-time pairing + Ed25519 key pinning, **worker-side** policy enforcement on `pi-env` frames & local ACP/MCP bridges, instant revoke + process-group/Job-Object kill, append-only activity log.

---

## 11. Validation Roadmap: 2 Throwaway Spikes Before v2 Core

Before scaffolding the v2 app or backend, validate the two riskiest technical bets with small, disposable scripts (<300 lines each, expected to be thrown away):

### Spike A — External ACP Agent Harness (Local + Bridged Over WSS)
- **Goal:** Prove `@agentclientprotocol/sdk` works cleanly on Windows with `opencode acp`, `gemini --acp`, and `@agentclientprotocol/claude-agent-acp`, including bridging ACP JSON-RPC frames over a WebSocket (simulating PC worker → VPS Hub).
- **Measure & Record (Pass/Fail):**
  1. Handshake (`initialize`, `session/new`, `session/prompt`, `session/cancel`) and real-time `session/update` streaming for all 3 CLIs.
  2. Does each CLI actually invoke Cake's client-brokered `fs/read_text_file`, `fs/write_text_file`, `terminal/create`, and `session/request_permission` — or does it bypass them and touch local disk directly?
  3. Exact authentication behavior on this machine for Claude Pro, Google AI Pro, and OpenCode Go.
  4. Smoke-test exposing a minimal `cake-agent --acp` server and connecting to it from an ACP client (verifying Ghosthands interop).

### Spike B — Outbound Env Worker + `pi-env` + NOCA Controllers Bridge (PC ↔ Remote Hub)
- **Goal:** Prove a tiny outbound `cake-worker` connecting over WSS to a remote Hub (VPS or container) with zero open inbound ports on the worker machine, bridging both `pi-env` AND NVIDIA NOCA's Browser/Desktop controllers.
- **Measure & Record (Pass/Fail):**
  1. One-time pairing code + Ed25519 key pinning over outbound WSS.
  2. Inspect & enforce **worker-side** policy (`allowedRoots`, `allowWrite`, `allowShell`, `allowBrowser`, `allowDesktop`) on `pi-env` framed JSON headers before forwarding to `pi-env serve`, plugged into Hub's `new Connection({ transport })` → `RemoteExecutionEnv`.
  3. Smoke-test NVIDIA NOCA's **Browser Controller (CDP/DOM)** and **Computer Controller (Windows UIA)** locally on Windows through `cake-worker`, verifying `state_id` stale-action rejection and Pause/Kill responsiveness.
  4. Verify real-time activity logging, **reconcile-not-replay** on network drop/PC sleep, and **Revoke** killing active background child processes cleanly (Windows Job Objects / Unix process groups).
  5. Measure round-trip latency for `listFiles`, `readFile`, `exec`, NOCA DOM/UIA observation, and zero-pollution `git bundle` working-tree transfer.

### Lean Build Order After Spikes + UI Design
1. **Slice 1 (Walking Skeleton):** Hub (`ChordStore` on `chord-postgres` + SQLite dev fallback, invite-only multi-tenant auth, `pi-durable` + `runs.jsonl`) + thin Electron wrapper + responsive PWA serving the Claude/Opus-designed UI → Start + Chat screens working end-to-end (No-Env chat live on desktop & phone).
2. **Slice 2 (Outbound PC Worker + NOCA Browser/Desktop + ACP + Ghosthands):** Plug in Spike B's embedded PC worker (`pi-env` + NOCA Browser CDP & Desktop GUI controllers) + Spike A's ACP bridge (OpenCode, Gemini, Claude Code) + Ghosthands MCP bridge + `cake-agent --acp`.
3. **Slice 3 (Changes + Snapshots + NOCA-Grade Approvals):** Cross-platform shadow git snapshots, unified exact-call durable approval gate (answerable from desktop or phone), Plan → Approve & Build mode flow.
4. **Slice 4 (Multi-Environment + Move Chat + Multi-Device Sync):** Standalone `cake-worker` for remote VPS/Termux, optional Hub Docker sandbox (`canUseHubDocker`), Environments screen, `?afterSeq=N` multi-device sync + Web Push, and `git bundle` Move Chat.
5. **Slice 5 (Self-Learning + Benchmarks):** Narrowest-scope-wins Markdown knowledge tree (`me/`, `brand.md`, `scope.md`, `lessons/` with ≤500 tok cap), paired repeated-run evidence-gated lesson testing, and cross-engine Pi/ACP task routing table.
6. **Slice 6 (Artifacts + MCP Apps + Sharing):** Sandboxed iframe supporting both Artifacts and **MCP Apps (`SEP-1865`)**, v1-style `/s/:token` share links with OG previews & dynamic scope redaction, shared projects (`project_members`), and owner-sovereign `collaborate` guest sessions.

### Post-Core "Earn Its Place" Ideas (Not in v2.0 Core)
- **Lightweight Scheduled Maintenance Runs:** Simple recurring cron entries (e.g., weekly outdated-dependency check + test run across active repos) that spawn normal Cake runs and log to `runs.jsonl` — zero webhook/trigger DSL, only added once Slices 1–6 prove themselves daily (Renovate covers GitHub dependency PRs in the meantime).
