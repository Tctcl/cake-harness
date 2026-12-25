# Cake-Dokumentation

Die gesamte Dokumentation beschreibt das Zusammenspiel aus schlankem Hub, ausgehenden Ausführungs-Workern und drei synchronisierten Client-Oberflächen.

## Anleitungen

1. **[Installation](install.md)** — Den 2-Container-Stack (`cake-hub` + `postgres`) hinter Caddy oder Traefik auf dem VPS deployen, lokal mit `node:sqlite` starten oder Electron-Desktop und `cake`-TUI einrichten.
2. **[Erste Schritte](first-steps.md)** — Admin-Account einrichten, OpenCode Go, API-Keys oder lokales Ollama hinterlegen, den PC per Klick koppeln, empfohlene MCP-Presets (`cake-dash`, Context7, GitHub) verbinden sowie `/audit-projects` und `/verify` ausführen.
3. **[Architektur](architecture.md)** — Wie Hub, `ChordStore`, `?afterSeq=N`-View-Not-Gate-SSE, ausgehender `cake-worker` (`pi-env`, NOCA, ACP, MCP) und die rechte Inspektor-Seitenleiste zusammenarbeiten.
4. **[Sicherheit & Die 4 Sacred Zones](security.md)** — Schutz der Nutzerdaten, benutzerspezifische HKDF-AES-256-GCM-Verschlüsselung, exakte `callHash`-Freigaben, Modus-Obergrenzen, Ed25519-Key-Pinning, `policy.json`, Windows Job Objects und globales **Pause All**.
5. **[Agenten & Modelle](agents-and-models.md)** — Cakes Pi-Engine, alle 7 lokalen ACP-CLIs (`opencode`, `claude`, `codex`, `agy`, `copilot`, `grok`, `gemini`), lokale & unzensierte OpenAI-kompatible Endpunkte, 6 Live-Markt-Feeds und Abo-Wertanalyse.
6. **[TUI & Desktop](tui-and-desktop.md)** — Electron-Desktop (System-Tray, **Pause All**, Hub-Umschalter, 1-Klick-PC-Kopplung) und das `cake`-TUI (`pi-tui` mit differenziellem Rendering, automatische `tmux`/`psmux`-Subagenten-Panes, `--mini` und `-p`-Print-Modus).
7. **[Verifikation & Selbstlernen](verification-and-learning.md)** — 4-stufige autonome `/verify`-QA, Shadow-Git-Snapshots mit gekoppeltem Rollback, `.cake/hooks.json`, evidenzbasierte Lessons (500-Token-Limit), `SKILL.md`-Playbooks mit Progressive Disclosure sowie der Dual-Instanz-Modus Personal vs. Business (GmbH/ZDR).

## Sprache

- [English](../../docs/index.md)
- Deutsch (aktuell)
