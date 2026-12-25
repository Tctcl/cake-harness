# TUI & Desktop

Cake serves the web PWA, the Electron Desktop app, and the terminal UI against the exact same Hub state and event stream.

---

## 1. Electron Desktop App (`@cake/desktop`)

The desktop app wraps the Hub's React SPA in a hardened Electron shell (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) and embeds a local `cake-worker` daemon for your PC.

### Key Features

- **1-Click PC Pairing:** From **Environments**, click **Pair this PC** (`cake:pair-local-worker` IPC). Electron handles the 6-digit pairing handshake, pins the Hub's Ed25519 key, stores credentials in `~/.cake-worker` (or `CAKE_WORKER_STATE_DIR`), and immediately brings your local filesystem, ConPTY, NOCA controllers, and local ACP CLIs online.
- **System Tray & Background Daemon:** Closing the main window keeps Cake running quietly in the system tray so your PC worker stays online while you control runs from your phone.
- **Global Tray `Pause All`:** Toggle **Pause All** / **Resume all** directly from the tray menu. Electron immediately pauses and kills active local worker child processes (`workerClient.setPausedAll(paused)`) and syncs `POST /api/pause-all` to the Hub.
- **Hub Switcher & Recovery Page:** Switch between Personal and Business Hubs anytime via the tray's **Switch Hub URL...** action (or `CAKE_HUB_URL` env var). If a Hub is temporarily unreachable, Electron displays a clean recovery page with quick Hub URL editing instead of a blank white screen.
- **Tray Fingerprint Copy:** Copy your local worker's Ed25519 fingerprint (`XXXX-XXXX-XXXX-XXXX`) in one click for verification.

---

## 2. `cake` Terminal UI (`@cake/tui`)

`@cake/tui` is a native terminal client built on `@earendil-works/pi-tui` for fast keyboard-first workflows, SSH sessions, and scripted automation.

### Differential Rendering (`pi-tui`)

- **Main scrollback by default (`TuiMainScreen`):** Keeps your terminal scrollback intact so you can scroll up naturally, with an optional `--alt-screen` flag (`TuiAltScreen`) for full-viewport mode.
- **Markdown + unified diffs + OSC 52 clipboard:** Renders streaming assistant replies, interleaved tool results, inline exact-call approval prompts, and colorized diffs, with OSC 52 clipboard copy support.
- **Slash command autocomplete:** Full support for `/ask`, `/plan`, `/build`, `/checks`, `/review`, `/move`, `/share`, `/lesson`, and `/<skill>`.

### Automatic `tmux` / `psmux` Subagent Panes

When running inside a `tmux` session (macOS/Linux) or `psmux` session (Windows), `cake` automatically spawns and manages live split panes whenever Cake launches parallel subagents:

- Each active subagent opens a compact `--mini --auto-exit` pane attached to its child `threadId`.
- Panes automatically re-layout (`main-vertical` by default at 60% main pane width, or `main-horizontal`, `tiled`, `even-horizontal`, `even-vertical`).
- Finished subagent panes close automatically when complete (while keeping failed panes visible for inspection).

### CLI Flags & Headless Print Mode (`-p`)

```text
Usage:
  cake [options] [prompt]

Options:
  --hub <url>           Cake Hub URL (default: $CAKE_HUB_URL or http://127.0.0.1:3100)
  --thread <id>         Attach to an existing thread ID
  --session <path>      Override session file path (default: ~/.cake/tui-session.json)
  --mini                Compact single-pane live mode (used for tmux subagent splits)
  --auto-exit           Exit automatically when the active run completes (--mini)
  --alt-screen          Use alternate screen buffer instead of main scrollback
  --tmux <mode>         Configure tmux subagent splits: on | off | main-vertical |
                        main-horizontal | tiled | even-horizontal | even-vertical
  -p, --print <prompt>  Headless print mode: stream assistant reply to stdout & exit
  --mode <mode>         Initial thread mode: ask | plan | build
  --agent <engine>      Initial agent engine: pi | opencode | claude | gemini |
                        agy | codex | copilot | grok | acp:<id>
  --model <id>          Initial model identifier
  --login               Force interactive login / bootstrap prompt
  -h, --help            Show this help text
  -v, --version         Show version
```

Examples:

```bash
# Interactive TUI attached to your VPS Hub with tiled subagent splits
cake --hub https://cake.example.com --tmux tiled

# Drive a specific local ACP agent from the terminal
cake --agent claude --mode plan "Audit auth routes for IDOR edge cases"

# Headless CI / shell scripting print mode
cake -p "Summarize git diff --stat in 3 bullets"
```
