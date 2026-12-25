# First Steps

Once your Hub is running, you can go from zero to a paired PC worker, connected models, MCP tools, and verified project audits in a few minutes.

---

## 1. Bootstrap Your Admin Account

Open your Hub URL (for example `https://cake.example.com` or `http://127.0.0.1:3100`).

When zero users exist in the database, Cake displays the initial bootstrap form:

1. Choose an admin username (2–64 characters: letters, numbers, `_`, `.`, `-`) and a strong password (at least 8 characters).
2. Submit to create the first user (`isAdmin: true`) and sign in automatically with an HTTPS session cookie.

To invite friends or teammates later, open **Settings -> Account -> Invites** and generate an invite link.

---

## 2. Add Models: OpenCode Go, API Keys, or Local Ollama

Cake can mix flat-rate coding subscriptions, pay-as-you-go API keys, and `$0` local endpoints in the same workspace. Open **Settings**:

- **API Keys (`Settings -> API keys`):** Add keys for **Anthropic**, **OpenAI**, **Google (Gemini)**, **OpenRouter**, or **OpenCode Go**. Keys are encrypted per user at rest using HKDF + AES-256-GCM and never written to logs or transcripts.
- **OpenCode Go (`opencode-go`):** For flat-rate open coding and subagent pools (DeepSeek V4.1 Flash, GLM-5.3, Kimi, Qwen, MiniMax), add your OpenCode Go key in **API keys** or run `opencode acp` on a paired PC worker. Track your monthly allowance and ROI under **Learning -> Subscriptions**.
- **Local Ollama / `llama.cpp` / vLLM (`Settings -> Endpoints`):** Click a built-in preset such as **Ollama** (`http://127.0.0.1:11434/v1`), **llama.cpp** (`http://127.0.0.1:8080/v1`), or **vLLM** (`http://127.0.0.1:8000/v1`). Local endpoints require no API key and record `$0` direct cost.

---

## 3. 1-Click "Pair This PC" in Electron

If you are using the **Cake Desktop** app (`@cake/desktop`), you do not need to run CLI pairing commands manually:

1. Open the **Environments** screen (or **Workers**) in Cake Desktop.
2. Click **Pair this PC**.
3. The desktop app automatically reads a one-time pairing code from the Hub, exchanges Ed25519 keys over outbound `wss://`, pins the Hub's public key, and connects your embedded PC worker.

From the **Environments** permission matrix, you can immediately inspect and toggle `Read`, `Write`, `Shell`, `Browser (CDP)`, `Desktop (GUI)`, `Network`, and `MCP` permissions — and click **Revoke** at any time.

---

## 4. Connect Recommended MCP Presets

Cake supports both **remote HTTP MCP servers** (configured per user in **Settings -> MCP Servers**) and **worker-bridged localhost MCP servers** (like Ghosthands on `127.0.0.1`).

In **Settings -> Linked MCP Servers**, you can fill the connection form in one click using the **Recommended MCP** presets:

| Preset | Endpoint | Purpose |
| --- | --- | --- |
| **Companion Dash (`cake-dash`)** | Configured via `CAKE_DASH_MCP_URL` (e.g. `https://dash.tctcl.de/mcp`) | Brands, projects, commitments, and Compose deploys (`Personal Dash` or `Business Dash` depending on instance profile). |
| **Context7** | `https://mcp.context7.com/mcp` | Always up-to-date framework and library documentation. |
| **GitHub** | `https://api.githubcopilot.com/mcp/` | Repositories, pull requests, issues, and CI checks. |

Click **Use preset**, paste your bearer token if required by that MCP server, save, and run **Test** to verify tool discovery.

---

## 5. Run `/audit-projects` and `/verify`

Cake ships built-in slash workflows ready on day one:

- **`/audit-projects`** *(Day-1 workspace triage)*: Run this in **Plan** mode against a paired worker root. Cake scans repositories (`git status`, recent commits, `README.md`, manifests, `TODO`/`FIXME` markers), fans out cheap parallel subagent audits, persists priorities (`p0`–`p3`, `archive`, `delete`) and commitments with `cake_upsert_project`, and renders an interactive HTML **Project Triage & Commitments Board** artifact.
- **`/verify`** *(4-tier autonomous QA)*: Run this before shipping or deploying. Cake executes static checks and secret hygiene (Tier 1), unit/contract/Sacred-Zone invariant tests (Tier 2), live browser E2E checks via NOCA/Playwright at Desktop `1280×840` and Mobile `390×844` viewports (Tier 3), and parallel multi-persona subagent reviews plus an HTML **QA Scorecard** artifact (Tier 4).

---

## Next

- Explore the [5 screens and architecture](architecture.md)
- Review [Security & The 4 Sacred Zones](security.md) before enabling `Browser`, `Desktop`, or `Shell` permissions
