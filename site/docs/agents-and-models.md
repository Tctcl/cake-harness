# Agents & Models

Cake combines a Hub-hosted **Pi engine** (for 24/7 continuity and cross-engine routing) with **7 local ACP coding CLIs** running natively on your paired PC, plus custom OpenAI-compatible endpoints and live market intelligence.

---

## 1. Cake Pi Engine (`@earendil-works/pi-durable` + `pi-ai`)

Cake's built-in Pi engine runs directly on the Hub:

- **Runs 24/7:** Continues executing in `No Environment` chats or against remote workers even when your desktop UI is closed.
- **Native capabilities:** Full mid-turn steering (`whenBusy: "steer"`), context compaction, parallel `cake_spawn_subagent` fan-out, structured tool timelines, progressive `SKILL.md` loading, and evidence-gated task routing.
- **Headless ACP export (`cake-agent --acp`):** Exposes Cake's Pi agent as a standard stdio ACP agent so external tools (such as Ghosthands or ACP-aware editors) can invoke Cake.

---

## 2. 7 Supported Local ACP CLIs

When a PC worker is online, Cake detects local ACP-capable CLIs on `PATH` and standard install directories (preferring native `.exe` binaries on Windows) and bridges their stdio JSON-RPC streams over outbound `wss://`:

| Agent ID | Binary / Alias | Notes |
| --- | --- | --- |
| `opencode` | `opencode` (`opencode acp`) | Full ACP support; pairs cleanly with OpenCode Go flat-rate pools. |
| `claude` | `claude-agent-acp`, `claude` | Uses your native Claude CLI / subscription session on your PC. |
| `codex` | `codex-acp`, `codex` | Official OpenAI Codex CLI ACP runner. |
| `agy` | `agy` (`agy acp`) | Antigravity local ACP agent. |
| `copilot` | `copilot` (`copilot --acp --stdio`) | GitHub Copilot CLI over ACP stdio. |
| `grok` | `grok` | xAI Grok CLI runner. |
| `gemini` | `gemini` (`gemini --acp`) | Google Gemini CLI ACP integration. |

**Honest capability badges:** Cake renders both Pi and external ACP agents in the same interleaved timeline (`session/update`, `session/request_permission`), while surfacing an explicit capability strip whenever an external ACP agent differs from Pi (for example, `PC offline` when the worker sleeps, or queue-only turn handling instead of Pi mid-turn steer).

---

## 3. Local & Uncensored OpenAI-Compatible Endpoints

In **Settings -> Endpoints**, you can register any OpenAI-compatible API — local or remote — and route threads or subagents to it:

- **One-click local presets:**
  - **Ollama** (`http://127.0.0.1:11434/v1`)
  - **llama.cpp** (`http://127.0.0.1:8080/v1`)
  - **vLLM** (`http://127.0.0.1:8000/v1`)
  - **OpenRouter** (`https://openrouter.ai/api/v1`)
- **Zero-cost local accounting:** Endpoints marked `isLocal: true` require no API key and log `$0` direct spend in `runs.jsonl`.
- **Uncensored & Zero Data Retention (ZDR) endpoints:** Add OpenAI-compatible ZDR / confidential-compute endpoints (such as **Chutes.ai**, **NanoGPT** with `zdr_only`, **Venice**, **DeepInfra ZDR**, **Cerebras**, or **Synthetic.new**) and mark Business/GmbH instances to enforce ZDR-first recommendations.

---

## 4. Live Market Feeds (6 Sources)

Under **Learning -> Market & Subscriptions** (and via the `cake_inspect_self('market')` tool), Cake syncs model pricing, context windows, throughput, and coding benchmarks across **6 live feeds** (cached with a 24-hour TTL and manual refresh):

1. **`models.dev`** — structured provider catalog, token pricing, context/output limits, tool-calling/reasoning/vision flags.
2. **OpenRouter** — live model catalog and `:free` / ZDR availability.
3. **Aider Polyglot** — pass rates and per-run cost on multi-language coding benchmarks.
4. **SWE-bench Verified** — real-world repository issue resolution scores.
5. **UGI Leaderboard** — uncensored capability and willingness metrics (`willingness10`, `ugiScore`).
6. **Artificial Analysis** — throughput (`tokensPerSec`) and time-to-first-token (`ttftSec`) telemetry.

---

## 5. Subscription ROI & Per-Project Cost Rollups

Cake tracks both **direct API spend** and **flat-rate subscription value** in **Learning**:

- **Subscription value tracking:** Configure active monthly plans (e.g., OpenCode Go `$10/mo`, OpenCode Go Plus `$40/mo`, Chutes Plus `$10/mo`, NanoGPT Pro `$12/mo`, Synthetic.new `$30/mo`, Claude Max/Ultra, ChatGPT Plus/Pro, Copilot Pro+) in **Learning -> Subscriptions**.
- **Measured ROI metrics:** Using real `runs.jsonl` token counts and transparent reference API rates (`estimateApiEquivalentUsd`), Cake calculates:
  - `runsThisMonth` and `tokensThisMonth`
  - `apiEquivalentUsd` (what those tokens would have cost on standard PAYG APIs)
  - `effectiveCostPerRunUsd` (`monthlyCostUsd / runsThisMonth`)
  - `valueMultiplier` (`apiEquivalentUsd / monthlyCostUsd`) and estimated monthly savings
- **Per-project cost rollups (`computeProjectCostRollup`):** Sums each project's direct API spend plus its proportionally amortized share of active monthly subscriptions, alongside verified pass rates — so you know what each project actually costs.
- **Task-type routing matrix:** Maps standard task types (`small-edit`, `repo-search`, `ui-design`, `systems-architecture`, `security-audit`, `phone-action`, `general-qa`) to the cheapest engine/model that passes verification.
