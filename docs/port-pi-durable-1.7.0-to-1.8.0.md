# Porting pi-durable 1.7.0 → 1.8.0

Contract note for moving Cake's five `@earendil-works/*` dependencies from the
1.7.0 release line to 1.8.0, and `chord-postgres` from 0.1.1 to 0.2.0: what changed
underneath Cake, where Cake met it, and what the fix was. Kept per upgrade — the
same advice the Postgres comparison reached about `gscode1/pi-durable-postgres`'s
`docs/port-1.5.md`
([`docs/postgres-adapter.md`](./postgres-adapter.md), borrow #7), because the
contract moves faster than any consumer of it.

Related: [`docs/durable.md`](./durable.md) (why durable, what it owns),
[`docs/postgres-adapter.md`](./postgres-adapter.md) (the adapter these changes land
in), [`docs/port-pi-durable-1.6.0-to-1.7.0.md`](./port-pi-durable-1.6.0-to-1.7.0.md)
(the previous move), [`docs/deferred.md`](./deferred.md).

## What moved

| Package | Before | After |
| --- | --- | --- |
| `@earendil-works/pi-durable` | `1.7.0` | `1.8.0` |
| `@earendil-works/chord` | `1.7.0` | `1.8.0` |
| `@earendil-works/pi-ai` | `1.7.0` | `1.8.0` |
| `@earendil-works/pi-env` | `1.7.0` | `1.8.0` |
| `@earendil-works/pi-codemode` | `1.7.0` | `1.8.0` |
| `chord-postgres` | `0.1.1` | `0.2.0` |

All six stay exact pins, as the 1.6.0 → 1.7.0 move made them. `pi-schema` and
`pi-telemetry` arrive transitively at 1.8.0.

`apps/agent` carries no `@earendil-works/*` dependency — it is the workspace
bootstrap, not the harness — and the workspace image (`apps/agent/Dockerfile`)
installs no pi package either: the pi-env daemon is delivered into a running
container from the installed `@earendil-works/pi-env`'s own `bin/`. So the only
place outside `apps/backend/package.json` that names a pi version is the daemon's
version on disk, and that one had to move (see `FileSystem.flushDir` below).

`@earendil-works/pi-mcp` is not a dependency of Cake and was not part of this
upgrade.

## Where the release notes are

`pi-durable`, `chord` and `pi-env` ship `CHANGELOG.md` in the package. `pi-ai` and
`pi-codemode` do not; their notes live in the pi monorepo
(`raw.githubusercontent.com/earendil-works/pi/v1.8.0/packages/{ai,codemode}/CHANGELOG.md`).
`gh release view v1.8.0 --repo earendil-works/pi` is the coding agent's notes and
does not mention storage. When the notes are thin, diff the declarations:

```bash
curl -fsSLO https://registry.npmjs.org/@earendil-works/chord/-/chord-1.7.0.tgz
tar xzf chord-1.7.0.tgz
diff -r package/dist/context apps/backend/node_modules/@earendil-works/chord/dist/context
```

That is how the list below was checked against the code rather than trusted.

## Breaking changes in pi-durable 1.8.0

Two, and `pnpm typecheck` passes on both — which is why the gates alone do not settle
this upgrade.

### `FileSystem` has a required `flushDir(path, context)`

A directory's list of names now has to be flushed to disk, so a file created or
renamed into it survives a power loss; `flushFile` covers only a file's content.
`chord`'s `SyncFileSystem` gained the same member. On POSIX it is an
`O_DIRECTORY` open plus `fsync`; on Windows a write-access handle plus
`FlushFileBuffers`; a path that is no directory fails `not_directory`.

Cake implements no `FileSystem`: its filesystem is `RemoteExecutionEnv` from
pi-env, which implements the member over a new daemon operation, `fsyncdir`. That
is where the upgrade stopped being free. The daemon is not a library — it is a
binary `environments/daemon-installer.ts` uploads into a container at a path that
carries a version, `/home/dev/.local/share/cake/pi-env-<PI_ENV_VERSION>`. With the
constant left at `1.6.0`, a container that already had that path kept its old
daemon, whose `hello` does not list the `fsyncdir` feature, and
`RemoteExecutionEnv.flushDir` answers `not_supported` — *"The pi-env daemon does
not flush directories; update it"*:

```ts
// node_modules/@earendil-works/pi-env/dist/remote-env.js
if (!(await this.connection.info(context.abortSignal)).features?.includes("fsyncdir")) {
  throw new FileError("not_supported", "The pi-env daemon does not flush directories; update it", resolved);
}
```

So `PI_ENV_VERSION` moves to `1.8.0` and every workspace gets a container-local
1.8 daemon on its next tool call. Nothing in Cake calls `flushDir` today — the only
in-tree caller of it is durable's `JsonlStorage` with `fsync: true`, and Cake runs
the Postgres store — so the pin keeps the client and the daemon on one release
rather than fixing a visible failure. A client that asks a daemon for a feature it
does not have is the failure mode worth paying a re-upload for.

### Indexed strings are plain text, with a migration at every open

Task kinds, submission request ids, document kinds and document keys used to be
stored as JSON string literals; hand-written SQL said `kind = '"pi.tool"'`, and it
now says `kind = 'pi.tool'`. `SqliteStorage` migrates with schema version 3.
`StoreStorage` — the storage `chord-postgres/pi-durable` wraps — moves its `tasks`
and `submissions` tables to version 2 through chord's `evolveTable` machinery, and
at **every** open runs a candidate rewrite of the document addresses older versions
encoded in `chord_documents`: a `SELECT … WHERE namespace GLOB 'conversation:*' AND
kind GLOB '"*'` to decide, then an `UPDATE chord_documents SET kind, key`. No
commit, so a restoration, an import or a synced copy all migrate their own rows.

Upstream also tightened the inputs that reach those columns, because a JSON literal
could not hold a lone surrogate and a text column can: `defineTask`, `defineDoc` and
`defineDocFamily` refuse a kind with a lone surrogate or NUL; a document key's lone
surrogates become U+FFFD, and an empty key or one with NUL is refused; a request id
that is empty or has a lone surrogate or NUL is refused by `Tx.createSubmission()`
and `Tx.submissionByRequest()`. A stored value the migration cannot convert is
refused rather than changed.

**None of that code is Cake's.** Cake's kinds are plain ASCII — `cake-delegation`,
`cake-tool-approval`, `cake-ask-user-answer`, `cake.approved-tools` and the background
job and snapshot tasks in `capabilities/`, `approvals/`, `jobs/` and `snapshots/` — so no
refusal can fire on a Cake declaration or request id. The
migrating SQL is `chord-postgres`'s to translate, and 0.2.0 is that translation:
five new dialect rules — unary `+` on a bound value dropped (`LIMIT +?`,
`+"kind" = ?`; Postgres has unary plus for numbers only), the paged read's list CTE
as `jsonb_array_elements_text(?::jsonb)`, each list read cast to its column's kind,
the cached read-back as `jsonb_array_elements(?::jsonb) WITH ORDINALITY` with
`j.key` read from the ordinality, and `GLOB` → `LIKE`. `Storage`'s own declaration
did not move: the only change in `dist/types.d.ts` between the two tarballs is a
doc comment saying implementations may keep those strings as plain text.

The test for this is not a unit test: it is that the store opens at all, which the
conformance suite does once per case against a real server.

## Everything else in the five packages

- **`chord` 1.8.0** — a long breaking list: `defineState` → `defineDocument` and
  `self.state` → `self.document`; `TranslationIndex.own` and
  `FacetHost.principalKey`; `FollowAttachment.detach` called unbound; a route's
  `resolve` that finishes while its address is suspended now refuses its link (new
  `refused()` result); a plain state member may not read a list or a followed
  member (`listOf`, `whileFollowed`); link protocol 3 → 4 with `ticks` replacing
  `grantable`/`flags` in remote contracts; `webSurface`/`tuiSurface` take a context;
  `WebScripts`/`TuiScripts` version 2; `PluginsState.base` is a list of files;
  `SyncFileSystem.flushDir`; `FileSystemSyncRemote` no longer creates its root.
  **Cake imports `chord/context` and `chord/json` only**, and both directories are
  byte-identical between the 1.7.0 and 1.8.0 tarballs (`diff -r` reports nothing for
  either). `chord/delta` gained `opAt`, a pure addition, and Cake does not import
  `/delta` at all any more. If Cake ever serves a remote contract, opens a `chord`
  store or renders a `chord` surface, this section becomes a real checklist.
- **`pi-ai` 1.8.0** — one breaking change: OpenRouter's chat-completions image API
  is renamed `openrouter-images` → `openrouter-chat-images`, and `openrouter-images`
  now means OpenRouter's `POST /images`. Cake names no `api` id anywhere: the
  provider catalogue is read from the installed package
  (`src/providers/catalog.ts` over `builtinProviders`), so there is nothing to
  rename. The rest is additive (`sessionId` on `ClassifierOptions` and
  `ImagesOptions`, new `opencode-go`/`opencode`/Baseten decision models) or fixes
  that reach users through the retry and compaction Cake already runs:
  `MALFORMED_RESPONSE` from Google now retries, Amazon Bedrock's `Too many tokens`
  and `upstream_error: upstream SSE stream failed` now retry, OpenCode Go's 48 MiB
  body limit is detected as context overflow instead of retried forever, Codex
  WebSocket sessions keep their continuation as the output limit shrinks, thinking
  signatures from Claude via OpenRouter/Bifrost survive replay, Gemini's URL-safe
  base64 thought signatures survive replay, DeepSeek gets its prompt updates in the
  right form, and Groq stops rejecting optional tool arguments.
- **`pi-env` 1.8.0** — additions: `RemoteExecutionEnv.flushDir` and the daemon's
  `fsyncdir`; `pi-env agent`, the daemon as a Radius relay host; `Connection`'s
  `transport` option (any byte stream instead of a command); `runDaemon`. One fix
  that matters on a Windows host: the daemon passes a Git Bash command in
  `PI_BASH_COMMAND` instead of on the `bash.exe` command line, which the Cygwin
  runtime truncates past ~8 KB. Cake uses `Connection`, `RemoteExecutionEnv`,
  `isConnectionLost` and `packagedDaemon`; only the new `flushDir` member arrives,
  and the daemon pin above is what makes it answerable.
- **`pi-codemode` 1.8.0** — one fix: a codemode script that declares its own
  `const tools` or `console` no longer fails with `SyntaxError: invalid redefinition
  of parameter name`. No API change; Cake constructs `CodemodeSandbox` and nothing
  else.
- **`pi-durable` 1.8.0, fixed without a Cake change** — `Harness.observeConversation()`
  and `observeTaskGraph()` no longer keep each observer's first revision for the
  observer's life (Cake observes commits, not conversation views, so it never had
  this one); codemode warns the model when a schema-less tool's result was truncated
  instead of silently answering from the clipped text (Cake runs the codemode
  extension, so a script whose tool result was clipped now says so);
  `NodeExecutionEnv` gained the same Windows Git Bash command transport (Cake uses it
  in tests and runs `RemoteExecutionEnv` in production).
- **`chord-postgres` 0.2.0** — a breaking dependency move, not an API change: its
  peer range is `~1.8.0`, so chord-postgres 0.2 needs chord and pi-durable 1.8 and
  1.7 is no longer in its tested range. The five dialect rules the upgrading store
  needs are the release. Cake's call is the same three arguments it always passed:
  `postgresStorage({ connection, schema, owner }, CONTEXT)`.

## Supply chain: why the exclusions moved too

This repository sets no `minimumReleaseAge` of its own; pnpm 12's default
supply-chain policy is what applies, and 1.8.0 was published the day before. So
`pnpm add` did two things on its own: it appended one entry per
`@earendil-works/*@1.8.0` package to `pnpm-workspace.yaml`'s
`minimumReleaseAgeExclude` — seven of them, including the transitive `pi-schema`
and `pi-telemetry`, because a release's transitive packages land with it — and it
widened the existing `chord-postgres@0.1.1` entry to
`chord-postgres@0.1.1 || 0.2.0`. Both were left exactly as pnpm wrote them rather
than hand-written, which is the same way the `chord-postgres@0.1.1` entry arrived.

## Verification

`apps/backend/src/storage/postgres/chord-postgres.test.ts` registers pi-durable's
own suite (`registerStorageConformance` from `@earendil-works/pi-durable/testing`)
against `postgresStorage`, one Postgres schema per case, skipped without
`DATABASE_URL`. On 1.8.0 it reports **33 tests**: 32 conformance cases plus Cake's
placement case. Upstream dropped one case in this release ("keeps indexed string
identities lossless", because a lone surrogate is refused now) and added none, so
the count barely moves and says little on its own; what does is that every case opens
the store, and every open runs the migration.

The whole upgrade, against `DATABASE_URL=postgres://…`:

```bash
pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm build
pnpm --filter frontend test              # 369
pnpm --filter @cake-harness/agent test   # 47
DATABASE_URL=… pnpm --filter backend test --maxWorkers=2   # 1294 in 144 files
```

## Checklist for the next upgrade

1. `pnpm view @earendil-works/<pkg> versions` for all five and `chord-postgres`;
   move them together, with `pnpm add -E`, never by editing the lockfile.
2. Read the changelog of every release between the installed and the new version.
   For `pi-ai` and `pi-codemode`, fetch the monorepo changelog at the version tag or
   diff `dist/*.d.ts`; for the ones that matter, diff the whole `dist` of the two
   tarballs (`diff -r`) — that is what proved `chord/context` untouched here.
3. `pnpm typecheck` finds the declaration changes; it cannot find a daemon that is
   too old. `grep -rn "PI_ENV_VERSION\|pi-env-1\." apps/backend/src` after any
   pi-env move: the daemon on disk is versioned by that constant, and a new
   `ExecutionEnv` feature reads as `not_supported` until it moves.
4. Run the conformance suite against the new version before touching anything else.
   A `Storage`-shaped break shows up as a wall of failing cases, not one, and the
   store's own migration runs on every case's open.
5. Re-read `apps/backend/package.json` for a second pin of the same package
   (`chord-postgres` is of pi-durable's era, not pi's, and moves on its own).
6. Write the next note: what changed, where Cake met it, what the fix was.
