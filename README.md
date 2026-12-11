# Cake

Cake is a self-hosted web interface for coding agents built on [Pi](https://pi.dev): every
environment is its own Docker container, every project is one folder inside one, and every
agent profile has its own model, key, prompt and tool grants.

<!-- screenshot pending (./docs/screenshots/landing-chat.png): A Cake conversation mid-turn in a container-backed project, with the todo panel open -->


> **Status: pre-1.0.** Routes, schemas and screens still move between minor releases. Follow a
> released tag rather than `main` when you need something that holds still.

## What it does

- A chat over a durable Pi conversation: thinking, every tool call with its result, the
  context rows the model was given, and compaction lines. A run can be stopped, or steered
  with a message while it is working.
- An environment is a Docker container, and a project is one folder inside it. `read`, `write`,
  `edit`, `bash`, `grep`, `find`, `ls`
  and `git` run inside it through a pi-env daemon, and no port is published per tool. The
  same container has a browser terminal and an SSH port for VS Code Remote-SSH.
- Web search and page fetch. `web_search` queries Brave's Search API or a self-hosted
  SearXNG instance, whichever is chosen in Settings, and answers a title, a URL and a snippet
  per result; `web_fetch` reads a page you already know.
- As many agent profiles as the work needs: model, provider key, thinking
  level, system prompt append, instructions, and either every tool or an explicit grant.
  **Build** (everything), **Plan** (read-only) and the **Explore** sub agent are global: seeded
  once, visible in every project, with their grants resolved against the project a
  conversation runs in. A project can also own profiles, skills and MCP servers, and hide
  shared ones.
- An approval policy on top of the grants: allow, ask or deny per tool, plus shell
  patterns for the shapes that destroy work — `rm -rf`, `git push`, a download piped
  into a shell — and a rule for writes outside the tree. "Ask" holds the call
  durably, so a restart does not lose it; the chat card answers it once, for the
  conversation, or refuses it with a reason the model reads. Every decision is
  recorded in the transcript, and one switch per conversation (**Ask** / **YOLO**) skips the
  prompts without widening a grant ([`docs/approvals.md`](./docs/approvals.md)).
- Sub agents that an agent delegates to with one call. Calls in the same round run in
  parallel, and `mode: "verify"` gives the child only tools that can look: no write, no
  edit, no shell, no snapshot restore. A child can run in a fresh git worktree.
- A todo list per conversation. The agent writes it with `todo_update`, and the only way to
  `done` is `todo_complete`, which runs the item's checks in the environment's container: exit
  code, output contains, or regex, with a timeout up to ten minutes. An item can be assigned to a
  sub agent and then follows it — in progress while the child runs, blocked with its reason if it
  fails — so several items move at once. The **Todos** panel shows each item's assignee with the
  child's live status and elapsed time, its start and finish, every check with its output, and the
  outcome note the completion leaves.
- A snapshot after every turn that changed files. A shadow git store in the container takes a
  commit each time; the whole tree or single paths go back from the `snapshots` tool or from
  **Conversation info → Snapshots**. A restore stores an undo point first.
- Triggers, for work that arrives without a person: a webhook with its own secret, a cron
  schedule, or a GitHub release poll. A fire opens a conversation or appends to one, as the
  agent the trigger names, and the **Triggers** tab shows the list, the editor and the run
  history. Agents can build triggers themselves with `trigger_create`, behind the approval
  policy ([`docs/triggers.md`](./docs/triggers.md)).
- Conversations live in Postgres through pi-durable. Reload, restart the stack, reopen the
  tab: transcript, an open `ask_user` question, the pinned state block and the todo list are
  still there. A run a restart interrupted is picked up again when the backend comes back, and a
  conversation that cannot move on says why above the composer instead of looking stuck.
- Long shell commands can become a background job. `bash` answers with a job id at once, the
  command keeps running, and its output arrives in the chat when it finishes.
- Provider keys are checked against the provider, encrypted before they are stored, and never
  read back. Deployment secrets live in CipherGate. Cake is single-user: one owner account, a
  password, and an optional TOTP second factor, with no roles to configure.
- Skills and MCP servers reach runs. A granted skill's name and one line ride in the turn's
  reminder and its instructions load on demand through the `skill` tool; a granted MCP server's
  tools appear as `mcp__<server>__<tool>`, called from the backend for an endpoint and run inside
  the environment's container for a command.
- Share links, for one conversation or one artifact, with a link that needs no account and
  shows exactly the parts the person chose — messages always, tool calls, sub agents and files
  by choice. A pasted link previews as a card in chat clients, because the Open Graph tags are
  in the HTML the page answers with ([`docs/sharing.md`](./docs/sharing.md)).

## Try it

A Linux server on `amd64` with Docker 27+, Docker Compose v2, 2 vCPU, 4 GB RAM, 20 GB disk
and a hostname that resolves to it. Then:

```bash
curl -fsSL https://github.com/Tctcl/cake-harness/releases/latest/download/install.sh -o install.sh
less install.sh                                   # the next line runs it as root; read it first
sudo bash install.sh --with-proxy --domain chat.example.com --acme-email you@example.com
sudo cat /var/lib/cake-harness/first-run-credentials   # the owner password, then delete the file
```

The installer writes `.env` with generated secrets, starts the stack (app, Postgres,
CipherGate secrets store, Docker socket proxy, and Traefik with a Let's Encrypt certificate
when `--with-proxy` is given), and creates the owner account. `bash install.sh --help` lists
every flag and `--dry-run` prints the changes without making them.

The second path is a **Coolify** server: add `deploy/coolify/compose.yaml` as a Docker Compose
resource, point a domain at it, let Coolify's proxy terminate TLS.

Both paths give Cake the Docker socket, and that is root on the host. The proxy narrows the
API surface; it is not an isolation boundary. Run Cake on a machine you are willing to lose,
or not at all. [docs/deployment.md](./docs/deployment.md) is the contract: requirements, both
install paths step by step, every environment variable, upgrades, rollback, backups and the
security model.

## How it fits together

```text
browser ──── HTTP/WS ────► Cake app (Fastify serving the API and the React SPA, one origin)
                             ├── Postgres: pi-durable conversations, todos, Cake's tables
                             ├── CipherGate: environment secrets, on an internal network
                             └── socket proxy ──► environment containers (one per environment)
                                                   └── pi-env daemon: file/shell tools, terminals
```

The harness and the conversation live in the app; the container is where work happens. Tools
are handed to the container's daemon, so stopping or restarting a container does not touch the
transcript. Environment containers join one network with the app and nothing else: no database,
no secrets store, no Docker socket.

## Work on it

Requirements are pinned: Node.js `26.15.0` (`.node-version`) and pnpm `12.29.0` (the
`packageManager` field).

```bash
corepack enable
pnpm install      # installs every workspace and the git hooks
pnpm dev          # backend and frontend, through turbo
pnpm typecheck && pnpm lint && pnpm test:changed   # before a commit; CI runs the full gates
```

| Path | What it is |
| --- | --- |
| `apps/backend` | Fastify service: auth, projects, agents, environments, terminals, providers, chat, tools |
| `apps/frontend` | React + Vite client: chat, project pages, settings, credentials, terminal |
| `apps/agent` | Environment image and its bootstrap (not part of `pnpm dev`) |
| `packages/*` | Shared TypeScript, oxlint and Vitest presets |
| `deploy/` | The Compose stack, the Coolify variant, the installer |
| `docs/` | Deployment, architecture notes, use cases, screenshot plan |
| `site/` | The pages published on tctcl.de/apps/cake |

`pnpm typecheck && pnpm lint && pnpm test:changed` has to pass before a commit and the full
gates (`pnpm test`, `pnpm build`) in CI before a merge;
[CONTRIBUTING.md](./CONTRIBUTING.md) describes the workflow and
[AGENTS.md](./AGENTS.md) the conventions. [docs/use-cases.md](./docs/use-cases.md) walks
through what a person actually does in the UI, and what would prove each flow works.

## Help

Questions and ideas go to GitHub Discussions, bugs and feature requests to the issue
templates, security problems privately per [SECURITY.md](./SECURITY.md) and never into a
public issue.

## License

MIT — see [LICENSE](./LICENSE). Copyright 2026 Luke Hohlin (tctcl).
