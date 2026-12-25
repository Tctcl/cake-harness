# Cake

**Ein durchgehend erreichbarer, selbst gehosteter KI-Harness für Entwicklung, Recherche und den Arbeitsalltag – mit nahtloser Synchronisation zwischen Desktop, Phone-PWA und Terminal.**

Cake hält einen schlanken Hub rund um die Uhr auf deinem VPS (oder lokal mit SQLite) aktiv und verbindet deinen PC, weitere Server oder Android Termux über ausgehende WebSockets. Du startest eine Aufgabe am Schreibtisch, prüfst Diffs oder bestätigst Tool-Aufrufe unterwegs auf dem Handy und verfolgst parallele Subagenten im Terminal – alles auf derselben persistenten Timeline.

---

## Was Cake ausmacht

- **Schlanker 2-Container-VPS-Hub:** Besteht aus `cake-hub` (Node 26, Fastify, striktes TypeScript) und `postgres:17-alpine` über `chord-postgres` – für lokale Entwicklung ohne Docker reicht ein 5-Zeilen-Switch auf `node:sqlite`.
- **Invite-only Multi-Tenancy von Anfang an:** Ein einziger VPS-Hub bedient dich sowie eingeladene Freunde oder Teammitglieder. Jede Datenbankzeile, jeder API-Key, jede Wissensdatei und jeder Worker ist strikt nach `userId` getrennt.
- **Zwei Agenten-Engines unter einer Oberfläche:** Nutze Cakes integrierte **Pi-Engine** (`@earendil-works/pi-durable` + `pi-ai`) rund um die Uhr auf dem Hub oder steuere **7 lokale ACP-Coding-CLIs** (`opencode`, `claude`, `codex`, `agy`, `copilot`, `grok`, `gemini`) direkt auf deinem gekoppelten PC.
- **Ruhige 5-Screen-Oberfläche + einklappbare Inspektor-Seitenleiste:** `Start`, `Chat`, `Changes`, `Environments` und `Learning` – ergänzt um einen einklappbaren `Live | Files | Agents | Context`-Inspektor, damit die Hauptansicht aufgeräumt bleibt.
- **Messbares Selbstlernen & Live-Marktdaten:** Jeder Lauf wird in `runs.jsonl` und `ChordStore` protokolliert, berechnet Abo-ROI sowie Projektkosten, zieht Live-Benchmarks aus 6 Markt-Feeds und behält nur Lessons, die nachweislich Erfolgsquote, Tempo oder Kosten verbessern.

---

## 3 synchronisierte Oberflächen

Alle Oberflächen greifen über `?afterSeq=N`-SSE-Replay, idempotente Mutationen und synchronisierte Composer-Entwürfe auf denselben Hub-Zustand zu:

| Oberfläche | Paket | Ideal für |
| --- | --- | --- |
| **Desktop (Electron)** | `@cake/desktop` | Natives Fenster, System-Tray, lokales **Pause All**, Hub-Umschalter und PC-Worker-Kopplung mit einem Klick. |
| **Web & Phone-PWA** | `@cake/web` | Dieselbe React-SPA direkt vom Hub, installierbar unter Android/iOS inklusive selbst gehosteter VAPID-Web-Push-Benachrichtigungen. |
| **Terminal-UI (`cake`)** | `@cake/tui` | Differenzielles Rendering mit `@earendil-works/pi-tui`, automatische `tmux`/`psmux`-Subagenten-Panes, `--mini` und Headless-Modus `-p`. |

---

## Ausgehende Worker (`cake-worker`)

Deine Rechner verbinden sich **ausschließlich ausgehend über `wss://`** – ohne Router-Portweiterleitung, ohne offene Firewall-Ports und ohne erzwungenen Docker-Socket auf dem Hub:

- **Dateien & Shell (`pi-env`):** Plattformübergreifende Dateioperationen, `fd`-Suche, ConPTY-Terminals und sauberes Beenden ganzer Prozessbäume per Windows Job Objects.
- **Browser & Desktop-GUI (NOCA):** Chrome/Edge-CDP-DOM-Beobachtung und OS-Barrierefreiheitssteuerung (Windows UIA, macOS AX, Linux AT-SPI) mit `state_id`-Prüfung gegen veraltete UI-Zustände.
- **Lokale ACP- & MCP-Bridges:** Bindet lokale ACP-CLIs und Loopback-MCP-Server (`127.0.0.1`, z. B. Ghosthands für Android) unter einer lokalen `policy.json` ein – und stellt über `cake-agent --acp` auch Cakes Pi-Agenten für externe ACP-Clients bereit.

---

## Installation in 60 Sekunden

Starte den 2-Container-Hub auf einem VPS hinter Caddy oder Traefik:

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
# POSTGRES_PASSWORD, CAKE_MASTER_KEY (openssl rand -hex 32) und CAKE_VAPID_SUBJECT setzen
docker compose up -d --build
```

Prüfe `http://127.0.0.1:3100/api/health`, richte deinen Reverse-Proxy mit TLS und WebSocket-Upgrade auf `127.0.0.1:3100` ein und öffne die URL, um deinen Admin-Account anzulegen.

Du willst lokal ohne Docker starten? Unter [Installation](docs/install.md) findest du das Setup mit `node:sqlite`.

---

## Architektur im Überblick

```text
┌──────────────────────────────────┐     ┌──────────────────────────────────┐
│  Desktop (Electron)              │     │  Phone-PWA / Web-Browser         │
│  ├─ Integrierte React-SPA        │     │  └─ Dieselbe React-SPA + Push    │
│  ├─ Tray + Pause All + Switcher  │     └────────────────┬─────────────────┘
│  └─ Eingebetteter cake-worker    │                      │ HTTPS + SSE (?afterSeq=N)
└────────────────┬─────────────────┘                      │
                 │ Ausgehendes WSS (Ed25519-Pinning)      │
┌────────────────▼────────────────────────────────────────▼─────────────────┐
│  Cake Hub (`cake-hub` — Fastify, striktes TypeScript)                     │
│  ├─ Speicher: ChordStore (`chord-postgres` in Prod / `node:sqlite` lokal) │
│  ├─ Agenten:  Pi-Engine + ACP-Bridge + Remote-HTTP-MCP + Approval Gate    │
│  ├─ Logs:     `runs.jsonl` + Scoped Markdown (`me/`, `project/`, `skills/`)│
│  └─ Feeds:    models.dev, OpenRouter, Aider, SWE-bench, UGI, Art. Analysis│
└───────────────────────────────────────────────────────────────────────────┘
                 │ Ausgehendes WSS
┌────────────────▼──────────────────────────────────────────────────────────┐
│  Eigenständiger `cake-worker` (PC, Remote-VPS, Docker-Container, Termux)  │
│  └─ `pi-env` + NOCA Browser/Desktop + 7 ACP-CLIs + Localhost-MCP-Bridge   │
└───────────────────────────────────────────────────────────────────────────┘
```

---

## Weiterführende Seiten

- [Dokumentationsübersicht](docs/index.md) — alle Anleitungen im Überblick
- [Installation](docs/install.md) — VPS mit Docker Compose, lokales SQLite-Setup, Desktop & `cake`-TUI
- [Erste Schritte](docs/first-steps.md) — Admin-Bootstrap, Keys/OpenCode Go/Ollama, 1-Klick-PC-Kopplung, `/audit-projects`, `/verify`, MCP-Presets
- [Architektur](docs/architecture.md) — Hub, `ChordStore`, `?afterSeq=N`-SSE, ausgehender `cake-worker` und rechte Inspektor-Seitenleiste
- [Sicherheit & Die 4 Sacred Zones](docs/security.md) — Datenisolation, HKDF-AES-256-GCM, `callHash`-Freigaben und Worker-Policies
- [Agenten & Modelle](docs/agents-and-models.md) — Pi-Engine, 7 ACP-CLIs, lokale/ZDR-Endpunkte, Live-Markt-Feeds und Abo-ROI
- [TUI & Desktop](docs/tui-and-desktop.md) — Electron-Tray/Kopplung und `cake`-TUI mit `tmux`/`psmux`-Subagenten-Panes
- [Verifikation & Selbstlernen](docs/verification-and-learning.md) — 4-stufiges `/verify`, Shadow-Snapshots, Hooks, Lessons, `SKILL.md` und Personal- vs. Business-Modus
