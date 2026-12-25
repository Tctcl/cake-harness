# Verifikation & Selbstlernen

Cake behandelt generierten Code als austauschbar und Invarianten als dauerhaft: Änderungen werden durch Shadow-Snapshots, deterministische Hooks, eine 4-stufige Verifikationspipeline und evidenzbasiertes Lernen abgesichert.

---

## 1. 4-stufige autonome QA (`/verify`)

Der Befehl `/verify` durchläuft vier Verifikationsstufen, bevor ein Feature oder Deployment als bereit gilt:

| Stufe | Fokus | Ablauf |
| --- | --- | --- |
| **Stufe 1 — Statik & Hygiene** | Compiler & Secret-Sicherheit | Führt `typecheck`, Linter und `build` aus und prüft Diffs sowie `.gitignore` auf geleakte Keys, Tokens oder `.env`-Reste. |
| **Stufe 2 — Automatisierte & Invarianten-Tests** | Korrektheit & Sacred Zones | Startet Unit-Tests, API-/DTO-Vertragsprüfungen sowie Grenztests für Auth, Mandantentrennung, Berechtigungen und Deploy-Invarianten. |
| **Stufe 3 — Live-App & Browser-E2E** | Echtes Viewport-Verhalten | Prüft die laufende App per NOCA (`cake_noca_observe` / `cake_noca_action`) oder Playwright-MCP im **Desktop- (`1280×840`)** und **Mobile-Viewport (`390×844`)** auf `0` Konsolenfehler, `0` unerwartete `4xx`/`5xx`-Antworten und `0` horizontalen Overflow. |
| **Stufe 4 — Paralleles Multi-Persona-Review** | Blinde Flecken & Regressionen | Startet parallele `plan`-Subagenten als (1) erstmaligen nicht-technischen Nutzer („Dad Test“), (2) feindseligen Edge-Case-/Sicherheitsprüfer und (3) Zweitmeinung eines anderen Modells – und erstellt ein interaktives HTML-**QA Scorecard Artifact**. |

Deterministische Prüfungen (`Run Checks` unter **Changes**, `stopCheck`-Hooks oder `POST /api/runs/:runId/verify`) markieren Läufe in `runs.jsonl` als `verificationTier: 'deterministic' | 'human'`, sodass nur verifizierte Läufe in deine Erfolgsquote einfließen.

---

## 2. Shadow-Git-Snapshots & gekoppeltes Rollback

Jeder `Build`-Turn sichert automatisch einen Shadow-Git-Snapshot außerhalb des Repos unter `<stateDir>/snapshots/` (mit isoliertem `GIT_INDEX_FILE` und `GIT_DIR`, sodass die `.git`-Historie deines Projekts unberührt bleibt).

Im Bereich **Changes** stehen dir dafür folgende Werkzeuge zur Verfügung:

- Snapshot-Timeline pro Turn und Unified Diffs (`50 MiB` Dateilimit, `256 KiB` Diff-Limit).
- Zurücksetzen einzelner Hunks oder kompletter Dateien.
- **Restore files only:** Erstellt zuerst einen frischen Undo-Snapshot und stellt dann den Dateizustand jenes Turns wieder her.
- **Restore files & rewind chat (`rewindToSeq`):** Setzt Dateien *und* den Event-Verlauf des Threads gemeinsam auf diesen Turn zurück, damit Chat-Kontext und Code exakt zusammenpassen.
- **Second opinion:** Lässt ein anderes Modell oder eine andere ACP-Engine den aktuellen Diff prüfen (`VERDICT: PASS` oder konkrete Findings).
- **Move Chat:** Überträgt uncommittete Änderungen über ein sauberes `git bundle` auf einen anderen gekoppelten Worker.

---

## 3. Workspace-Hooks (`.cake/hooks.json`)

Repositories können deterministische lokale Hooks in `<workspace>/.cake/hooks.json` für `postEdit` und `stopCheck` definieren:

- **`postEdit`:** Läuft automatisch nach Dateiänderungen auf dem Worker (z. B. schneller Formatter oder gezielter Lint) und meldet Exit-Code und gekürzte Ausgabe an den Agenten zurück.
- **`stopCheck`:** Läuft automatisch, sobald ein `Build`-Turn erfolgreich abschließt. Das Ergebnis wird in `runs.jsonl` vermerkt (`verifiedBy: hook:stopCheck:exit-0`); schlägt `stopCheck` fehl, kippt das Ergebnis auf `fail`, damit stille Regressionen nie als Erfolg gewertet werden.

---

## 4. Evidenzbasierte Lessons (500-Token-Limit)

Cakes Lernschleife verhindert Kontext-Bloat und Bauchgefühl-Regeln:

- **Striktes 500-Token-Budget:** Alle aktiven Lessons teilen sich ein hartes Budget von **500 Tokens** (`LESSON_CONTEXT_TOKEN_LIMIT`); `me/preferences.md` ist auf **300 Tokens** begrenzt.
- **Hierarchie (`narrowest scope wins`):** `app > project > domain > global`.
- **Gepaarte A/B-Läufe (`>= 5` Trials):** Vorgeschlagene Lessons starten im Status `Proposed` / `Testing N/5`. Erst wenn mindestens **5 gepaarte Testläufe** bessere Erfolgsquote, kürzere Laufzeit oder geringere Kosten belegen, wird eine Lesson auf `Proven` hochgestuft (oder in einen breiteren Scope übernommen) – und lässt sich jederzeit per Klick stoppen oder zurückrollen.

---

## 5. Progressive `SKILL.md`-Playbooks

Skills nutzen Progressive Disclosure, damit der System-Prompt kompakt bleibt:

- Lege Hub-Skills unter **Learning -> Files** (`skills/<slug>/SKILL.md`) oder Projekt-Skills unter `.claude/skills/<name>/SKILL.md` bzw. `.agents/skills/<name>/SKILL.md` ab.
- Nur `name` und die einzeilige `description` landen im deterministischen Skill-Menü (`composeSkillMenu`).
- Die vollständige Anleitung wird erst bei Bedarf über `cake_read_skill` oder direkt per `/<skill>` geladen.
- Eingebaute Guides (`cake-workers`, `cake-models`, `cake-workflow`, `cake-subscriptions`, `cake-audit-projects`, `cake-golden-defaults`, `cake-qa-verify`, `cake-standardize`, `cake-refresh-radar`) stehen sofort bereit.

---

## 6. Dual-Instanz-Modus: Personal vs. Business (GmbH / ZDR)

Über `deploy/.env` lassen sich getrennte Hub-Instanzen für private Projekte und geschäftliche/GmbH-Workloads betreiben:

| Variable | Beispiel Personal | Beispiel Business (GmbH / ZDR) |
| --- | --- | --- |
| `CAKE_INSTANCE_NAME` | `Cake Personal` | `Cake Company GmbH` |
| `CAKE_INSTANCE_PROFILE` | `personal` | `business` |
| `CAKE_DASH_MCP_NAME` | `Personal Dash` | `Company Dash` |
| `CAKE_DASH_MCP_URL` | `https://dash.example.com/mcp` | `https://dash.company.de/mcp` |

Sobald `CAKE_INSTANCE_PROFILE=business` aktiv ist:

- Meldet `/api/auth/status` sowie **Learning -> Market & Subscriptions** `requireZdrAdvisory: true`.
- Marktempfehlungen priorisieren Zero-Data-Retention-(ZDR)- und Confidential-Compute-/TEE-Anbieter (wie Chutes.ai, NanoGPT `zdr_only`, DeepInfra ZDR, Venice Pro+ und Cerebras) und kennzeichnen Nicht-ZDR-Pools deutlich.
- In Electron Desktop wechselst du über **Switch Hub URL...** im System-Tray direkt zwischen Personal- und Business-Hub.
