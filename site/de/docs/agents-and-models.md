# Agenten & Modelle

Cake verbindet eine auf dem Hub laufende **Pi-Engine** (für 24/7-Kontinuität und aufgabenspezifisches Routing) mit **7 lokalen ACP-Coding-CLIs** direkt auf deinem gekoppelten PC – ergänzt um eigene OpenAI-kompatible Endpunkte und Live-Marktdaten.

---

## 1. Cakes Pi-Engine (`@earendil-works/pi-durable` + `pi-ai`)

Die eingebaute Pi-Engine läuft direkt auf dem Hub:

- **Läuft rund um die Uhr:** Arbeitet in `No Environment`-Chats oder auf Remote-Workern weiter, selbst wenn dein Desktop-Fenster geschlossen ist.
- **Native Fähigkeiten:** Echtes Mid-Turn-Steering (`whenBusy: "steer"`), Kontext-Kompaktierung, paralleles Fan-out über `cake_spawn_subagent`, strukturierte Tool-Timelines, On-Demand-Laden von `SKILL.md` und evidenzbasiertes Task-Routing.
- **Headless-ACP-Export (`cake-agent --acp`):** Stellt Cakes Pi-Agenten als Standard-Stdio-ACP-Server bereit, sodass externe Tools wie Ghosthands oder ACP-fähige Editoren Cake direkt aufrufen können.

---

## 2. 7 unterstützte lokale ACP-CLIs

Sobald ein PC-Worker online ist, erkennt Cake installierte ACP-CLIs im `PATH` und in gängigen Installationspfaden (unter Windows werden native `.exe`-Binaries bevorzugt) und tunnelt ihre Stdio-JSON-RPC-Streams über ausgehendes `wss://`:

| Agent-ID | Binary / Alias | Hinweise |
| --- | --- | --- |
| `opencode` | `opencode` (`opencode acp`) | Volle ACP-Unterstützung; ideal in Kombination mit OpenCode-Go-Flatrates. |
| `claude` | `claude-agent-acp`, `claude` | Nutzt deine lokale Claude-CLI- bzw. Abo-Session auf dem PC. |
| `codex` | `codex-acp`, `codex` | Offizieller ACP-Runner für die OpenAI-Codex-CLI. |
| `agy` | `agy` (`agy acp`) | Lokaler Antigravity-ACP-Agent. |
| `copilot` | `copilot` (`copilot --acp --stdio`) | GitHub Copilot CLI über ACP-Stdio. |
| `grok` | `grok` | xAI-Grok-CLI-Runner. |
| `gemini` | `gemini` (`gemini --acp`) | Google-Gemini-CLI-ACP-Integration. |

**Ehrliche Fähigkeitsanzeige:** Cake stellt Pi und externe ACP-Agenten in derselben Timeline dar (`session/update`, `session/request_permission`), zeigt aber über eine kompakte Statusleiste ehrlich an, wenn sich das Verhalten unterscheidet (etwa `PC offline` im Ruhezustand oder Queue-Verhalten statt Mid-Turn-Steering).

---

## 3. Lokale & unzensierte OpenAI-kompatible Endpunkte

Unter **Settings -> Endpoints** lässt sich jede OpenAI-kompatible API – lokal oder gehostet – einbinden und für Threads oder Subagenten auswählen:

- **1-Klick-Presets:**
  - **Ollama** (`http://127.0.0.1:11434/v1`)
  - **llama.cpp** (`http://127.0.0.1:8080/v1`)
  - **vLLM** (`http://127.0.0.1:8000/v1`)
  - **OpenRouter** (`https://openrouter.ai/api/v1`)
- **Kostenlose lokale Abrechnung:** Endpunkte mit `isLocal: true` benötigen keinen API-Key und verbuchen `$0` direkte Kosten in `runs.jsonl`.
- **Unzensierte & Zero-Data-Retention-(ZDR)-Endpunkte:** Binde OpenAI-kompatible ZDR- oder Confidential-Compute-Anbieter ein (z. B. **Chutes.ai**, **NanoGPT** mit `zdr_only`, **Venice**, **DeepInfra ZDR**, **Cerebras** oder **Synthetic.new**). Im Business-/GmbH-Profil bevorzugt Cake automatisch ZDR-Anbieter.

---

## 4. Live-Markt-Feeds (6 Quellen)

Unter **Learning -> Market & Subscriptions** (sowie über das Tool `cake_inspect_self('market')`) synchronisiert Cake Preise, Kontextfenster, Durchsatz und Coding-Benchmarks aus **6 Live-Feeds** (mit 24-Stunden-Cache und manuellem Refresh):

1. **`models.dev`** — strukturierter Anbieterkatalog, Token-Preise, Kontext-/Output-Limits sowie Tool-Calling-, Reasoning- und Vision-Flags.
2. **OpenRouter** — aktueller Modellkatalog inklusive `:free`- und ZDR-Status.
3. **Aider Polyglot** — Erfolgsquoten und Laufkosten in mehrsprachigen Coding-Benchmarks.
4. **SWE-bench Verified** — reale Bugfix-Erfolgsquoten auf echten Repositories.
5. **UGI Leaderboard** — Metriken zu unzensierter Leistungsfähigkeit (`willingness10`, `ugiScore`).
6. **Artificial Analysis** — Durchsatz (`tokensPerSec`) und Time-to-First-Token (`ttftSec`).

---

## 5. Abo-ROI & Projektkosten-Rollups

Cake erfasst sowohl **direkte API-Ausgaben** als auch den **Gegenwert von Flatrate-Abos** unter **Learning**:

- **Abo-Wertanalyse:** Hinterlege laufende Monatspläne (z. B. OpenCode Go `$10/Monat`, OpenCode Go Plus `$40/Monat`, Chutes Plus `$10/Monat`, NanoGPT Pro `$12/Monat`, Synthetic.new `$30/Monat`, Claude Max/Ultra, ChatGPT Plus/Pro, Copilot Pro+) unter **Learning -> Subscriptions**.
- **Gemessener ROI:** Auf Basis der realen Token-Zahlen aus `runs.jsonl` und transparenter API-Referenzpreise (`estimateApiEquivalentUsd`) berechnet Cake:
  - `runsThisMonth` und `tokensThisMonth`
  - `apiEquivalentUsd` (was dieselben Tokens per PAYG-API gekostet hätten)
  - `effectiveCostPerRunUsd` (`monthlyCostUsd / runsThisMonth`)
  - `valueMultiplier` (`apiEquivalentUsd / monthlyCostUsd`) sowie geschätzte Monatsersparnis
- **Projektkosten-Rollups (`computeProjectCostRollup`):** Summiert je Projekt die direkten API-Kosten plus den anteilig umgelegten Abo-Anteil pro Lauf neben der verifizierten Erfolgsquote.
- **Task-Routing-Matrix:** Ordnet Standard-Aufgabentypen (`small-edit`, `repo-search`, `ui-design`, `systems-architecture`, `security-audit`, `phone-action`, `general-qa`) der günstigsten Engine-/Modell-Kombination zu, die die Verifikation zuverlässig besteht.
