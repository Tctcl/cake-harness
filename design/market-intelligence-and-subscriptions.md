# Market Intelligence & Curated Subscription Knowledgebase (Verified 2026-12-25)

Cake v2 maintains a zero-maintenance **Market Intelligence & Subscription Knowledgebase** (`@cake/hub`) combining:
1. A curated, verified-at-dated catalog of coding, subagent, ZDR/uncensored, lightspeed, and aggregator plans (`apps/hub/src/learning/subscription-catalog.ts`).
2. Live open pricing and benchmark feeds synced into `market-cache.json` (`apps/hub/src/learning/market-sync.ts`).
3. Personalized spend and coverage recommendations computed from each user's 30-day `runs.jsonl` history, configured subscriptions, and custom endpoints.

---

## 1. Zero-Maintenance Live Feeds (4+1 Architecture)

No API keys are required for the primary 5 feeds; Artificial Analysis is enabled automatically when a user saves an `artificial-analysis` API key in Settings -> API keys (encrypted per-user, decrypted only in memory during refresh).

| Feed ID | Source URL | Data Extracted |
| --- | --- | --- |
| `models.dev` | `https://models.dev/api.json` | Input/output/cache-read USD per 1M tokens, context/output limits, `tool_calling`, `reasoning`, `vision` |
| `openrouter` | `https://openrouter.ai/api/v1/models` | Live per-token pricing normalized to USD/1M, `context_length`, `max_completion_tokens`, `tools`, `reasoning`, `vision` |
| `aider-polyglot` | `https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml` | Polyglot coding `pass_rate_2` (%) and `total_cost` ($) |
| `swe-bench` | `https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json` | SWE-bench Verified resolution percentage (`resolved`) |
| `ugi-leaderboard` | `https://huggingface.co/spaces/DontPlanToEnd/UGI-Leaderboard/raw/main/ugi-leaderboard-data.csv` | Uncensored General Intelligence (`UGI`) and willingness (`W/10`) scores |
| `artificial-analysis` *(optional)* | `https://artificialanalysis.ai/api/v2/language/models/free?page=1` | `median_output_tokens_per_second` (TPS) & `median_time_to_first_token_seconds` (TTFT) |

All feeds fetch in parallel with a 15s timeout, single-flight deduplication, atomic `market-cache.json` persistence, 24h staleness tracking, and per-feed error isolation (a single failing feed preserves prior cached items for that source without blocking the remaining feeds).

---

## 2. #1 Value Open Coding & Subagent Pools

### OpenCode Go ($10/mo, $9/mo annual; Go Plus $40/mo, $36/mo annual)
- **Integration**: Dual `opencode acp` (`acp:opencode`) + OpenAI-compatible inference (`https://opencode.ai/inference/openai/v1`).
- **Models**: DeepSeek V4.1 Flash, GLM-5.3, Kimi, Qwen, MiniMax (~30 curated open coding models).
- **Quota & Subsidy**: Transparent per-model monthly dollar pool (~$100–$105/mo on DeepSeek V4.1 Flash, up to $200/mo on GLM-5.3), 20% per 5h / 50% per week guardrails, live `opencode.allowance` response header, **10×–20×** subsidy, plus Extra Usage PAYG fallback. Teams ($20/seat) adds +$5/model.
- **Privacy Note**: Set Global region for DeepSeek in OpenCode Privacy settings; route sensitive or red-team tasks through dedicated ZDR hosts.

### Other Open Coding Pools
- **Synthetic.new Standard ($30/mo; Go $9 / Big $90)**: Dual OpenAI (`https://api.synthetic.new/openai/v1`) & Anthropic (`https://api.synthetic.new/anthropic/v1`) endpoints, weekly pool with continuous 2% regen every 202 min + 1 free reset/mo, no training & 14-day auto-delete.
- **Z.ai GLM Coding Lite ($18/mo, $12.60/mo annual; Pro $80 / Max $168)**: OpenAI (`https://api.z.ai/api/coding/paas/v4`) + Anthropic (`https://api.z.ai/api/anthropic`), 2,000 credits/5h & 10,000/wk hard-capped with GLM-5.4/5.3 + bundled web/vision MCPs.
- **MiniMax M Plan Go ($22/mo; Explore $55 / Build $132 / Scale $200)**: OpenAI (`https://api.minimax.io/v1`) + Anthropic (`https://api.minimax.io/anthropic`), 1M-ctx M4 + DeepSeek V4.1 Flash bypassing 5h cap, 0.5× off-peak rate.
- **Kimi Code Plus ($19/mo, $15/mo annual)**: OpenAI (`https://api.kimi.ai/coding/v1`) + Anthropic (`https://api.kimi.ai/coding`), rolling 5h + 7d + monthly cap. *Warning: OpenPlatform ToS allows training unless on an enterprise contract — restrict to non-sensitive repos.*

---

## 3. Frontier ACP Subscriptions (Local Worker CLIs)

Cake drives frontier coding subscriptions cleanly on paired local workers via official ACP CLIs — never scraping consumer OAuth tokens:
- **Claude Max ($100/mo) / Claude Ultra ($200/mo)**: `claude-agent-acp` (`acp:claude`) + bundled Console API credits ($100/mo on Max 5×, $200/mo on Ultra 10× with no 5h cap; 6×–40×+ effective value).
- **ChatGPT Plus ($20/mo) / Pro 100 ($100/mo) / Pro 200 ($200/mo)**: `codex-acp` (`acp:codex`) with official Sign-in-with-ChatGPT OAuth; Pro removes the 5h cap (Pro 200 adds Ultrafast).
- **Google AI Pro ($19.99/mo; Free $0 / Ultra $99.99–$200)**: `agy acp` (`acp:agy`) for 1M-context Gemini Antigravity sessions. *Legacy `gemini-cli` free consumer OAuth sunset in June 2026; use `agy acp` for consumer plans or `gemini --acp` with a paid API key.*
- **GitHub Copilot Pro+ ($39/mo; Pro $10 / Max $100)**: `copilot --acp --stdio` (`acp:copilot`), 7,000 AI Credits/mo ($70 value; Pro $10 -> $15, Max $100 -> $200) across Claude/GPT/Gemini/Grok (~1.79× explicit).
- **The X Subscription / Grok Build ($30/mo Premium; Plus $8 / Super $100 / Ultra $200)**: `grok agent stdio` (`acp:grok`), 4× weekly pool on native Grok/Composer models (3P models billed 1× API list via credits).
- **Mistral Vibe Pro ($14.99/mo)**: `vibe-acp` (`acp:vibe`), ~6× Free all-day coding fair-use cap (API billed separately).

---

## 4. Uncensored / ZDR, Lightspeed & Aggregators

- **Chutes.ai Plus ($10/mo; Base $3 / 300 RPD, Pro $20 / 5,000 RPD)**: `https://llm.chutes.ai/v1`, 2,000 RPD open-weight + abliterated DeepSeek/GLM/Qwen/Kimi with ZDR + hardware TEE confidential compute.
- **NanoGPT Pro ($12/mo + PAYG $0.10 crypto min)**: `https://api.nano-gpt.com/api/v1`, ~60M weekly open-model input tokens, subscription-only key pin, fail-closed `zdr_policy: zdr_only` (errors instead of leaking).
- **Venice.ai Pro Plus / PAYG ($68/mo w/ $75 credits + 2mo banking)**: `https://api.venice.ai/api/v1`, Dolphin / Venice Uncensored, DeepSeek Unrestricted, abliterated Qwen/GLM with private ZDR + TEE/E2EE.
- **Featherless.ai Developer PAYG ($0/mo base, $5+ prepaid)**: `https://api.featherless.ai/v1`, 50,000+ HuggingFace & abliterated models (up to 100 CUs, 256k ctx), ZDR by default. *Use Developer PAYG ONLY — the $25/mo flat Chat plan explicitly prohibits automated agents/bots.*
- **DeepInfra / Fireworks / Together (Western ZDR, $0/mo PAYG)**: `https://api.deepinfra.com/v1/openai`, DeepSeek Flash ~$0.09–$0.14/M without default training (safer than `api.deepseek.com`).
- **Cerebras ($0/mo PAYG or $50/mo Code Pro)** & **Groq Free ($0/mo)**: `https://api.cerebras.ai/v1` (1,800–4,000+ TPS, default no-retention ZDR) and `https://api.groq.com/openai/v1` (300–800+ TPS, free tier 10–30 RPM / 100–1,000 RPD, self-serve Console ZDR toggle).
- **OpenRouter ($0/mo recurring, one-time $10 unlock)**, **Kilo Code (`kilo acp`, 0% markup)**, & **Poe Developer API ($4.99–$249.99/mo, 500 RPM)**: OpenRouter's one-time $10 top-up permanently unlocks 1,000 `:free` RPD and `provider.zdr: true` routing.

---

## 5. Cake Self-Knowledge & API Integration

- `GET /api/learning/market`: Returns `MarketSnapshot` (filtered optionally by `category`, `q`, `uncensoredOnly`, `limit`) with personalized `recommendations`.
- `POST /api/learning/market/refresh`: Syncs all feeds (using the user's encrypted `artificial-analysis` API key if configured, decrypted only in memory).
- `cake_read_skill('cake-subscriptions')`: Loads the concise built-in subscription guide (~330 tokens).
- `cake_inspect_self('market')`: Returns live recommendations, top catalog plans, feed statuses, and indexed model metrics to Pi turns (blocked for shared-link guests).
