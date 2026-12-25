# TUI & Desktop

Cake bedient Web-PWA, Electron-Desktop-App und Terminal-UI über denselben Hub-Zustand und denselben Event-Stream.

---

## 1. Electron-Desktop-App (`@cake/desktop`)

Die Desktop-App bettet Cakes React-SPA in einen gehärteten Electron-Container ein (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) und startet gleichzeitig einen lokalen `cake-worker`-Daemon für deinen PC.

### Zentrale Funktionen

- **PC-Kopplung mit einem Klick:** Klicke unter **Environments** auf **Pair this PC** (`cake:pair-local-worker` IPC). Electron übernimmt den 6-stelligen Kopplungs-Handshake, pinnt den Ed25519-Key des Hubs, speichert die Identität unter `~/.cake-worker` (oder `CAKE_WORKER_STATE_DIR`) und schaltet lokales Dateisystem, ConPTY, NOCA-Controller und lokale ACP-CLIs sofort frei.
- **System-Tray & Hintergrundbetrieb:** Wenn du das Hauptfenster schließt, läuft Cake unauffällig im System-Tray weiter, sodass dein PC-Worker erreichbar bleibt, während du Läufe vom Smartphone aus steuerst.
- **Globales `Pause All` im Tray:** Über das Tray-Menü (**Pause All** / **Resume all**) stoppt Electron sofort alle lokalen Kindprozesse (`workerClient.setPausedAll(paused)`) und synchronisiert `POST /api/pause-all` an den Hub.
- **Hub-Umschalter & Recovery-Seite:** Wechsle über **Switch Hub URL...** im Tray (oder via `CAKE_HUB_URL`) jederzeit zwischen Personal- und Business-Hub. Ist ein Hub vorübergehend nicht erreichbar, zeigt Electron eine saubere Recovery-Seite mit direkter URL-Auswahl statt eines leeren Fensters.
- **Fingerprint direkt kopieren:** Über das Tray-Menü kopierst du den Ed25519-Fingerprint deines lokalen Workers (`XXXX-XXXX-XXXX-XXXX`) in die Zwischenablage.

---

## 2. `cake` Terminal-UI (`@cake/tui`)

`@cake/tui` ist ein nativer Terminal-Client auf Basis von `@earendil-works/pi-tui` für schnelle Tastatur-Workflows, SSH-Sessions und automatisierte Skripte.

### Differenzielles Rendering (`pi-tui`)

- **Standardmäßig im Haupt-Scrollback (`TuiMainScreen`):** Dein gewohnter Terminal-Verlauf bleibt erhalten; optional steht `--alt-screen` (`TuiAltScreen`) für den Vollbild-Puffer bereit.
- **Markdown, Unified Diffs & OSC-52-Zwischenablage:** Stellt gestreamte Antworten, verzahnte Tool-Ausgaben, Inline-Freigabeabfragen und farbige Diffs dar – inklusive Kopieren per OSC 52.
- **Slash-Command-Autovervollständigung:** Unterstützt `/ask`, `/plan`, `/build`, `/checks`, `/review`, `/move`, `/share`, `/lesson` und `/<skill>`.

### Automatische `tmux`- / `psmux`-Subagenten-Panes

Läuft `cake` innerhalb einer `tmux`-Session (macOS/Linux) oder `psmux`-Session (Windows), legt das TUI bei parallelen Subagenten automatisch Split-Panes an:

- Jeder aktive Subagent öffnet ein kompaktes `--mini --auto-exit`-Pane für seine Kind-`threadId`.
- Das Layout passt sich automatisch an (`main-vertical` mit 60 % Breite für das Hauptpane als Standard, alternativ `main-horizontal`, `tiled`, `even-horizontal` oder `even-vertical`).
- Erfolgreich beendete Subagenten-Panes schließen automatisch, während fehlgeschlagene Panes zur Analyse offen bleiben.

### CLI-Flags & Headless-Print-Modus (`-p`)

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

Beispiele:

```bash
# Interaktives TUI am VPS-Hub mit gekachelten Subagenten-Panes
cake --hub https://cake.example.com --tmux tiled

# Einen lokalen ACP-Agenten gezielt aus dem Terminal steuern
cake --agent claude --mode plan "Prüfe die Auth-Routen auf IDOR-Grenzfälle"

# Headless-Print-Modus für Skripte oder CI
cake -p "Fasse git diff --stat in 3 Punkten zusammen"
```
