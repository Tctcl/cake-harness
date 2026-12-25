# Architektur

Cake trennt die **durchgehend erreichbare Steuerungsebene** (den Hub) strikt von den **Ausführungsumgebungen** (dein PC, Remote-Server, Docker-Container oder Android Termux). Clients bleiben schlank und synchron, während Code und Tools dort laufen, wo deine Dateien tatsächlich liegen.

---

## 1. Hub + `ChordStore` (`chord-postgres` / `node:sqlite`)

Der Hub (`@cake/hub`) ist ein Fastify-Server auf Node 26, geschrieben in striktem TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).

- **Einheitliche `ChordStore`-Persistenz:** Nutzt `@earendil-works/chord` mit `chord-postgres` (`openPostgresStore`), sobald `DATABASE_URL` gesetzt ist, und schaltet für lokale Entwicklung und Tests in 5 Zeilen auf `node:sqlite` (`sqliteBackend` + `openNodeSqliteDatabase`) um – ohne doppelte SQL-Dialekte oder Migrations-Wildwuchs.
- **Portierbare Dateien neben der Datenbank:**
  - `runs.jsonl` in `DATA_DIR` (gespiegelt in der `runs`-Tabelle von `ChordStore`) dokumentiert Ergebnis, Laufzeit, Tokens, Kosten, Modell und Verifikationsstufe jedes Laufs.
  - Scoped Markdown-Wissen (`me/preferences.md`, `project/<slug>/scope.md`, `brand.md`, `lessons/`, `skills/<slug>/SKILL.md`) liegt pro Nutzer isoliert auf Disk.
- **Invite-only Multi-Tenancy:** Benutzer (`isAdmin`, `canUseHubDocker`), Einladungs-Tokens und `project_members` grenzen jede Abfrage strikt über `userId` ab.

---

## 2. `?afterSeq=N` View-Not-Gate-SSE

Agenten-Turns laufen persistent auf dem Hub (oder über einen gekoppelten Worker) – völlig unabhängig von einem einzelnen Browser-Tab oder WebSocket:

- **Persistentes Log als Single Source of Truth:** Jedes Stream-Delta, jeder Tool-Aufruf, jede Freigabeanfrage, jeder Diff-Status, Moduswechsel und Stop-Grund erhält pro Thread eine monoton steigende `seq`-Nummer und wird vor dem Versand gespeichert.
- **Flackerfreies Multi-Device-Reconnect:** Desktop-Electron, Webbrowser, Phone-PWA und `cake`-TUI abonnieren `/api/events?threadId=...&afterSeq=N`. Beim Wiederverbinden, Aufwachen des Smartphones oder Gerätewechsel mitten im Turn liefert der Hub exakt die Ereignisse mit `seq > afterSeq` nach.
- **Backpressure-Schutz:** SSE ist reine Projektion. Langsame Empfänger mit über `4 MiB` Puffer werden sauber getrennt, ohne den laufenden Agenten zu blockieren; 15-Sekunden-`ping`-Heartbeats halten Proxies offen.
- **Idempotente Mutationen & synchronisierte Entwürfe:** Freigaben, Plan-Bestätigungen und `Pause All` nutzen Idempotenz-Keys (`clientMutationId`), sodass Freigabe-Karten auf allen offenen Geräten in unter 100 ms verschwinden. Entwürfe im Eingabefeld synchronisieren sich automatisch zwischen PC und Handy.
- **Selbst gehostetes VAPID-Web-Push:** Optionaler W3C-Web-Push benachrichtigt gezielt bei vier wichtigen Ereignissen (`approval_needed`, `plan_ready`, `run_completed`, `run_failed`).

---

## 3. Ausgehender WSS-`cake-worker`

Statt Router-Ports zu öffnen oder einen Docker-Socket auf dem Hub freizugeben, bauen Ausführungsknoten eine **ausgehende `wss://`-Verbindung** zum Worker-Gateway des Hubs auf:

1. **Einmaliger 6-stelliger Kopplungscode:** Der Hub erzeugt einen kurzlebigen Code (5 Minuten gültig).
2. **Gegenseitiges Ed25519-Key-Pinning:** Der Worker erzeugt ein Ed25519-Schlüsselpaar, pinnt Public Key und Fingerprint (`XXXX-XXXX-XXXX-XXXX`) des Hubs und authentifiziert spätere Reconnects per signierter Nonce-Challenge.
3. **Reconcile-not-replay:** Nach Standby oder Verbindungsabbruch verbindet sich der Worker neu, meldet Live-Status sowie Pause-Zustand und gleicht laufende Sessions ab, statt Seiteneffekte blind zu wiederholen.

---

## 4. `pi-env` + NOCA + ACP + MCP

Ein einzelner `cake-worker` verbindet vier Ausführungsebenen unter einer lokalen `policy.json` und einem gemeinsamen Hub-Approval-Gate:

| Ebene | Technologie | Aufgabe |
| --- | --- | --- |
| **Dateien & Shell** | `@earendil-works/pi-env` | Plattformübergreifendes Lesen/Schreiben/Patchen, `fd`-Suche, Git-Worktrees, ConPTY-Terminals und Windows Job Objects über einen binären Frame-Stream (`16 MiB` Max-Frame). |
| **Browser & Desktop-GUI** | NVIDIA NOCA Controllers | Chrome/Edge-CDP-DOM-Beobachtung (`cake_noca_observe`) und OS-Barrierefreiheitsbäume (Windows UIA, macOS AX, Linux AT-SPI) mit `state_id`-Prüfung (`STALE_STATE` blockiert veraltete Aktionen). |
| **Externe ACP-CLIs** | `@agentclientprotocol/sdk` | Bindet lokale `opencode`-, `claude`-, `codex`-, `agy`-, `copilot`-, `grok`- und `gemini`-Sessions über den WSS-Tunnel mit gebrokertem `fs/*`, `terminal/*` und `session/request_permission` ein. |
| **MCP-Server** | Hub-HTTP-MCP + Worker-Localhost-Bridge | Verbindet Remote-HTTP/SSE-MCP-Server (`cake-dash`, Context7, GitHub) direkt vom Hub und Loopback-MCP-Server (`127.0.0.1`, z. B. Ghosthands) über den Worker bei `allowLocalMcpBridge: true`. |

Über `cake-agent --acp` stellt Cake außerdem seine eigene Pi-Engine als Stdio-ACP-Server bereit, sodass externe ACP-Clients wie Ghosthands oder Editoren Cake direkt steuern können.

---

## 5. Die 5 ruhigen Screens & rechte Inspektor-Seitenleiste

Die Navigation bleibt bewusst übersichtlich bei **5 Hauptbereichen**:

1. **Start** — Schneller Universal-Composer (Umgebung, Agent, `Ask`/`Plan`/`Build`), Projekt-Kickstart, aktuelle Threads und echte Tageskennzahlen (Läufe, verifizierte Erfolgsquote, Ausgaben, Online-Worker).
2. **Chat** — Chronologisch verzahnte Timeline (einklappbare Denkblöcke, Tool-Karten, Inline-Freigaben, Plan-Karten, Artifacts und Sandbox-`SEP-1865`-MCP-Apps).
3. **Changes** — Snapshot-Verlauf pro Turn, Baum geänderter Dateien (`A`/`M`/`D`), syntaxgehighlightete Unified Diffs, Hunk-Revert, `Run Checks`, Undo-gesichertes Snapshot-Restore, gekoppeltes **Restore files & rewind chat**, **Second opinion**-Review und Commit.
4. **Environments** — Verbundene Worker (PC, Remote-VPS, Termux, optional Docker), Online-/Offline-Status, Rechtematrix (`Read`, `Write`, `Shell`, `Browser`, `Desktop`, `Network`, `MCP`), Kopplungsdialog und Append-only-Aktivitätslog.
5. **Learning** — Scoped Markdown-Wissen (`me/`, `brand.md`, `scope.md`, `lessons/`), `SKILL.md`-Dateien, Task-Routing-Matrix, `runs.jsonl`-Ansicht, Projektkosten-Rollups, Abo-ROI und Live-Markt-Feeds.

### Einklappbare rechte Inspektor-Seitenleiste

Direkt neben dem **Chat** lässt sich per `Ctrl+.` die in der Breite anpassbare (`320px–720px`, Standard `440px`) Inspektor-Seitenleiste öffnen:

- **Live:** Zeigt das aktive Artifact oder die `SEP-1865`-MCP-App in einem Sandbox-Iframe (`sandbox="allow-scripts"`, ohne `allow-same-origin`) sowie die letzte NOCA-Browser-/Desktop-Beobachtung samt Screenshot-Vorschau.
- **Files:** Listet Änderungen im Workspace, springt aus Tool-Karten direkt zu Datei oder Zeilennummer, startet Checks oder wechselt zu **Changes**.
- **Agents:** Überwacht aktive Läufe und gestartete Subagenten-Threads über alle Engines hinweg – inklusive Wechsel per Klick.
- **Context:** Zeigt aktives Modell, Umgebungs-/Worker-Metadaten, verfügbare `SKILL.md`-Zusammenfassungen und den aktuellen Thread-Kontext.
