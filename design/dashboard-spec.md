# `cake-dash` — Self-Evolving Dashboard Frame Template Spec (v3.1)

> **Status:** Formal Spec v3.1 (2026-12-26 — adding Multi-User Workspaces, Cake OAuth2/PKCE SSO & Per-User Module Isolation)  
> **Distribution:** Separate MIT GitHub **Template Repository (`cake-dash`)** — intended to pair 1:1 with every **Cake v2** instance.  
> **Core Rule:** **`cake-dash` ships ONLY the locked Core Tooling Frame, the Anti-Slop UI Kit & Theme System, and optional Markdown Module Recipes — ZERO hardcoded domain functionality.** Every instance (your personal **`tctcl`** dash, your company **`writeoff.industries`** dash, or your dad's dash) has Cake build, theme, and continuously evolve its own modules on top of the frame.

---

## 1. Philosophy: Tooling-Only Frame + Per-Instance Brand + Cake Builds Everything

1. **Tooling in Core, Functionality in Instance Modules:**
   - `cake-dash` provides the universal machinery that makes autonomous software safe, fast, and cohesive: Module loader, auto-MCP, Event Bus, Job Queue/Schedules, Budgets, Unified Search & Timeline, Memory bridge, Isolated Secret Store, Immutable Test Gates, Auto-Undo, Restore Points, Adaptive Home, Quick Capture, and `"Change this"` on every screen.
   - Domain apps (Inbox & Commitments, Projects/GitHub Triage, Infra Compose+Caddy, Money/Bills, Documents/Letters, Ideas, Client CRM, Life Admin) are **NOT hardcoded into `cake-dash`**. Cake builds only what each instance actually needs from compact **Markdown Recipes** (`recipes/*.md`) or free-form user requests.
2. **Hard-Opinionated Anti-Slop UI Kit + Per-Instance Theme Skin:**
   - Agents produce UI slop when given raw HTML/CSS freedom. `cake-dash` ships a **strict, high-craft UI Kit (`web/src/kit/`)** + **`design/ui-guide.md`** that Cake MUST compose from — forbidding raw hardcoded colors, cluttered cards, or unstyled tables.
   - Each instance customizes ONLY **`instance/theme.css` + `instance/brand.md`** (palette tokens, typography, logo, voice) — e.g. **`tctcl`** personal theme vs. **`writeoff.industries`** company theme — and every module Cake ever generates automatically looks bespoke and consistent on desktop & 390px mobile.
3. **Code Is Disposable; Specs, Invariants & Data Are Sacred:**
   - Every module owns `spec.md` + `module.test.ts`. Cake can freely rewrite, simplify, or delete modules based on real usage without touching Core auth, secrets, or backups.

---

## 2. Locked Core Frame (`core/`) — Everything Shipped Out of the Box

```text
cake-dash/
├── AGENTS.md                     # Hard rules for Cake when building/evolving modules
├── design/
│   └── ui-guide.md               # Opinionated anti-slop UI guide & component rules
├── instance/                     # Per-instance identity (survives upstream core updates!)
│   ├── brand.md                  # Brand voice, owner profile (personal vs company)
│   ├── theme.css                 # Semantic CSS token overrides (tctcl / writeoff.industries)
│   └── config.json               # Budgets, notification windows, Cake Hub URL
├── core/                         # LOCKED FRAME (strictly gated; pullable from upstream)
│   ├── module-registry.ts        # Fail-safe loader for modules/*/manifest.ts
│   ├── mcp/                      # Auto-registering /mcp server + SEP-1865 MCP App host
│   ├── events/                   # Typed internal Event Bus (cross-module & Cake triggers)
│   ├── jobs/                     # Durable Job Queue + Cron Schedules + Budget Enforcer
│   ├── search/                   # Unified full-text search index across all modules
│   ├── timeline/                 # Unified chronological feed (human + AI actions + why)
│   ├── memory/                   # Preferences & decision rationale synced with Cake
│   ├── vault/                    # Isolated Secret Store / Capability Proxy (zero leaks!)
│   ├── safety/                   # Restore points, auto-restore tests, canary & auto-undo
│   ├── telemetry/                # Screen/widget usage tracking (powers self-improvement)
│   ├── auth/                     # Owner/invite auth + scoped MCP bearer tokens
│   ├── cake-bridge/              # Live Cake cost sync + "Change this" / deep-link launcher
│   └── export-import/            # Full JSON/Markdown export + old-dash importer
├── tests/
│   └── locked/                   # IMMUTABLE acceptance & security tests (builder cannot edit!)
├── web/
│   ├── src/kit/                  # Opinionated Anti-Slop UI Kit (all modules MUST use these)
│   └── src/core/                 # Adaptive Home, Global Search, Timeline, Quick Capture,
│                                 # "Change this" button, Setup Chat
├── modules/                      # EMPTY IN TEMPLATE (built & evolved by Cake per instance!)
├── scaffolds/                    # Reusable, dormant strict-TS starter skeletons (common / personal / business)
├── recipes/                      # Compact Markdown blueprints (NOT pre-installed code!)
└── deploy/                       # Dockerfile, docker-compose.yml (dash + postgres + caddy)
```

### The 7 Core Capabilities

| Capability | Contract & Behavior |
| :--- | :--- |
| **1. Module System** | Discovers `modules/<slug>/manifest.ts` cleanly. Each module owns `spec.md`, `tables.ts` (`mod_<slug>_*`), `routes.ts` (`/api/m/<slug>/*`), `mcp.ts`, `page.tsx`, and `module.test.ts`. Fail-safe isolation: a broken module disables only itself, never Auth/Core/MCP. |
| **2. MCP for Everything** | Every module action exposed to the UI MUST also register on `/mcp` with risk tier (`read` / `write` / `destructive`), plus optional `SEP-1865` inline HTML views (`ui://<slug>/*`) rendered inside Cake's Right Inspector Sidebar. **Rule: anything you can click in the Dash, Cake can call via MCP.** |
| **3. Cross-Module Event Bus** | Modules publish & subscribe to typed events (`inbox.item.arrived`, `commitment.detected`, `deploy.health.failed`, `budget.threshold.hit`). Events can trigger other modules *or* wake Cake to start background work automatically. |
| **4. Durable Job Queue, Schedules & Budgets** | Postgres/SQLite-backed queue & cron scheduler surviving restarts (overnight research, morning briefing, backup restore checks, container sweeps). Enforces **hard daily and per-job USD/token budgets** — loops stop cleanly before burning money. |
| **5. One Search & One Timeline** | Every module implements optional `indexDocuments()` and `emitTimelineEntry()`. One `Cmd+K` search spans every module; one unified Timeline records what happened, what Cake did, and *why* (feeding self-learning). |
| **6. Shared Memory Bridge** | Stores owner preferences, decisions, and *rationale* ("why we chose X"), synced bidirectionally with Cake's scoped Markdown knowledge (`me/preferences.md`, `domain/`, `project/`). |
| **7. Secret Store as Isolated Vault/Proxy** | Runs as a separate isolated service/boundary (own process/container or strict proxy). Agents invoke named secret-backed capabilities (e.g., `vault.fetch('github-app', ...)`, `vault.materializeEnv(stackId)`) — **plaintext secret values never enter prompts, tool outputs, MCP responses, or logs.** |

---

## 3. Running Without Humans — Autonomous Verification & Safety Core

Built directly into `core/safety/` + `tests/locked/` so Cake can evolve modules overnight without breaking your live HQ:

1. **Separate Checker (Adversarial Fresh-Context Verification):**
   - One agent builds/edits `modules/<slug>/`; a **separate fresh-context agent** (ideally a different model family via Cake's `cake_spawn_subagent` / `Second opinion`) tries to break it against `spec.md`, edge cases, security boundaries, and live Desktop + 390px Mobile browser checks.
2. **Immutable Locked Tests (`tests/locked/`):**
   - Core security, auth, secret-non-leakage, backup-restore, and module-contract tests live under `tests/locked/`. `cake-dash/AGENTS.md` + CI/worker policy **forbid the building agent from modifying `tests/locked/`** to make itself pass.
3. **Staging Copy -> Live Canary -> Automatic Undo:**
   - Every module/core change boots first on an isolated staging copy (temp DB / staging container), passes `tests/locked/` + module tests + `/api/health`, then promotes live while a canary watcher monitors error rate & health for 5 minutes — **rolling back automatically to the previous working image/commit** if anything regresses.
4. **Pre-Mutation Restore Points & Tested Backups:**
   - Automatic DB + data snapshot before *every* deletion, archive, or schema migration.
   - Scheduled job periodically restores the latest backup into an ephemeral scratch DB and runs integrity assertions so backups are **proven restorable**, never wishful thinking.
5. **Hard Budgets & Action/Rationale Log:**
   - Per-job and per-day spend caps enforced at the job runner & Cake API boundary.
   - Append-only `core_audit_log` records actor, action, diff, outcome, and rationale so Cake learns what worked and stops repeating mistakes.

---

## 4. Opinionated Anti-Slop UI Kit & Per-Instance Theming

To guarantee Cake never generates generic SaaS slop when building modules:

### `design/ui-guide.md` + `web/src/kit/` (Mandatory Building Blocks)
Every module's `page.tsx` and `SEP-1865` view MUST compose strictly from `web/src/kit/`:
- **Layout & Primitives:** `PageShell`, `SectionHeader`, `Card`, `StatStrip`, `DataTable` (responsive horizontal-scroll wrapper built in), `TimelineFeed`, `StatusPill`, `EmptyState`, `ErrorBanner`, `ConfirmDialog`, `SlideDrawer`, `ActionBar`.
- **Hard Anti-Slop Rules enforced by linter + checker:**
  - Zero hardcoded hex/RGB colors in any module `.tsx` (semantic `--dash-*` CSS tokens only).
  - Max 1 primary CTA per view; calm hierarchy, generous spacing, zero decorative gradients or emoji clutter.
  - Mandatory **loading, empty, and error states** on every data view.
  - Mandatory **390px mobile PWA** layout check (zero horizontal overflow).

### Per-Instance Theme Skin (`instance/theme.css` + `instance/brand.md`)
Each fork customizes its look in ONE small token file (example):
- **`tctcl` (Personal):** Warm dark espresso + crisp amber accent + Figtree & Geist Mono.
- **`writeoff.industries` (Company):** Distinct brand palette, logo mark, company typography, and `writeoff.industries` tone/compliance voice.
- Because all kit components read `--dash-*` tokens, switching or tuning an instance's theme restyles **every existing and future Cake-built module automatically**.

---

## 5. Daily-Use Shell Features (Universal Across Every Instance)

1. **Adaptive Home Screen:** Changes with time of day and live urgency — surfaces *what matters right now* (overdue commitments, urgent inbox items, unhealthy deploys), *what Cake did while you were away*, and *what's queued next*.
2. **Morning Summary & Low-Noise Alerts:** One calm daily briefing + push notifications *only* on high-signal triggers (approval needed, urgent deadline, failed canary/deploy, budget alert).
3. **Quick Capture (Phone PWA):** Always-reachable 1-tap capture bar for **voice note, photo/scan, or quick text** -> publishes `capture.created` on the Event Bus so your Inbox module sorts it automatically.
4. **`"Change this"` on Every Screen:** A subtle button in the corner of every view. Tap it, say or type *"make this table show renewal dates first and hide archived items"* -> opens a Cake thread pre-bound to that exact screen's `modules/<slug>/`, `spec.md`, and `design/ui-guide.md`, builds the change, verifies it, and hot-deploys with auto-undo.
5. **Self-Improvement Suggestions:** Core usage telemetry tracks which pages, actions, and widgets you actually use vs. ignore for 30+ days, letting Cake propose concrete simplifications or new automations.

---

## 6. First-Boot Setup Chat, Recipes & Upstream Core Updates

### First-Boot Setup Chat (5 Minutes, Zero Manual Config)
When someone deploys a fresh fork of `cake-dash` and connects Cake:
1. Cake asks 4 short questions:
   - *Who is this for?* (`Personal` vs. `Company / GmbH`)
   - *Brand & look?* (name, colors/vibe -> generates `instance/theme.css` + `instance/brand.md`)
   - *What hurts most right now?* (e.g., messy repos/servers, forgotten commitments, letters/bills, client CRM)
   - *Daily/job budget limits?*
2. Cake reads the matching **`recipes/*.md`** blueprints and builds the user's initial 2–3 modules immediately — verified through the checker + locked tests!

### Optional Blueprint Recipes (`recipes/*.md` — Reference Specs, Not Pre-Built Code!)
- **Universal / High-Value:**
  - `recipes/inbox-commitments.md` — Unified inbox (mail, letters, photos, voice notes, files) + auto-extracted commitments & deadlines with follow-up reminders.
  - `recipes/projects-github-triage.md` — GitHub App + local folder portfolio, 100-pt Golden Standard Quality Scorecard, priority & archive triage *(strictly commit/push first -> archive, NEVER delete automatically!)*.
  - `recipes/infra-compose-caddy.md` — Zero-chaos Docker Compose + Caddy + GitHub App CI/CD with orphan-container discovery, healthcheck deploys, 1-click rollback, and zero-downtime Coolify cutover.
  - `recipes/ideas-prototypes.md` — Idea dump where Cake researches feasibility overnight and builds throwaway prototypes.
  - `recipes/ai-usage-costs.md` — Pulls Cake `/api/learning/routing` + VPS/domain costs for true cost & model success rate per project/brand.
- **Personal Life Admin (`tctcl`):**
  - `recipes/money-bills.md` (accounts, bills, debts, subscriptions, true monthly free cash)
  - `recipes/documents-letters.md` (scan, understand, draft reply, send & follow up)
  - `recipes/contracts-calendar-contacts.md` (warranties, cancellation deadlines, calendar, contacts)
  - `recipes/health-home.md` (optional personal tracking)
- **Company (`writeoff.industries` / Einzelunternehmen -> GmbH):**
  - `recipes/clients-crm-invoices.md` (clients, commitments, invoicing/accounting hooks, employee onboarding, DSGVO/ZDR compliance audit).

### Reusable Code Scaffolds (`scaffolds/` — Dormant Until Instantiated by Cake)
In addition to Markdown blueprints (`recipes/*.md`), `cake-dash` ships **dormant, battle-tested strict-TS + UI-Kit scaffolds** under `scaffolds/`. They are **never loaded at runtime** until Cake copies and customizes one into `modules/<slug>/`, so instances stay 100% lean while Cake avoids reinventing CRUD, ingestion, ledger, or accounting boilerplate:

- **`scaffolds/common/` (Universal Patterns):**
  - `crud-entity/` — Full module skeleton (DB table + API routes + MCP read/write/archive tools + Search/Timeline hooks + `web/src/kit/` list/detail page + `module.test.ts`).
  - `inbox-triage/` — Multi-source capture ingest (email/letter/photo/voice/file) -> Event Bus -> AI classification & proposed action/reply behind approval gate.
  - `ledger-deadlines/` — Commitments, due dates, renewals, and cancellation windows with automated overdue reminders & morning-summary hooks.
  - `document-pipeline/` — Scan/PDF/file intake -> structured field extraction -> linked archive + draft-reply & follow-up scheduler.
  - `infra-compose-caddy/` — Node inventory, orphan-container detection, Compose + Caddy deploy engine, GitHub App webhooks, healthcheck & 1-click rollback.
- **`scaffolds/personal/` (Private Life Admin — e.g. `tctcl`):**
  - `money-overview/` — Accounts, recurring bills, debts, subscriptions, and true monthly free cash.
  - `contracts-warranties/` — Contracts, notice/cancellation dates, orders, warranties, and linked scanned receipts.
  - `ideas-prototypes/` — Idea capture -> scheduled overnight Cake research job -> linked prototype repos.
- **`scaffolds/business/` (Company Ops — e.g. `writeoff.industries` / Einzelunternehmen -> GmbH):**
  - `clients-crm/` — Clients, contacts, deals, commitments, and linked Cake projects/threads.
  - `invoicing-accounting/` — Invoices, expenses, retainers, DATEV/tax-prep friendly exports, and per-project AI + infra cost attribution.
  - `team-ops/` — Employee onboarding checklists, internal SOPs, access/asset inventory, and DSGVO/ZDR audit views.

### Merge-Clean Core Updates, Import & Full Export
- **Strict directory ownership:** Upstream `cake-dash` owns `core/`, `web/src/kit/`, `web/src/core/`, `tests/locked/`, `design/ui-guide.md`, `scaffolds/`, and `recipes/`. Your fork owns `instance/` and `modules/`. Pulling upstream core updates never conflicts with your custom modules.
- **Old-Dash Importer & Full Export:** Core includes a pluggable importer (for migrating existing `dash.tctcl.de` data cleanly) and 1-click full Markdown + JSON export so you are never locked in.

---

## 7. Build Order: The Core 5 First (Then Cake Builds Everything Else!)

Per the Dash agent's exact recommendation, build **ONLY these 5 foundational pieces first** — once they are live, **Cake itself builds every remaining module** (money, letters, infra, CRM, prototypes):

1. **Module System + Auto-MCP (`/mcp` + `SEP-1865`) + Anti-Slop UI Kit & `instance/theme.css`**
2. **Event Bus + Durable Job Queue / Schedules + Hard Budgets** (plus Unified Search & Timeline)
3. **Separate Checker + Locked Tests + Staging/Canary Auto-Undo + Tested Restore Points**
4. **Isolated Secret Store / Capability Proxy** (values never touch prompts or logs)
5. **First Instance Modules (built by Cake on top of 1–4):** **Inbox + Commitments** (and for `tctcl` / `writeoff.industries`: **Projects/GitHub Triage** + **Infra Compose/Caddy** replacing Coolify).

### Safety Rule for Initial Project Cleanup (Critical!)
Before Cake runs any repo/folder triage or cleanup:
1. **Commit & push all uncommitted work first** (including Cake v2 itself!) or create an explicit archive bundle.
2. **Archive only — NEVER delete folders or repos automatically.** Physical deletion always requires explicit human confirmation outside automated sweeps.

---

## 8. Dual-Instance Deployment (`tctcl` Personal vs. `writeoff.industries` Business)

| Aspect | Personal (`cake.tctcl.de` + `dash.tctcl.de`) | Business (`cake.writeoff.industries` + `dash.writeoff.industries`) |
| :--- | :--- | :--- |
| **Instance Theme** | `tctcl` personal palette & voice (`instance/theme.css`) | `writeoff.industries` brand palette, logo & voice (`instance/theme.css`) |
| **`CAKE_INSTANCE_PROFILE`** | `personal` | `business` (`requireZdrAdvisory: true`, DSGVO/ZDR-first providers) |
| **Users & Access** | Owner + family/friends (e.g., Dad) | Owner + employees / contractors (invite-only) |
| **Cake-Built Modules** | Inbox & commitments, life admin (money, letters, contracts), personal projects & hobbies | Client commitments, CRM/invoicing, company repos & quality scorecards, prod Compose+Caddy infra |
| **Companion MCP** | `CAKE_DASH_MCP_URL=https://dash.tctcl.de/mcp` | `CAKE_DASH_MCP_URL=https://dash.writeoff.industries/mcp` |
| **Isolation** | Own Postgres DB, own `CAKE_MASTER_KEY`, own Secret Store vault | Own Postgres DB, own `CAKE_MASTER_KEY`, own Secret Store vault & separate accounting |

---

## 9. Don't Rebuild the Wheel — Verified Wrap / Embed / Copy Matrix (2025/2026)

Per Cake's **Bridge, don't reinvent** rule, `cake-dash` embeds only lean MIT/Apache-2.0 primitives in Core and **wraps battle-tested OSS/API services via MCP + Vault Proxy** instead of hand-rolling complex domains (especially German banking, OCR, and GoBD/E-Rechnung accounting).

### A. Core Frame Building Blocks (Embed or Borrow Pattern)

| Subsystem | Action | Best Verified Pick (License) | Why (Zero-Bloat Rationale) |
| :--- | :--- | :--- | :--- |
| **Ingress & TLS** | **Wrap** | **`caddyserver/caddy`** (Apache-2.0) via `localhost:2019` JSON Admin API | Atomic zero-downtime route updates + auto Let's Encrypt; borrow label routing from `caddy-docker-proxy` (MIT). |
| **Compose Deploys** | **Borrow Pattern** | **`louislam/dockge`** (MIT), **`psviderski/uncloud`** (Apache-2.0), **`basecamp/kamal-proxy`** (MIT), optional **`crazy-max/diun`** (MIT) | File-first `compose.yaml` + zero-downtime healthcheck cutover without Coolify/Dokploy/Komodo daemon/Mongo/Redis bloat. *(Skip `containrrr/watchtower` — archived Dec 2025).* |
| **Agent Secret Proxy** | **Borrow Pattern** | **`earendil-works/gondolin`** (Apache-2.0, same org as `pi-*`), **`The-17/agentsecrets`** (MIT), **`aaronckj/vaultproxy`** (MIT); wrap **`sops` + `age`** for encrypted Git backups | Agents only see `CAKE_SEC_*` names; trusted host proxy checks **per-secret destination domain allowlist**, injects auth header, and **redacts echoed secrets** from responses. *(Skip running heavy Vault/Infisical/OpenBao daemons).* |
| **Job Queue & Schedules** | **Embed** | **`timgit/pg-boss`** (MIT) or **`graphile/worker`** (MIT) | Runs on existing Postgres (`SKIP LOCKED` / `LISTEN-NOTIFY`) with cron, retries & DLQ — **zero Redis container**. *(Skip BullMQ / Hatchet / SSPL Inngest).* |
| **Backups & Restore Proof** | **Wrap** | **`restic/restic`** (BSD-2-Clause) + `pg_dump -Fc` + ephemeral Docker `pg_restore` smoke test; **`litestream` v0.5.x** (Apache-2.0) for SQLite | Proven encrypted snapshots + automated scheduled restore verification. |
| **Anti-Slop UI Kit** | **Embed** | **`@base-ui/react`** (MIT, v1.x) + **`shadcn/ui`** (MIT) + CSS-token-first `@theme` | Accessible unstyled primitives locked to `--dash-*` tokens (`instance/theme.css`); borrow manifest ergonomics from **Obsidian** & **Raycast** and calm dense layouts from **Glance** *(do not embed Glance — AGPL)*. |
| **Unified Search** | **Embed (Start)** | **Postgres `tsvector` + `pg_trgm`** -> optional **`Meilisearch`** (MIT) | Zero extra containers initially (`pg_trgm` handles German compound *Komposita* substring/fuzzy matching); upgrade to Meilisearch (*Charabia* German compound tokenizer) only if needed. |

### B. Personal (`tctcl`) & Business (`writeoff.industries`) Domain Tools — Wrap via MCP vs. Build Tiny Module

| Domain | Action | Best Verified Pick (License / Notes) | Rule for `cake-dash` |
| :--- | :--- | :--- | :--- |
| **Physical Letters & OCR Archive** | **Wrap via MCP** | **`Paperless-ngx`** (GPL-3.0, REST + `paperless-ngx-mcp`), optional `Stirling-PDF` / `paperless-gpt` (MIT) | Never rebuild OCR/PDF archiving. Build **Contracts & Warranties (*Verträge / Kündigungsfristen*)** as a tiny module storing `paperlessDocId` + deadline events. |
| **Personal Banking & Budget (DE/EU)** | **Wrap via MCP** | **`Actual Budget`** (MIT, `@actual-app/api` + `actual-mcp-server`) + **Enable Banking** (free personal PSD2 tier for Sparkasse/DKB/ING/Commerzbank/Volksbanken; 90d SCA) | *2025/2026 catch:* GoCardless Bank Account Data stopped new signups — use **Enable Banking** or FinTS bridge. *(Alternatives: `Firefly III`, `we-promise/sure` fork of archived Maybe, `Wallos` for subs).* |
| **German Business Accounting, GoBD & E-Rechnung** | **Wrap via MCP (MANDATORY)** | **`Lexware Office` XL** (~€32.90/mo — REST + webhooks + **official Lexware Office MCP server** + native GoBD / EN 16931 `XRechnung` & `ZUGFeRD` / DATEV) | **NEVER hand-roll German GoBD archiving, B2B E-Rechnung (receipt mandatory since 2025; issuance mandatory 2027/2028), or DATEV exports.** *(Alternatives: `sevDesk` Pro, `BuchhaltungsButler`; do NOT use `Invoice Ninja` as sole German system of record — lacks GoBD/DATEV).* |
| **CRM & Issue Tracking** | **Tiny Module -> Wrap Later** | Small `scaffolds/business/clients-crm/` pre-GmbH; wrap **`Twenty CRM`** (AGPL-3.0 + native MCP) or **`Plane`** / **`Linear`** (official remote MCP) as team grows | Start lean; swap in Twenty/Linear MCP when employee count justifies it. |
| **Mail, Calendar & Contacts** | **Wrap via MCP** | **Fastmail** (JMAP + official remote MCP `https://api.fastmail.com/mcp`), **IMAP MCP** (Mailbox.org/Posteo/Hetzner), **`Radicale`** (GPL-3.0 CalDAV/CardDAV + `dav-mcp`) | Ingest via MCP/Event Bus into the Inbox & Commitments module rather than rebuilding an email/CalDAV server. |
| **Domains & DNS** | **Wrap via Vault Proxy** | **Cloudflare API** (official MCP / REST), **Hetzner DNS API**, **INWX / Porkbun** registrar APIs | Read zones, records, TLS & renewal dates freely; gate DNS mutations (`A`/`AAAA`/`CNAME`/`TXT`/`MX`) through exact-hash approval + auto-sync with `caddy` routes on deploy. |
| **Commitments, Portfolio Triage, Adaptive Home, Ideas, Cost Rollup** | **Build as Lean Modules** | Custom `cake-dash` modules built & evolved by Cake | Too personal/opinionated for off-the-shelf SaaS — this is where Cake's `"Change this"` self-evolving loop shines. |

---

## 12. Multi-User Workspaces, Cake OAuth2/PKCE SSO & Per-User Module Isolation

Every `cake-dash` instance pairs 1:1 with a Cake v2 Hub and shares **the exact same invite-only user accounts** (Luke, wa1ter, family members, or employees) without maintaining separate passwords or duplicate user tables.

### 12.1 Single Unified Account via Cake OAuth 2.0 + PKCE SSO
- **Zero Separate Dash Passwords:** `cake-dash` delegates interactive sign-in to its paired Cake Hub over standard OAuth 2.0 Authorization Code + PKCE (`S256`):
  1. `GET /api/sso/authorize` (`client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method=S256`, `response_type=code`):
     - Rejects any `redirect_uri` whose origin is not in `CAKE_SSO_ALLOWED_ORIGINS` / `CAKE_DASH_MCP_URL` (plus `localhost`/`127.0.0.1` in non-production) with `400`.
     - If the user has no active Cake session, redirects `302` to `/?next=<encoded authorize url>` so they sign in once on Cake.
     - Once authenticated, issues a 60-second single-use authorization code bound to `{ userId, username, isAdmin, redirectUri, codeChallenge, clientId }`.
  2. `POST /api/sso/token` (`grant_type=authorization_code`, `code`, `redirect_uri`, `code_verifier`, `client_id?`):
     - Verifies code existence, expiry, exact `redirect_uri`, and constant-time `SHA256(code_verifier) === code_challenge`, burns the code immediately, and mints a 1-hour HS256 JWT (`iss: 'cake-hub'`, `sub: userId`, `username`, `isAdmin`, `aud`) signed with an HKDF-SHA256 key derived from `CAKE_MASTER_KEY` (`cake-sso-jwt-v1`).
  3. `GET /api/sso/userinfo` (`Authorization: Bearer <access_token>`):
     - Verifies the Cake JWT and returns `{ sub, userId, username, isAdmin, instance }`, hydrating the user's Dash session cleanly.

### 12.2 Per-User Module Isolation (`core` + Shared vs. `userId`-Scoped Modules)
- **Three Visibility Scopes:**
  1. **Core (`core/`):** Locked frame capabilities (Auth/SSO, Search, Timeline, Budgets, Vault, Safety) available to every authenticated user.
  2. **Org / Family Shared (`modules/shared/<slug>/`):** Modules explicitly published for the whole instance (e.g. company CRM, shared infra deploys, family calendar) — editable only by admins (`isAdmin: true`).
  3. **Personal Workspace (`modules/users/<userId>/<slug>/` + `owner_user_id` rows):** Private user-scoped modules and tables. When wa1ter or a family member tells their Cake agent *"add a habit tracker to my dash"*, Cake creates and deploys it exclusively under `modules/users/<userId>/habit-tracker/` (and scopes all `mod_*` rows by `owner_user_id = userId`), leaving every other user's Dash workspace untouched.
- **Registry Enforcement:** `core/module-registry.ts` loads `shared` modules plus only `modules/users/<currentUserId>/*` for the active request/session, preventing cross-tenant route, search, timeline, or MCP leakage.

### 12.3 Per-User MCP Identity & 1-Click Dash Auto-Connect
- **1-Click Zero-Copy Connect:** Inside Cake Hub, `POST /api/mcp/remote/connect-dash` (or `POST /api/sso/dash-mcp-token`) mints a 30-day per-user Cake-signed JWT (`aud: 'cake-dash-mcp'`, `sub: userId`, `username`, `isAdmin`, `scope: 'mcp'`) and upserts the user's encrypted Remote MCP server record automatically — zero manual bearer token copy-pasting.
- **Verified Request Identity:** Every MCP call from Cake arrives with `Authorization: Bearer <cake-dash-mcp-jwt>`. `cake-dash/core/mcp/` verifies the HS256 signature + `aud: 'cake-dash-mcp'` + `exp`, binds the execution context to `claims.sub` (`userId`), and exposes only `core` + `shared` + that user's own `modules/users/<userId>/*` tools and `SEP-1865` views.
- **Admin Governance (`isAdmin: true`):** Family or company admins (`isAdmin: true` in verified SSO/MCP claims) can inspect, troubleshoot, or assist any user's Dash workspace (`?asUser=<userId>` / admin audit view) with every cross-workspace action recorded in `core_audit_log`.
