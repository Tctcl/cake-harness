# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Cake**, **do not open a public GitHub issue**.

Please report it privately using **GitHub Private Vulnerability Reporting** (`Security` -> `Advisories` -> `Report a vulnerability` on [`Tctcl/cake-harness`](https://github.com/Tctcl/cake-harness/security/advisories)) with:

- A clear description of the issue and potential impact
- Minimal reproduction steps or proof of concept
- Affected files, endpoints, or worker/client surfaces

You can expect an acknowledgment within **72 hours** and coordinated remediation before any public disclosure.

## Security Model: The 4 Sacred Zones

Cake isolates high-risk boundaries behind four strictly enforced invariants:

1. **User Data (`ChordStore`, `runs.jsonl`, shadow git snapshots)**
   - Every row, secret, and worker is strictly scoped by `userId`.
   - Cake is invite-only multi-tenant with explicit `isAdmin`, `canUseHubDocker`, `invites`, and `project_members` checks — never open public signup.

2. **Secrets & Credentials**
   - Per-user secrets are encrypted at rest with **HKDF-derived AES-256-GCM** keys from `CAKE_MASTER_KEY`.
   - Plaintext secrets are never written to logs, transcripts, or exported run artifacts.
   - Cake never scrapes or proxies consumer OAuth tokens from external desktop applications.

3. **Permissions & Approvals**
   - A single approval gate governs built-in, MCP, ACP, and subagent tool calls.
   - Destructive actions enforce mode ceilings and exact-call **`callHash`** verification.
   - Untrusted external content (web pages, files, tool outputs, other users) is treated strictly as data and cannot escalate permissions.

4. **Env Workers (`cake-worker`)**
   - Workers initiate **outbound-only WSS** connections to the Hub — zero open inbound ports required.
   - Pairing uses one-time codes with mutual **Ed25519 key pinning**.
   - Workers enforce local `policy.json` boundaries, kill full process trees (Windows Job Objects / POSIX process groups), maintain append-only activity logs, and honor instant **Pause All** and **Revoke** signals.

## Supported Versions

Security fixes are applied directly to the `main` branch and published container images (`ghcr.io/tctcl/cake-hub`).
