# Cake

Cake is an agent harness built on top of Pi, the coding agent by Earendil
(`pi-durable`, `pi-ai`, `pi-env`). It adds a web interface, workspaces that each
run in an isolated Docker container, and multiple agent profiles per workspace.
Each profile has its own model, thinking level, key, prompt and tool grants.

This pnpm + turbo monorepo contains a Node/TypeScript backend, a React frontend
and a long-running agent process, sharing TypeScript and lint configuration.

> **Status: early, and expected to change.** The repository contains build
> tooling, shared configuration and a working vertical slice: a person signs in,
> creates a workspace, an agent and the container it builds in, edits in a
> terminal attached to that container, grants the agent tools, prompts, skills
> and MCP servers, points it at an LLM provider, and chats with it through a
> pi-durable session in Postgres. Every route, schema and screen in it is
> expected to change, and the agent process is a workspace bootstrap, not a
> long-running agent yet. Which slices are which is in
> [docs/durable.md](docs/durable.md), [docs/auth.md](docs/auth.md),
> [docs/workspaces.md](docs/workspaces.md), [docs/terminals.md](docs/terminals.md)
> and [docs/providers.md](docs/providers.md). What each slice knowingly left out is
> tracked in [docs/deferred.md](docs/deferred.md).

## Requirements

- Node.js `26.13.1` (see `.node-version`)
- pnpm `12.16.1` (pinned via `packageManager` in `package.json`)

## Getting started

```bash
pnpm install      # installs all workspaces and the git hooks
pnpm dev          # runs the backend and frontend dev tasks through turbo
pnpm build        # builds every workspace
pnpm typecheck    # type-checks every workspace
pnpm lint         # lints every workspace
pnpm test         # runs the Vitest suites
```

Run a single app instead of what `pnpm dev` starts:

```bash
pnpm dev:agent
pnpm dev:backend
pnpm dev:frontend
```

The agent is not part of `pnpm dev`: it is a container entrypoint, not a host
process, and the container it starts is one the backend neither created nor knows
about. Start it with `pnpm dev:agent` when you want that box.

## Workspaces

| Path | Package name | Purpose |
| --- | --- | --- |
| `apps/agent` | `@cake-harness/agent` | Workspace development image and its bootstrap |
| `apps/backend` | `backend` | Fastify HTTP service: identity, workspaces, agents, environments, terminals, capabilities and providers over Postgres |
| `apps/frontend` | `frontend` | React + Vite web client: conversations, workspace settings, credentials and a container terminal |
| `packages/typescript-config` | `@cake-harness/typescript-config` | Shared `tsconfig` presets |
| `packages/oxlint-config` | `@cake-harness/oxlint-config` | Shared oxlint presets |
| `packages/vitest-config` | `@cake-harness/vitest-config` | Shared Vitest presets |

`pnpm-workspace.yaml` includes `apps/*` and `packages/*`; turbo orchestrates the
`build`, `dev`, `typecheck`, `lint` and `test` tasks defined in `turbo.json`.

The pages on tctcl.de/apps/cake come from `site/` (contract:
[tctcl.de project contract](https://github.com/Tctcl/tctcl.de/blob/main/docs/project-contract.md)).
It holds content only — Markdown, `project.json` and assets — and is not a pnpm
workspace; tctcl.de renders it.

## Root scripts

| Script | Command |
| --- | --- |
| `dev` | `turbo run dev --filter=backend --filter=frontend` |
| `dev:agent` | `turbo run dev --filter=@cake-harness/agent` |
| `dev:backend` | `turbo run dev --filter=backend` |
| `dev:frontend` | `turbo run dev --filter=frontend` |
| `build` | `turbo run build` |
| `typecheck` | `turbo run typecheck` |
| `lint` | `turbo run lint` |
| `test` | `turbo run test` |
| `prepare` | `husky` (runs on `pnpm install`, installs the commit-msg hook) |

## Repository layout

```text
.github/         CI workflows, issue and pull request templates, Dependabot
apps/            runnable applications (see each app's README)
packages/        shared configuration consumed by the apps
docs/            cross-cutting notes (architecture, data flow, decisions)
site/            the Cake pages published on tctcl.de
deploy/          the production Compose stack and the installer, plus the Coolify variant
```

## Shared configuration

Apps do not define TypeScript or lint settings inline; they extend the packages
in `packages/` so a change lands everywhere at once.

- `@cake-harness/typescript-config` provides `base.json`, `typescript.json`,
  `fastify.json` and `vite.json`.
- `@cake-harness/oxlint-config` provides `base.json` (Node/TypeScript) and `react.json`
  (adds React and browser environments).
- `@cake-harness/vitest-config` provides `base` (Node environment) and `react` (jsdom
  plus Testing Library setup).

## Testing

Vitest runs in every app; `pnpm test` executes all suites through turbo.

```bash
pnpm test                         # every workspace
pnpm --filter backend test        # one workspace
pnpm --filter frontend test:watch # watch mode
```

Tests are colocated with the code they cover (`src/**/*.test.ts[x]`) and import
`describe`, `it` and `expect` from `vitest` — globals are off. Node packages run
in the Node environment; `apps/frontend` runs in jsdom with Testing Library and
`@testing-library/jest-dom` matchers. There is no coverage provider installed
yet.

## Versioning and releases

The repository uses [Semantic Versioning](https://semver.org/) with a single
version for every workspace, and releases are automated so nobody has to
remember bumping a version or writing a changelog:

- Every change lands on `main` as a Conventional Commit (squash merge); the pull
  request title is validated in CI and commit messages are validated locally.
- [release-please](https://github.com/googleapis/release-please) keeps an open
  release pull request that bumps the version everywhere and writes
  `CHANGELOG.md` from those commits.
- Merging that pull request tags `vX.Y.Z` and publishes the GitHub Release.

There is no `dev` or `staging` branch: this is trunk-based, and stability is
carried by tags (and, later, by deployments), not by long-lived branches. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the full flow.

## Deployment

Two supported install paths, both a self-hosted Docker host:

- **Docker Compose** — `deploy/compose.yaml`, any host you control, everything set
  through environment variables, and the bundled Traefik optional behind a `proxy`
  profile. `deploy/install.sh` generates the secrets and starts it, if you want the
  convenience.
- **Coolify** — `deploy/coolify/compose.yaml`, added to a Coolify project as a Docker
  Compose resource from this repository, routed by Coolify's own proxy.

In both, the backend creates its workspace containers itself through a Docker socket
proxy, so both need the Docker socket — which is root on that host. Installs follow a
channel: `production` pins a release tag, and `staging` follows every push to `main`.

[docs/deployment.md](docs/deployment.md) is the contract: requirements, both install
paths step by step, every environment variable, upgrade and rollback, backups, and
the Docker access model with the warning it deserves.

## Getting help

- **Questions and ideas** — GitHub Discussions.
- **Bugs and feature requests** — the issue templates.
- **Security problems** — privately, per [SECURITY.md](SECURITY.md). Never a
  public issue.
- **Anything else** — open an issue and say so.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [AGENTS.md](AGENTS.md)
for the coding style, conventions and non-negotiables. All participation is
covered by the [Code of Conduct](CODE_OF_CONDUCT.md).

In short: branch from `main`, keep the change scoped to one workspace where
possible, write a Conventional Commit pull request title, run
`pnpm typecheck && pnpm lint && pnpm test && pnpm build` before opening it, and
update the relevant README when you add a script, workspace or environment
variable.

## License

MIT — see [LICENSE](LICENSE). Copyright 2026 Luke Hohlin (tctcl).
