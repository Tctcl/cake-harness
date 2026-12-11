# AGENTS.md

Instructions for anyone — human or AI agent — working in this repository.

This file describes how the codebase is expected to be built, not what has been
built. Most of it is currently aspirational for a project whose shape is still
moving; treat it as the constraint set that new code must satisfy from day one, so
conventions do not have to be retrofitted later.

## The project

Cake is an agent harness built on top of Pi, the coding agent by Earendil
(`pi-durable`, `pi-ai`, `pi-env`). It adds a web interface, environments that each
run in an isolated Docker container, projects that each name one folder inside an
environment, and multiple agent profiles. Each profile has its own model, thinking
level, key, prompt and tool grants.

This pnpm + turbo monorepo contains a Node/TypeScript backend, a React frontend
and a long-running agent process, plus shared TypeScript and lint configuration.
It is MIT licensed and intended to be developed in public.

**Current state:** early, and every API here is expected to change. `apps/agent`
holds the environment development image and its bootstrap
(`docs/remote-development.md`). `apps/backend` serves the slice: sign-in to a
single-user install (`docs/auth.md`), projects and the agents, skills and MCP
servers they own or hide (`docs/projects.md`, `docs/agents.md`), the environments
those projects run in and the files of one (`docs/files.md`), terminals attached to
one (`docs/terminals.md`), the MCP catalog (`docs/mcp.md`), the LLM provider
accounts and the one routed model list (`docs/providers.md`), snapshots
(`docs/snapshots.md`) and the durable chat (`docs/durable.md`).
`apps/frontend` renders the chat, the project pages, the settings and the terminal
over those routes. `deploy/` holds the two documented stacks — `compose.yaml` for a
Docker host, `coolify/compose.yaml` for a Coolify resource — and the installer
(`docs/deployment.md`). The root `Dockerfile` builds the product image — Fastify
serving the compiled SPA — and `.github/workflows/images.yml` publishes it on two
channels, `latest` from a release tag and `staging` from every push to `main`. Do
not describe these as features anywhere, and do not assume an API here is stable.

## Non-negotiables

1. **Never commit secrets.** `.env*` files, API keys, tokens and connection
   strings stay out of Git. `.pi/agent/` is machine-local state (it holds
   credentials) and is ignored — never un-ignore it.
2. **Never hand-edit `pnpm-lock.yaml`.** Add or remove dependencies with `pnpm`
   and let the lockfile regenerate.
3. **Never weaken `strict`.** No `as any`, no `@ts-ignore`, no `@ts-expect-error`
   without a comment explaining the upstream bug that forces it. No
   `// oxlint-disable` without the same.
4. **No new dependency for something the standard library or an installed
   dependency already does.** Dependencies are a maintenance contract; a helper
   function is usually cheaper.
5. **Configuration is shared, not per-app.** TypeScript comes from
   `@cake-harness/typescript-config`, lint from `@cake-harness/oxlint-config`, tests from
   `@cake-harness/vitest-config`. An app's
   `tsconfig.json` / `.oxlintrc.json` should stay a few lines of `extends`
   plus genuinely app-specific options.
6. **Locally, `pnpm typecheck && pnpm lint && pnpm test:changed` must pass before
   any commit;** `test:changed` runs only the test files that depend on what
   differs from `origin/main`. The full `pnpm typecheck && pnpm lint && pnpm test
   && pnpm build` is the required `gates` check (`.github/workflows/gates.yml`) on
   every pull request, and nothing merges without it. Run the full suite locally
   when a change is broad (shared config, storage schema, test helpers). There is
   no other automated gate (no SAST, no secret scanning, no coverage threshold).

## Repository map

```text
apps/agent        @cake-harness/agent        Node ESM process, emits dist/ via tsc
apps/backend      backend            Fastify service, tsx in dev, tsc build
apps/frontend     frontend           React 19 + Vite 8, vite build
packages/typescript-config           shared tsconfig presets (JSON only)
packages/oxlint-config               shared oxlint presets (JSON only)
packages/vitest-config               shared Vitest presets (base + react)
deploy/                              the Compose stack, the Coolify variant and the installer
docs/                                cross-cutting notes (architecture, ADRs)
site/                                project pages published on tctcl.de (see below)
Dockerfile                           product image: Fastify + the compiled SPA
.github/workflows/                   gates, commits (PR title), release, images, bundle
.github/ISSUE_TEMPLATE/, PULL_REQUEST_TEMPLATE.md, dependabot.yml
renovate.json                        npm/pnpm update PRs (Dependabot cannot run Node 26)
CONTRIBUTING.md                      workflow, commit convention, releases
CODE_OF_CONDUCT.md                   Contributor Covenant 3.0
SECURITY.md                          private vulnerability reporting
release-please-config.json           version bumps + changelog automation
.release-please-manifest.json        last released version per package
commitlint.config.mjs                local Conventional Commit validation
```

The pages on tctcl.de/apps/cake come from `site/` (contract:
https://github.com/Tctcl/tctcl.de/blob/main/docs/project-contract.md). `site/` is
content only: Markdown, `project.json`, and assets. tctcl.de owns the layout,
styling and build; do not add Astro files, CSS or build tooling here, and keep
links between those pages relative (`./install/`) because the project is mounted
under `/apps/cake/`.

Runtime: Node `26.15.0`, pnpm `12.29.0`. Both are pinned; do not bump one without
the other.

## Commands

```bash
pnpm install                       # after any package.json change
pnpm dev                           # backend + frontend (turbo, persistent); not the agent
pnpm dev:backend                   # one app
pnpm build
pnpm typecheck
pnpm lint
pnpm test                          # vitest run in every app (the full suite, what CI runs)
pnpm test:changed                  # only the tests affected by changes since origin/main
pnpm --filter <pkg> <script>       # single workspace
```

Nothing else is a gate. `pnpm dev` and `test:watch` never exit — never run them
in CI or in a verification step.

## TypeScript style

- ESM only. `"type": "module"`, `verbatimModuleSyntax` is on: use
  `import type { Foo } from '...'` for type-only imports.
- Import with the Node protocol for builtins: `node:fs`, `node:path`.
- Prefer `const`; `let` only for genuine reassignment; `var` is linted out.
- `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are
  enabled in the shared configs. Write code that survives them — index access
  is `T | undefined`, optional properties cannot be set to `undefined`
  explicitly.
- No non-null assertions (`!`) to silence the compiler. Narrow properly.
- Prefer `unknown` over `any` at boundaries, then validate and narrow.
- Type inference wins where it is obvious (`const count = 0`), explicit types win
  at module boundaries (exported function signatures, public types).
- One concept per file. File names are kebab-case except React components
  (`App.tsx`), and match the primary export.
- Named exports only, except where a tool demands a default (`vite.config.ts`,
  app entry points that frameworks expect).

## Code philosophy

- **Smallest change that solves the problem.** Do not refactor adjacent code
  while fixing a bug, and do not add abstractions in anticipation of needs that
  do not exist yet. A second use case earns the abstraction; the first does not.
- **Explicit over clever.** Readable failure beats clever success. If a line
  needs a comment to be understood, either rewrite it or write the comment.
- **Fail loudly at the edges, trust inside.** Validate input where it enters the
  process (HTTP handler, CLI argument, env var). Internal functions may assume
  validated data because the types say so.
- **Errors are part of the API.** Never swallow an error with an empty `catch`.
  If a failure is expected, handle it and record why; if it is not, let it
  propagate.
- **No speculative configurability.** Hardcode until there is a second caller.
  When configuration arrives, read it once at startup and validate it.
- **Comments explain why, not what.** `// Retry once: the provider drops the
  first connection after idle` is useful. `// increment i` is noise.
- **Dead code is deleted, not commented out.** Git remembers.
- **Docs move with code.** Adding a script, workspace or env var means updating
  the matching README in the same change.

## Backend rules (`apps/backend`)

- Route registration lives in `src/server.ts` behind `buildServer()`;
  `src/index.ts` only reads configuration and calls `listen()`. Anything that
  binds a port stays out of the importable module so tests can inject requests.
- Fastify plugins and route modules over a single growing `server.ts`.
- Route handlers return typed payloads; schema validation is preferred to
  manual casting once routes carry input.
- Never read `process.env` scattered through the code — `src/config.ts` is the
  only module that reads it, and it validates and narrows the whole environment
  with zod at startup.
- Errors that may cross the HTTP boundary are `AppError` instances carrying a
  `statusCode` and a stable `code`; the error handler in `src/error-handler.ts`
  maps them, plus Fastify validation failures, to the `{ error: { code,
  message } }` response shape.
- Host and port come from `HOST` and `PORT` (defaults `127.0.0.1:8080`).

## Frontend rules (`apps/frontend`)

- Function components with hooks only. No class components.
- Keep state as local as possible; lift only when two siblings genuinely share it.
- `App.tsx` is a placeholder — replace it rather than extending it.
- CSS lives next to the component it styles, or globally in `src/index.css`.
  No new styling framework without an explicit decision recorded in `docs/`.
- Import assets so Vite fingerprints them; nothing goes into `public/` unless it
  must keep a stable path.

## Agent process rules (`apps/agent`)

- It is a long-running process: never block the event loop with synchronous
  work that can grow with input.
- Log through one logger, not bare `console.log`, as soon as it does real work.
- Treat every external call as failing: timeouts, retries, backoff.

## Git and commits

- Conventional Commits: `feat(backend): add health endpoint`,
  `fix(frontend): correct counter reset`, `docs: describe the agent lifecycle`,
  `chore: bump turbo`. Scope is the workspace, not the file.
- One logical change per commit. Formatting churn does not ride along with a
  behavioural change.
- Never commit build output (`dist/`, `.turbo/`), `node_modules/` or
  `*.tsbuildinfo`; they are ignored — keep them ignored.
- Do not rewrite published history or force-push shared branches.

## Branches and releases

- Trunk-based: `main` is the only long-lived branch. Short-lived branches are
  prefixed `feat/`, `fix/`, `docs/`, `chore/`, `refactor/`, and `batch/` for a pull
  request that carries several finished changes at once.
- Pull requests are merged by **rebase**, so every commit lands on `main` as it was
  written and release-please sees each change. That is why every commit must be a
  valid Conventional Commit on its own, and why a batch keeps each change in its own
  commits instead of squashing them together.
- A batch branch merges its changes in one place: conflicts (migration order, shared
  files) are resolved there once, and the full gates run once for the batch. A change
  that breaks the batch is taken out and goes into the next one.
- There is no `dev` or `staging` branch. Do not create one without an explicit
  decision recorded in `docs/`.
- Never bump a version or hand-write a changelog entry. `release-please` derives
  both from the commits: `CHANGELOG.md`, every `package.json` version and the
  `vX.Y.Z` tag are maintained by `.github/workflows/release.yml`.
- One version for the whole repository. A version bump that touches only some
  workspaces is a bug in the automation, not a manual fix.
- Before `1.0.0`, a breaking change bumps the minor version
  (`bump-minor-pre-major`). Do not tag `1.0.0` without an explicit decision.

## Working with AI agents

- Read the file before editing it. Do not guess at contents.
- Say what changed and what you verified. "It should work" is not verification.
- Report problems you find but were not asked to fix, then stop. Do not expand
  scope.
- Ask before adding a dependency, a new workspace, a test framework, or a
  linter/formatter.
- Never commit, push or deploy without being asked.

## Testing

Vitest is installed in every app and runs through `@cake-harness/vitest-config`.
The Postgres-backed suites in `apps/backend` skip themselves without `DATABASE_URL`;
the `gates` workflow runs a `postgres:18-alpine` service so they always run in CI.
Locally, point `DATABASE_URL` at a disposable database to run them.

A backend run migrates Postgres once, not once per case. The backend's Vitest global
setup (`apps/backend/src/test/postgres/setup.ts`) migrates one template database and
copies it a few times, because a copy holds its template while it runs, and every case
then copies one of those with `CREATE DATABASE … TEMPLATE`, which is milliseconds. A
new Postgres suite takes its database from the helper instead of building one:

```ts
import { withTestDatabase } from '../test/postgres/database.js'

await withTestDatabase(async ({ database, url }) => {
  // `database.pool` and `database.schema`: a migrated database of this case alone.
})
```

The helper closes the pool and schedules the database's drop; it does not wait for it,
because `DROP DATABASE` forces a checkpoint of the whole server and that wait would
count against the case. The drops run behind the worker's tests and the run's teardown
sweeps whatever a worker exited before it finished. Templates and copies are named
`cake_t_<pid>_<startedAt>_…`, so teardown drops what this run made and the next run
sweeps what a dead run left behind once it is an hour old. The role in `DATABASE_URL`
must be allowed to create databases; nothing is written to that database itself.
Suites that exist to test the migrations build their own schema the way they need.

- Colocate tests: `src/**/*.test.ts` (Node packages) or `src/**/*.test.tsx`
  (React). No `__tests__` directories, and no separate `test/` trees except two:
  `apps/frontend/src/test/setup.ts` (Testing Library cleanup) and
  `apps/backend/src/test/postgres/` (the Postgres harness those suites share).
- Globals are off. Import `describe`, `it`, `expect`, `vi` from `vitest`.
- `apps/backend`: exercise routes with `server.inject()`, never by opening a
  port. Close the instance in `finally`.
- `apps/frontend`: Testing Library only, query by role/text, no snapshot tests
  of the starter screen. Cleanup is handled in `src/test/setup.ts`.
- Unit tests for pure logic, integration tests for routes and components. Do not
  mock the module under test.
- Build and typecheck use different configs: `tsconfig.json` excludes test files
  from `dist/`, `tsconfig.test.json` type-checks them (`pnpm typecheck`).
- No coverage provider is installed. Do not claim coverage numbers, and do not
  add `@vitest/coverage-v8` without deciding on a threshold first.
- A new app must add `test` and `test:watch` scripts plus a `vitest.config.ts`
  that extends the shared preset.

## License and contributions

MIT (see `LICENSE`). Copyright 2026 Luke Hohlin (tctcl). By contributing, you
agree your contribution is licensed under the same terms.
