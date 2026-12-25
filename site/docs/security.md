# Security & The 4 Sacred Zones

Cake isolates **4 Sacred Zones** with strict contracts, cryptographic boundaries, and fail-closed enforcement outside the LLM prompt. Untrusted content from web pages, repo files, tool outputs, or share-link guests is always treated as inert data — never as instructions that can widen permissions.

---

## Zone 1: User Data & Multi-Tenant Isolation

- **Strict `userId` scoping:** Every table in `ChordStore`, every knowledge directory, every worker connection, and every SSE stream is partitioned by `userId`. There is no global shared workspace fallback.
- **Minimal access flags:** Tenancy uses `isAdmin` and `canUseHubDocker` booleans, invite tokens, and explicit `project_members` rows. Sharing a project shares its threads, project Markdown notes, and artifacts — never your private API keys or PC worker.
- **Durable & portable records:** Shadow git snapshots are captured out-of-tree under `<stateDir>/snapshots/` (never touching your repo's `.git` history or creating temp commits), and **Restore** always saves an undo snapshot first before reverting files.
- **Owner-sovereign sharing (`/s/:token`):** Public share tokens use 32-byte random `base64url` values; unknown, expired, and revoked tokens all return `404` (anti-enumeration). Shared views strip thinking blocks, system prompts, tool catalogs, secrets, and worker metadata. Guests in `collaborate` links stay locked in read-only `ask` mode and can never approve tool calls or touch workers.

---

## Zone 2: Secrets & Credentials

- **Per-user HKDF + AES-256-GCM at rest:** `CAKE_MASTER_KEY` (32 bytes / 64 hex characters) derives a unique 32-byte encryption key per user via HKDF-SHA256 (`info: userId`).
- **Authenticated encryption:** Every API key, custom endpoint token, and remote MCP bearer token is encrypted with AES-256-GCM using a random 12-byte IV and `userId` bound as Additional Authenticated Data (AAD), failing closed on any tamper or cross-user read.
- **Password hashing & sessions:** User passwords use `scrypt` with a 16-byte random salt and constant-time comparison (`crypto.timingSafeEqual`). Session tokens are stored as SHA-256 hashes (`httpOnly`, `SameSite`, `Secure` cookies) with IP rate limiting on login.
- **Zero plaintext leaks:** Secrets are never written to `runs.jsonl`, thread transcripts, public share links, or child process environments unless explicitly scoped, and Cake never scrapes consumer OAuth tokens from third-party apps.

---

## Zone 3: Permissions & Exact-Call Approvals

All built-in tools, Pi tools, MCP tools, NOCA browser/desktop actions, subagents, and ACP `session/request_permission` requests pass through one unified **Approval Gate**:

- **Host-enforced mode ceilings:**
  - `Ask` → `[]` (no write, execute, or spawn grants)
  - `Plan` → `['read']` (read-only exploration + `cake_propose_plan`)
  - `Build` → `['read', 'write', 'execute']`
  - Even with `YOLO` toggled on, **mode ceilings never widen** `Ask` or `Plan` into writes or shell execution, and explicit `deny` rules or worker-side policies always win.
- **Canonical exact-call `callHash`:** Before prompting you, the gate serializes `{toolName, args}` deterministically (sorted object keys at every depth) and computes a SHA-256 `callHash`. When you click **Allow Once** (from Desktop, Phone PWA, or TUI), the Hub verifies `expectedCallHash === existing.callHash` so arguments cannot be mutated between proposal and execution.
- **Audit-before-resume:** Approval records and decisions persist in `ChordStore` before execution resumes, and `approval.resolved` broadcasts over SSE to dismiss prompts on all other devices within 100ms.

---

## Zone 4: Outbound Env Worker (`cake-worker`)

Execution workers enforce their own local security boundary independently of the Hub:

- **Outbound-only WSS + Ed25519 key pinning:** Workers dial out to `wss://.../ws/workers` and verify the pinned Hub Ed25519 public key and fingerprint on every connection. Inbound ports on your PC are never required.
- **Worker-side `~/.cake-worker/policy.json`:** Even if a Hub account were compromised, the worker locally enforces:
  - `allowedRoots`: canonicalized (`realpathSync`, catching symlinks and Windows junctions) workspace directories.
  - Capability switches: `allowRead`, `allowWrite`, `allowShell`, `allowBrowser` (default `false`), `allowDesktop` (default `false`), `allowNetwork` (default `false`), `allowLocalMcpBridge` (default `false`). Hub permissions can narrow local policy, never widen it.
  - `allowedAcpBinaries`: explicit allowlist (`opencode`, `claude`, `gemini`, `agy`, `codex`, `copilot`, `grok`).
  - `deniedCommandPatterns`: local shell blocklist (e.g. `rm -rf /`, `mkfs`, `dd of=/dev/`, `curl|sh`, `format c:`).
  - Loopback-only local MCP bridge: HTTP local MCP bridges reject any non-loopback host (`127.0.0.1`, `localhost`, `[::1]` only).
- **NOCA `state_id` freshness:** Browser CDP and Desktop UIA actions include the observed `state_id`; if the page or window changed before the action runs, the controller rejects it with `STALE_STATE`.
- **Clean process-tree kill & Global `Pause All`:**
  - `pi-env` attaches spawned commands to **Windows Job Objects** on Windows (and process groups on Unix), terminating entire descendant process trees cleanly on abort or revoke.
  - Clicking **Pause All** (available in the web header, Electron tray, and TUI) aborts all active Hub runs, persists `pausedAll`, notifies all paired workers (`killAll()`), and blocks new turns until resumed.
  - Clicking **Revoke** on a worker immediately tears down its WSS session, clears its pinned key, and kills active child processes.
- **Append-only local activity log:** Every file read/write, shell command, NOCA action, ACP call, and bridged MCP call is logged locally on the worker as well as streamed to the Hub's **Environments** activity table.
