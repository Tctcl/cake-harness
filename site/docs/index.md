# Cake Documentation

Everything in Cake is organized around a lean, always-on Hub, outbound execution workers, and three synchronized client surfaces.

## Guides

1. **[Install](install.md)** — Deploy the 2-container VPS stack (`cake-hub` + `postgres`) behind Caddy or Traefik, run locally with `node:sqlite`, or launch the Electron desktop app and `cake` TUI.
2. **[First Steps](first-steps.md)** — Bootstrap your admin account, configure OpenCode Go, API keys, or local Ollama, pair your PC in one click, connect recommended MCP presets (`cake-dash`, Context7, GitHub), and run `/audit-projects` and `/verify`.
3. **[Architecture](architecture.md)** — How the Hub, `ChordStore`, `?afterSeq=N` View-Not-Gate SSE, outbound `cake-worker` (`pi-env`, NOCA, ACP, MCP), and the Right Inspector Sidebar fit together.
4. **[Security & The 4 Sacred Zones](security.md)** — User data invariants, per-user HKDF AES-256-GCM secret encryption, exact-call `callHash` approvals, mode ceilings, Ed25519 key pinning, `policy.json`, Windows Job Objects, and global **Pause All**.
5. **[Agents & Models](agents-and-models.md)** — Cake's Pi engine, all 7 local ACP CLIs (`opencode`, `claude`, `codex`, `agy`, `copilot`, `grok`, `gemini`), local & uncensored OpenAI-compatible endpoints, 6 live market feeds, and subscription value tracking.
6. **[TUI & Desktop](tui-and-desktop.md)** — Electron Desktop (system tray, **Pause All**, Hub switcher, 1-click PC pairing) and the `cake` TUI (`pi-tui` differential rendering, `tmux`/`psmux` auto-splitting subagent panes, `--mini`, and `-p` print mode).
7. **[Verification & Self-Learning](verification-and-learning.md)** — 4-tier `/verify` autonomous QA, shadow git snapshots and paired rollback, `.cake/hooks.json`, evidence-gated lessons (500-token budget), progressive `SKILL.md` playbooks, and Personal vs. Business (GmbH/ZDR) dual-instance mode.

## Language

- English (current)
- [Deutsch](../de/docs/index.md)
