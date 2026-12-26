# Cake v2 — Technical Validation Spike Findings (Spike A & Spike B)

> Executed on Windows (`Node v26.13.1`, `pnpm 12.29.0`) on 2026-12-25 in isolated throwaway scratch directories prior to scaffolding the v2 monorepo.

---

## Spike A — External ACP Agent Harness & `cake-agent --acp`

### Summary Verdict
| Check | Status | Notes |
| --- | --- | --- |
| `@agentclientprotocol/sdk@2.16.0` on Windows | **PASS** | Stable ACP v1 exports `agent()`, `client()`, `ndJsonStream()`, `methods`, `PROTOCOL_VERSION (1)`, `RequestError`; `@agentclientprotocol/sdk/experimental/ws-client` exports `createWebSocketStream()` (works with `ws.WebSocket`). Older `AgentSideConnection`/`ClientSideConnection` classes are removed in v2.16.0. |
| `opencode acp` (`v2.6.4`) stdio handshake & streaming | **PASS** | `initialize` (~0.9–3.1s), `session/new` (~2.8–5.0s), `session/set_config_option`, `session/prompt`, `session/cancel` (`stopReason: "cancelled"`). Emits `available_commands_update`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `agent_message_chunk`, `usage_update`. |
| `opencode acp` over WebSocket bridge | **PASS** | `ws://127.0.0.1` <-> stdio via `createWebSocketStream`: `initialize` 2.4s, `session/new` 3.3s, `session/prompt` 2.4s (`end_turn`, first update 0ms). |
| `opencode acp` client-brokered `fs/*`, `terminal/*`, `session/request_permission` | **BYPASSED (CRITICAL FINDING)** | Sent **0** `fs/read_text_file`, `fs/write_text_file`, `terminal/create`, or `session/request_permission` callbacks even when advertised by Cake; accessed local disk & shell directly (including outside-cwd probe). |
| `@agentclientprotocol/claude-agent-acp@0.119.2` | **PARTIAL PASS (AUTH-BLOCKED ON PROMPT)** | `initialize` (6.95s) & `session/new` (0.82s, 5 modes) succeeded; `auth/status` returned `unauthenticated` (no local Claude CLI login, zero OAuth scraping). Code inspection confirms `claude-agent-acp` **does** wire `fs/readTextFile`, `fs/writeTextFile`, and `session/requestPermission` (no `terminal/create`). |
| `gemini --acp` | **BLOCKED (NOT INSTALLED)** | `gemini` CLI not installed on Windows PATH or WSL on this machine. |
| Minimal `cake-agent --acp` server (97 LOC) | **PASS** | Strict TS check clean; passed stdio (`init` 706ms, `new` 16ms, `prompt` 10ms, `cancel` 74ms) and WS bridge (`init` 647ms, `new` 16ms, `prompt` 5ms, `cancel` 77ms). |

### Key Architecture Takeaways for Slice 2
1. **Direct binary spawn on Windows:** Resolve and spawn `opencode.exe` directly rather than `.cmd`/`.ps1` pnpm shims to avoid `EINVAL` and orphan processes on `kill()`.
2. **Workspace locality for `opencode acp`:** Because `opencode acp` bypasses ACP client-brokered `fs/*` and `terminal/*`, its workspace **must** live on the same machine where `opencode acp` executes; guard `cwd` via worker-side policy / Docker or WSL2 sandbox for untrusted repos.
3. **Honest capability badges:** Surface exact per-ACP capabilities in the Chat capability strip (`claude-agent-acp` supports client-brokered FS & permission prompts; `opencode acp` runs local FS/shell directly).

---

## Spike B — Outbound `cake-worker` + `pi-env` + NOCA Controllers + `git bundle`

### Summary Verdict
| Check | Status | Notes |
| --- | --- | --- |
| One-time 6-digit pairing + Ed25519 mutual pinning + signed reconnect | **PASS** | Pairing code single-use enforced (reuse rejected with WS `4001`); Ed25519 mutual pin + signed challenge verified on reconnect. |
| `@earendil-works/pi-env@1.11.0` wire protocol & `Connection({ transport })` -> `RemoteExecutionEnv` | **PASS** | Ships all 8 prebuilt binaries (`windows/linux/darwin/android` × `x64/arm64`). Sync line `PI-ENV <token>\n`; big-endian frames: `u32 len | u8 type (1..6) | u32 id | u32 jsonLen | utf8 json | payload` (16 MiB max). `SILENCE_LIMIT_MS = 30_000`. |
| Worker-side policy enforcement on `pi-env` frames | **PASS** | Allowed `listFiles`, `readTextFile`, `exec` inside `allowedRoots` succeeded; outside-root read, Windows junction symlink escape, `allowWrite: false`, and `allowShell: false` were all rejected locally on the worker before reaching `pi-env serve`. |
| Append-only activity log + reconcile-not-replay | **PASS** | `activity.jsonl` recorded all operations; mid-command WS termination + reconnect reconciled command ID as `completed` (`replayed: false`, side effect executed exactly once). |
| Revoke / Pause All + Windows Job Object kill | **PASS** | Spawned parent + grandchild process tree via `pi-env` `exec`; Revoke killed both PIDs cleanly and rejected reconnect (`4003`). |
| NVIDIA NOCA repository & controller inspection | **PASS** | Verified `https://github.com/NVIDIA/NOCA.git` (Apache-2.0): Python FastAPI controllers (`computer_controller:8000` with Windows UIA & `StateHeader` `state_id`, `browser_controller:8001` with CDP/`browser_use`, `terminal_controller:8002`). |
| NOCA Browser CDP + Windows UIA smoke test via `cake-worker` | **PASS** | Gated locally by `allowBrowser` & `allowDesktop` (default off). Headless Chrome CDP click succeeded on matching `state_id` and rejected stale `state_id` (`STALE_STATE`) after DOM change; Windows UIA observation succeeded on matching `state_id` and rejected stale `state_id` after window close. |
| Zero-pollution `git bundle` working-tree transfer | **PASS** | `GIT_INDEX_FILE` + `write-tree` + `commit-tree` + temp ref + `bundle create` + `unbundle` + `read-tree --reset -u` + `read-tree HEAD` transferred modified, untracked, and binary files cleanly with zero change to `HEAD` or `git log` on either side. |

### Measured Round-Trip Latencies (Windows Localhost)
| Operation | Latency | Notes |
| --- | ---: | --- |
| `listFiles` (cold `pi-env serve` + `hello`) | 82.6 ms | First request on `Connection` |
| `listFiles` (warm) | 16.5 ms | Warm request over WS -> worker -> `pi-env` |
| `readTextFile` | 32.8 ms | `open` + `pread` + `close` |
| `exec` (`echo spike-ok`) | 285.1 ms | Windows shell spawn + stream |
| Browser CDP observation | 16.8 ms | `DOM.getDocument` + `Runtime.evaluate` |
| Windows UIA observation (cold PowerShell) | 2271.1 ms | Cold PS startup; Slice 2 must keep a persistent UIA worker/controller process |
| `git bundle` working-tree transfer | 1062.9 ms | Create + unbundle + unpack cycle |

### Key Implementation Takeaways for Slice 2
1. **Immediate disconnect propagation:** Hub's WebSocket `close` handler must call `transportEvents.end("worker disconnected")` immediately so `pi-env` `Connection` does not wait 30s (`SILENCE_LIMIT_MS`) to fail in-flight calls.
2. **Persistent Windows UIA controller:** Cold PowerShell UIA startup is ~2.3s; keep NOCA's `computer_controller` (or a persistent UIA helper) warm when `allowDesktop` is enabled.
