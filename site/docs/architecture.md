# Architecture

Cake separates the **always-on control plane** (the Hub) from **execution environments** (your PC, remote servers, Docker containers, or Android Termux). Your clients stay thin and synced while execution runs where your code and tools actually live.

---

## 1. Hub + `ChordStore` (`chord-postgres` / `node:sqlite`)

The Hub (`@cake/hub`) is a Node 26 + Fastify server written in strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).

- **Single `ChordStore` persistence layer:** Uses `@earendil-works/chord` with `chord-postgres` (`openPostgresStore`) when `DATABASE_URL` is set, and falls back in 5 lines to `node:sqlite` (`sqliteBackend` + `openNodeSqliteDatabase`) for local development and tests — no duplicate SQL dialects or migration sprawl.
- **Portable files alongside the store:**
  - `runs.jsonl` in `DATA_DIR` (paired with the `runs` table in `ChordStore`) records every run's outcome, duration, tokens, cost, model, and verification tier.
  - Scoped Markdown knowledge files (`me/preferences.md`, `project/<slug>/scope.md`, `brand.md`, `lessons/`, `skills/<slug>/SKILL.md`) live on disk under per-user isolation.
- **Invite-only multi-tenancy:** Users (`isAdmin`, `canUseHubDocker`), invite tokens, and `project_members` scope every query by `userId`.

---

## 2. `?afterSeq=N` View-Not-Gate SSE

Agent turns run durably on the Hub (or across a bridged worker) rather than being tied to a single browser tab or WebSocket:

- **Durable log as source of truth:** Every stream chunk, tool call, approval request, diff event, mode change, and stop reason receives a monotonic `seq` number per thread and is persisted before fan-out.
- **Zero-flicker multi-device reconnect:** Desktop Electron, web browsers, phone PWAs, and the `cake` TUI subscribe to `/api/events?threadId=...&afterSeq=N`. On reconnect, phone wake, or switching devices mid-turn, the Hub replays only events with `seq > afterSeq`.
- **Backpressure protection:** SSE is strictly a disposable projection. Slow subscribers exceeding `4 MiB` of buffered output are dropped cleanly without blocking the active agent run; 15-second `ping` heartbeats keep proxies alive.
- **Idempotent mutations & synced drafts:** Approval decisions, plan confirmations, and `Pause All` carry idempotency keys (`clientMutationId`), collapsing approval cards across all open devices in under 100ms, while debounced composer drafts sync between PC and phone.
- **Self-hosted VAPID Web Push:** Optional W3C Web Push alerts fire strictly on high-signal events (`approval_needed`, `plan_ready`, `run_completed`, `run_failed`).

---

## 3. Outbound WSS `cake-worker`

Instead of exposing home routers or mounting a Docker socket on the Hub, execution nodes dial **outbound over `wss://`** into the Hub's worker gateway:

1. **One-time 6-digit pairing:** The Hub issues a short-lived pairing code (5-minute TTL).
2. **Mutual Ed25519 key pinning:** The worker generates an Ed25519 keypair, pins the Hub's public key and fingerprint (`XXXX-XXXX-XXXX-XXXX`), and authenticates future reconnects via signed nonce challenges.
3. **Reconcile-not-replay:** After a sleep or network drop, the worker re-establishes WSS, reports live status/pause state, and reconciles running sessions rather than blindly replaying side effects.

---

## 4. `pi-env` + NOCA + ACP + MCP

A single `cake-worker` node bridges four complementary execution layers under one local `policy.json` and one Hub approval gate:

| Layer | Technology | Role |
| --- | --- | --- |
| **Files & Shell** | `@earendil-works/pi-env` | Cross-platform file read/write/patch, `fd` fuzzy search, git worktrees, ConPTY terminals, and Windows Job Objects over a framed binary stream (`16 MiB` max frame). |
| **Browser & Desktop GUI** | NVIDIA NOCA Controllers | Chrome/Edge CDP DOM observation (`cake_noca_observe`) and OS accessibility trees (Windows UIA, macOS AX, Linux AT-SPI) with `state_id` freshness enforcement (`STALE_STATE` rejects stale actions). |
| **External ACP CLIs** | `@agentclientprotocol/sdk` | Bridges local `opencode`, `claude`, `codex`, `agy`, `copilot`, `grok`, and `gemini` sessions over the worker's WSS tunnel with brokered `fs/*`, `terminal/*`, and `session/request_permission`. |
| **MCP Servers** | Hub HTTP MCP + Worker Localhost Bridge | Connects remote HTTP/SSE MCP servers (`cake-dash`, Context7, GitHub) directly from the Hub and loopback `127.0.0.1` MCP servers (such as Ghosthands) through the worker when `allowLocalMcpBridge: true`. |

Cake's own Pi engine can also be exposed as an ACP stdio server via `cake-agent --acp` so external ACP clients (including Ghosthands or editors) can drive Cake directly.

---

## 5. The 5 Calm Screens & Right Inspector Sidebar

Cake keeps navigation intentionally small with **5 top-level screens**:

1. **Start** — Fast universal composer (environment, agent, `Ask`/`Plan`/`Build` mode), project kickstart, recent threads, and today's real-data summary (runs, verified pass %, spend, online workers).
2. **Chat** — Interleaved timeline (collapsible thinking blocks, tool cards, inline exact-call approvals, plan cards, Artifacts, and sandboxed `SEP-1865` MCP Apps).
3. **Changes** — Turn snapshot timeline, changed-files tree (`A`/`M`/`D`), syntax-highlighted unified diffs, hunk-level revert, `Run Checks`, undo-first snapshot restore, paired **Restore files & rewind chat**, **Second opinion** review, and commit.
4. **Environments** — Connected workers (PC, remote VPS, Termux, optional Docker), online/offline badges, per-environment permission matrix (`Read`, `Write`, `Shell`, `Browser`, `Desktop`, `Network`, `MCP`), pairing flow, and append-only activity log.
5. **Learning** — Scoped Markdown knowledge (`me/`, `brand.md`, `scope.md`, `lessons/`), progressive `SKILL.md` files, task routing matrix, `runs.jsonl` browser, per-project cost rollups, subscription ROI, and live market feeds.

### Collapsible Right Inspector Sidebar

Alongside the **Chat** screen, a resizable (`320px–720px`, default `440px`), collapsible Right Inspector Sidebar (`Ctrl+.`) gives immediate inspection without cluttering the conversation:

- **Live:** Renders the active Artifact or `SEP-1865` MCP App in a sandboxed iframe (`sandbox="allow-scripts"`, no `allow-same-origin`), plus the latest NOCA browser/desktop observation and screenshot preview.
- **Files:** Shows workspace changes and lets you jump straight to modified files or line numbers from timeline tool cards, run checks, or open **Changes**.
- **Agents:** Tracks active runs and spawned subagent threads across engines so you can switch to or inspect child runs in one click.
- **Context:** Inspects the active model, environment/worker metadata, available `SKILL.md` summaries, and thread context state.
