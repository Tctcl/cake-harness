# Verification & Self-Learning

Cake treats code as disposable and invariants as durable: changes are guarded by shadow snapshots, deterministic hooks, a 4-tier verification pipeline, and evidence-gated learning.

---

## 1. 4-Tier `/verify` Autonomous QA

Running `/verify` executes a four-tier verification checklist before declaring a feature or deploy ready:

| Tier | Focus | What Runs |
| --- | --- | --- |
| **Tier 1 — Static & Hygiene** | Compiler & secret safety | Runs project `typecheck`, linter, and `build`; scans diffs and `.gitignore` for leaked keys, tokens, or `.env` leftovers. |
| **Tier 2 — Automated & Invariant Tests** | Correctness & Sacred Zones | Runs unit tests, API/DTO contract checks, and boundary tests covering auth, tenant isolation, permissions, and deploy invariants. |
| **Tier 3 — Live App & Browser E2E** | Real viewport behavior | Boots or targets the live app via NOCA (`cake_noca_observe` / `cake_noca_action`) or Playwright MCP at **Desktop (`1280×840`)** and **Mobile (`390×844`)** viewports, asserting `0` console errors, `0` unexpected `4xx`/`5xx` responses, and `0` horizontal overflow. |
| **Tier 4 — Parallel Multi-Persona Review** | Blind spots & regressions | Fans out parallel `plan`-mode subagents acting as (1) a first-time non-technical user ("Dad Test"), (2) a hostile edge-case & security auditor, and (3) a different-model second opinion — then emits an interactive HTML **QA Scorecard Artifact**. |

Deterministic checks (`Run Checks` in **Changes**, `stopCheck` hooks, or `POST /api/runs/:runId/verify`) mark runs in `runs.jsonl` with `verificationTier: 'deterministic' | 'human'` so only verified runs count toward your pass-rate metrics.

---

## 2. Shadow Git Snapshots & Paired Rollback

Every `Build` turn captures an out-of-tree shadow git snapshot inside `<stateDir>/snapshots/` (using isolated `GIT_INDEX_FILE` and `GIT_DIR` so your repo's `.git` history stays untouched).

In the **Changes** screen, you can:

- Inspect per-turn snapshots and unified file diffs (`50 MiB` max file guard, `256 KiB` diff cap).
- Revert individual hunks or entire files.
- **Restore files only:** Saves a fresh undo snapshot first, then restores the workspace to that turn's state.
- **Restore files & rewind chat (`rewindToSeq`):** Atomically restores workspace files *and* rewinds the thread's event timeline back to that turn so conversation context and code stay aligned.
- **Second opinion:** Ask another model or ACP engine to review the current diff (`VERDICT: PASS` or bulleted findings).
- **Move Chat:** Transfer uncommitted workspace changes across paired workers via a zero-pollution `git bundle`.

---

## 3. Workspace Hooks (`.cake/hooks.json`)

Repositories can define deterministic local hooks in `<workspace>/.cake/hooks.json` with `postEdit` and `stopCheck` commands:

- **`postEdit`:** Runs automatically on the worker after file edits (e.g., fast formatting or targeted lint) and feeds the exit code and trimmed output back to the agent.
- **`stopCheck`:** Runs automatically when a `Build` turn finishes successfully. Its exit status is recorded on the `runs.jsonl` entry (`verifiedBy: hook:stopCheck:exit-0`); if `stopCheck` fails, the run outcome flips to `fail` so silent regressions never report as passing.

---

## 4. Evidence-Gated Lessons (500-Token Cap)

Cake's self-learning loop prevents context bloat and cargo-cult rules:

- **Strict 500-token active budget:** All active lessons injected into context share a hard **500-token** ceiling (`LESSON_CONTEXT_TOKEN_LIMIT`), and `me/preferences.md` is capped at **300 tokens**.
- **Scoped hierarchy (`narrowest scope wins`):** `app > project > domain > global`.
- **Paired A/B trials (`>= 5` runs):** Proposed lessons start in `Proposed` / `Testing N/5` state. A lesson promotes to `Proven` (or promotes up in scope) only after at least **5 paired trials** demonstrate improved pass rate, speed, or cost — and any lesson can be stopped or reverted in one click.

---

## 5. Progressive `SKILL.md` Playbooks

Skills use progressive disclosure so your system prompt stays compact:

- Store Hub skills in **Learning -> Files** (`skills/<slug>/SKILL.md`) or repository skills in `.claude/skills/<name>/SKILL.md` and `.agents/skills/<name>/SKILL.md`.
- Only each skill's `name` and 1-line `description` enter the deterministic skill menu (`composeSkillMenu`).
- Full instructions load on demand via `cake_read_skill` or when invoked directly with `/<skill>`.
- Built-in self-guides (`cake-workers`, `cake-models`, `cake-workflow`, `cake-subscriptions`, `cake-audit-projects`, `cake-golden-defaults`, `cake-qa-verify`, `cake-standardize`, `cake-refresh-radar`) work out of the box.

---

## 6. Personal vs. Business (GmbH / ZDR) Dual-Instance Mode

You can run separate isolated Hub instances for personal projects and company/client work using environment configuration in `deploy/.env`:

| Variable | Personal Example | Business (GmbH / ZDR) Example |
| --- | --- | --- |
| `CAKE_INSTANCE_NAME` | `Cake Personal` | `Cake Company GmbH` |
| `CAKE_INSTANCE_PROFILE` | `personal` | `business` |
| `CAKE_DASH_MCP_NAME` | `Personal Dash` | `Company Dash` |
| `CAKE_DASH_MCP_URL` | `https://dash.example.com/mcp` | `https://dash.company.de/mcp` |

When `CAKE_INSTANCE_PROFILE=business` is active:

- `requireZdrAdvisory` switches to `true` across `/api/auth/status` and **Learning -> Market & Subscriptions**.
- Market recommendations prioritize Zero Data Retention (ZDR) and confidential-compute / TEE providers (such as Chutes.ai, NanoGPT `zdr_only`, DeepInfra ZDR, Venice Pro+, and Cerebras) and flag non-ZDR pools clearly.
- In Electron Desktop, you can switch between your Personal Hub and Business Hub directly from the system tray (**Switch Hub URL...**).
