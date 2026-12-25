# Sicherheit & Die 4 Sacred Zones

Cake kapselt **4 Sacred Zones** mit klaren Verträgen, kryptografischen Grenzen und Fail-Closed-Durchsetzung außerhalb des LLM-Prompts. Nicht vertrauenswürdige Inhalte aus Webseiten, Repository-Dateien, Tool-Ausgaben oder Share-Link-Gästen werden strikt als passive Daten behandelt – niemals als Anweisungen zur Ausweitung von Rechten.

---

## Zone 1: Nutzerdaten & Mandantentrennung

- **Strikte `userId`-Abgrenzung:** Jede Tabelle in `ChordStore`, jedes Wissensverzeichnis, jede Worker-Verbindung und jeder SSE-Stream ist an `userId` gebunden. Es gibt keinen globalen geteilten Workspace-Fallback.
- **Minimale Zugriffs-Flags:** Die Rechteverwaltung nutzt ausschließlich die Flags `isAdmin` und `canUseHubDocker`, Einladungs-Tokens sowie explizite `project_members`-Einträge. Das Teilen eines Projekts teilt Threads, Projekt-Markdown und Artifacts – niemals deine privaten API-Keys oder deinen PC-Worker.
- **Robuste & portierbare Historie:** Shadow-Git-Snapshots werden außerhalb des Arbeitsbaums unter `<stateDir>/snapshots/` abgelegt (ohne die `.git`-Historie deines Repos anzufassen oder temporäre Commits zu erzeugen), und **Restore** erstellt vor dem Zurücksetzen immer zuerst einen Undo-Snapshot.
- **Eigentümer-souveränes Teilen (`/s/:token`):** Öffentliche Share-Links nutzen zufällige 32-Byte-`base64url`-Tokens; unbekannte, abgelaufene und widerrufene Tokens liefern identisch `404` (Schutz gegen Enumeration). Geteilte Ansichten entfernen Denkblöcke, System-Prompts, Tool-Listen, Secrets und Worker-Details. Gäste in `collaborate`-Links bleiben im schreibgeschützten `ask`-Modus und können weder Tool-Aufrufe freigeben noch Worker ansprechen.

---

## Zone 2: Secrets & Zugangsdaten

- **Benutzerspezifische HKDF + AES-256-GCM-Verschlüsselung:** Aus `CAKE_MASTER_KEY` (32 Bytes / 64 Hex-Zeichen) wird mittels HKDF-SHA256 (`info: userId`) pro Nutzer ein eigener 32-Byte-Schlüssel abgeleitet.
- **Authentifizierte Verschlüsselung:** Jeder API-Key, Custom-Endpoint-Key und Remote-MCP-Bearer-Token wird mit AES-256-GCM, zufälligem 12-Byte-IV und `userId` als Additional Authenticated Data (AAD) verschlüsselt – Manipulationen oder nutzerübergreifende Zugriffe schlagen hart fehl.
- **Passwort-Hashing & Sessions:** Passwörter werden mit `scrypt` und zufälligem 16-Byte-Salt gehasht und konstant-zeitig (`crypto.timingSafeEqual`) geprüft. Session-Tokens liegen nur als SHA-256-Hashes vor (`httpOnly`, `SameSite`, `Secure`), geschützt durch IP-Rate-Limiting beim Login.
- **Keine Klartext-Leaks:** Secrets gelangen weder in `runs.jsonl` noch in Thread-Transkripte, öffentliche Share-Links oder Kindprozess-Umgebungen – und Cake greift niemals OAuth-Tokens aus fremden Anwendungen ab.

---

## Zone 3: Berechtigungen & exakte `callHash`-Freigaben

Alle eingebauten Tools, Pi-Tools, MCP-Tools, NOCA-Browser-/Desktop-Aktionen, Subagenten und ACP-`session/request_permission`-Anfragen laufen durch ein gemeinsames **Approval Gate**:

- **Host-seitige Modus-Obergrenzen:**
  - `Ask` → `[]` (keine Schreib-, Ausführungs- oder Spawn-Rechte)
  - `Plan` → `['read']` (nur lesende Analyse + `cake_propose_plan`)
  - `Build` → `['read', 'write', 'execute']`
  - Selbst bei aktiviertem `YOLO` können **Modus-Obergrenzen niemals** `Ask` oder `Plan` zu Schreib- oder Shell-Zugriffen aufweiten; explizite `deny`-Regeln und lokale Worker-Policies haben immer Vorrang.
- **Kanonischer Exact-Call-`callHash`:** Vor jeder Rückfrage serialisiert das Gate `{toolName, args}` deterministisch (sortierte Objekt-Keys auf jeder Ebene) und berechnet einen SHA-256-`callHash`. Bei **Allow Once** (über Desktop, Phone-PWA oder TUI) prüft der Hub `expectedCallHash === existing.callHash`, sodass Argumente zwischen Vorschlag und Ausführung nicht verändert werden können.
- **Audit-before-resume:** Freigabe-Datensätze und Entscheidungen werden zuerst in `ChordStore` festgeschrieben, bevor der Lauf fortgesetzt wird; `approval.resolved` schließt offene Prompts auf allen anderen Geräten per SSE in unter 100 ms.

---

## Zone 4: Ausgehender Env-Worker (`cake-worker`)

Ausführungs-Worker setzen ihre eigene lokale Sicherheitsgrenze unabhängig vom Hub durch:

- **Nur ausgehendes WSS + Ed25519-Key-Pinning:** Worker verbinden sich ausgehend zu `wss://.../ws/workers` und prüfen bei jedem Verbindungsaufbau den gepinnten Ed25519-Public-Key und Fingerprint des Hubs. Auf deinem PC werden keine eingehenden Ports geöffnet.
- **Lokale `~/.cake-worker/policy.json`:** Selbst bei kompromittiertem Hub-Account erzwingt der Worker lokal:
  - `allowedRoots`: kanonisierte (`realpathSync`, inklusive Symlinks und Windows-Junctions) Arbeitsverzeichnisse.
  - Capability-Schalter: `allowRead`, `allowWrite`, `allowShell`, `allowBrowser` (Standard `false`), `allowDesktop` (Standard `false`), `allowNetwork` (Standard `false`), `allowLocalMcpBridge` (Standard `false`). Hub-Rechte können lokale Policies einschränken, aber niemals erweitern.
  - `allowedAcpBinaries`: explizite Allowlist (`opencode`, `claude`, `gemini`, `agy`, `codex`, `copilot`, `grok`).
  - `deniedCommandPatterns`: lokale Shell-Sperrliste (z. B. `rm -rf /`, `mkfs`, `dd of=/dev/`, `curl|sh`, `format c:`).
  - Loopback-Zwang für lokale MCP-Bridges: Lokale HTTP-MCP-Bridges akzeptieren ausschließlich `127.0.0.1`, `localhost` oder `[::1]`.
- **NOCA-`state_id`-Aktualitätsprüfung:** Browser-CDP- und Desktop-UIA-Aktionen tragen die beobachtete `state_id`; hat sich Seite oder Fenster zwischenzeitlich geändert, lehnt der Controller die Aktion mit `STALE_STATE` ab.
- **Sauberes Prozessbaum-Ende & globales `Pause All`:**
  - `pi-env` bindet gestartete Befehle unter Windows an **Windows Job Objects** (und unter Unix an Prozessgruppen), sodass beim Abbruch oder Widerruf sämtliche Kindprozesse zuverlässig beendet werden.
  - Ein Klick auf **Pause All** (im Web-Header, im Electron-Tray oder im TUI) bricht alle aktiven Hub-Läufe ab, persistiert `pausedAll`, weist alle gekoppelten Worker per `killAll()` an, laufende Prozesse zu beenden, und blockiert neue Turns bis zur Freigabe.
  - Ein Klick auf **Revoke** trennt die WSS-Session des Workers sofort, löscht seinen gepinnten Schlüssel und beendet aktive Kindprozesse.
- **Append-only-Aktivitätslog:** Jeder Dateizugriff, Shell-Befehl, NOCA-Schritt, ACP-Aufruf und gebrückte MCP-Call wird sowohl lokal auf dem Worker als auch in der **Environments**-Aktivitätstabelle des Hubs protokolliert.
