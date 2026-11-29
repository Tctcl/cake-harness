# Porting pi-durable 1.6.0 → 1.7.0

Contract note for moving Cake's five `@earendil-works/*` dependencies from the
1.6.0 release line to 1.7.0: what changed underneath Cake, where Cake met it, and
what the fix was. Kept per upgrade — the same advice the Postgres comparison
reached about `gscode1/pi-durable-postgres`'s `docs/port-1.5.md`
([`docs/postgres-adapter.md`](./postgres-adapter.md), borrow #7), because the
contract moves faster than any consumer of it.

Related: [`docs/durable.md`](./durable.md) (why durable, what it owns),
[`docs/postgres-adapter.md`](./postgres-adapter.md) (the `Storage` implementation
these changes land in), [`docs/deferred.md`](./deferred.md).

## What moved

| Package | Before | After |
| --- | --- | --- |
| `@earendil-works/pi-durable` | `^1.6.0` → 1.6.0 | `1.7.0` |
| `@earendil-works/chord` | `^1.6.0` → 1.6.0 | `1.7.0` |
| `@earendil-works/pi-ai` | `^1.6.0` → 1.6.0 | `1.7.0` |
| `@earendil-works/pi-env` | `1.6.0` | `1.7.0` |
| `@earendil-works/pi-codemode` | `1.6.0` | `1.7.0` |

All five now carry an exact version rather than three carets and two pins. The
carets already resolved to 1.7.0 in a fresh install while the lockfile held
1.6.0, so `pnpm install` could move the contract without a diff — the drift the
Postgres note warned about in §7. Pinning all five to one release line makes the
next upgrade a deliberate commit. `pi-schema` and `pi-telemetry` arrive
transitively at 1.7.0 as well.

`@earendil-works/pi-mcp` is not a dependency of Cake and was not part of this
upgrade.

## Where the release notes are

`pi-durable`, `chord` and `pi-env` ship `CHANGELOG.md` in the package. `pi-ai` and
`pi-codemode` do not; their notes live in the pi monorepo
(`raw.githubusercontent.com/earendil-works/pi/main/packages/{ai,codemode}/CHANGELOG.md`).
When the notes are thin, diff the declarations:

```bash
npm pack @earendil-works/pi-durable@1.6.0 && tar xzf earendil-works-pi-durable-1.6.0.tgz
diff -u package/dist/types.d.ts apps/backend/node_modules/@earendil-works/pi-durable/dist/types.d.ts
```

That is how the list below was checked against the code rather than trusted.

**1.7.0 carries no contract change.** `pi-durable`'s `## [1.7.0]` section has no
entries in the shipped changelog *and* in the monorepo; `pi-codemode`'s is empty
too and its `dist/` is byte-identical; `pi-env` and `chord` 1.7.0 are fixes and
additions. So every breaking change in this upgrade came from **1.6.1**.
Confirmed by diffing the 1.6.0 tarballs against 1.7.0: the only changed
`Storage`-facing declaration is `CommitResult`.

## Breaking changes in pi-durable 1.6.1

Seven changes — six tagged unions and one rename. Cake met four of them.

| Change | Where Cake met it | Fix |
| --- | --- | --- |
| `CommitResult` tagged: `{ kind: 'stored', stored }` \| `{ kind: 'refused', stored, refused }` | `src/storage/postgres/storage.ts` (`commit`), `resilient.test.ts`, `writer-replaced.test.ts` | return the tagged form from `commit`; tests assert it |
| Tool parks tagged: `{ kind: 'sleep', checkpoint?, until?, signals? }`, `{ kind: 'wait', checkpoint?, on, policy }` instead of `{ sleep: {…} }` / `{ wait: {…} }` | `src/capabilities/ask-user.ts` (sleep on its answer signal), `src/delegations/delegate.ts` (`wait` on the child task) | flat, `kind`-tagged parks; `ask-user.test.ts` asserts the new shape |
| `ConversationHandle.submit(tx, draft)` renamed `admit(tx, draft)` | `src/delegations/delegate.ts` (admitting the child's first turn in the parent's commit) | rename the call; the non-transaction `submit(draft, context)` form is unchanged |
| `SignalState` tagged: `{ kind: 'value', value }` \| `{ kind: 'expired' }` | `src/capabilities/ask-user.ts`, `src/delegations/delegate.ts` | narrow on `state?.kind === 'value'` instead of `'value' in state` |
| `Wrap` tagged (`{ kind: 'tool' }` \| `{ kind: 'section' }`) | — Cake builds no wraps | none |
| `onYield` hook results tagged (`{ kind: 'continue' }` \| `{ kind: 'tasks' }`) | — Cake registers no `onYield` handler | none |
| `beforeCompact` hook results tagged (`{ kind: 'decline' }` \| `{ kind: 'summary', summary }`) | — Cake registers no `beforeCompact` handler | none |

### The storage change in full

`Storage.commit()` still resolves with the number of stored batches and, when a
batch was refused, the refusal — but now as a discriminated union, so a caller can
tell "stored everything" from "stored these, refused that":

```ts
// 1.6.0
return refused === undefined ? { stored: seqs.length } : { stored: seqs.length, refused }
// 1.7.0
return refused === undefined
  ? { kind: 'stored', stored: seqs.length }
  : { kind: 'refused', stored: seqs.length, refused }
```

`retryingStorage` (`src/storage/postgres/resilient.ts`) forwards the result
untouched, so the wrapper needed no change; only its test's stub and expectation
did. `writer-replaced.test.ts` asserts on successful commits and follows.

### Parks, in full

A tool that parks used to return a result-shaped object with one `sleep` or `wait`
key; it now returns a value whose `kind` says what it is, and a *result* has no
`kind` at all (`ToolExecutionResult.kind?: never`). Two things follow that the
compiler is not guaranteed to catch:

- The object must be `kind`-tagged at the point it is built. `executeAskUser`
  returns its park from an untyped object literal, so `kind: 'sleep'` widened to
  `string` and failed to satisfy `ToolPark`; the fix is an explicit return type
  on the exported function, `Promise<ToolExecutionResult | ToolPark<AskUserQuestion>>`,
  which also documents that this function parks.
- Telling a result from a park is `returned.kind`, not `'sleep' in returned`.

An untagged park is not reliably a type error. Cake's `ask_user` returned
`{ sleep: … }` from a helper function and `pnpm typecheck` passed it, although the
same literal written inline fails; the harness, however, ends such a call with an
`invalid_park` result. `grep -rn "sleep:\|wait:"` (and for `kind: 'wait'`) is the
check that does not depend on how the literal reached `execute()`.

## Everything else in the five packages

- **`chord` 1.6.1 / 1.7.0** — breaking changes in remote contracts (variants
  replaced by `grantable` members and flags, flag labels as `MessageData`, protocol
  version 2), `useVariant` → `useLive`, `RolloutHost` / `PluginSource` /
  `SeriesResult` tagged, and `SyncFileSystem.flushFile`. Cake imports `chord` only
  as `/context` (`Context`, `BACKGROUND_CONTEXT`, `withAbortSignal`), `/json`
  (`JsonValue`) and `/delta` (`Op`, `apply`). Those declarations are byte-identical
  between 1.6.0 and 1.7.0, so nothing here reaches Cake. If Cake ever serves a
  remote contract or opens a `chord` store, this section becomes a real checklist.
- **`pi-ai` 1.6.1 / 1.7.0** — no breaking changes. Additions (`Usage.imageOutput`,
  `cost.imageOutput`, `pi-decision` / `pi-image` APIs, `compat.supportsStrictMode`,
  `responseId` on classifier results) and fixes. Two behaviour changes worth
  knowing: `onResponse` now also fires for HTTP error responses and for each
  retried attempt, and `isContextOverflow()` no longer matches a `request_too_large`
  substring inside a longer error code. Cake passes no `onResponse` and does not
  call `isContextOverflow`, so neither changes a run.
- **`pi-env` 1.6.1 / 1.7.0** — fixes only. The one that matters operationally:
  closing a terminal now kills every process of its session, not just the shell's
  process group, so a backgrounded command in a workspace terminal no longer
  outlives it.
- **`pi-codemode` 1.6.1 / 1.7.0** — changelog empty and `dist/` byte-identical
  between the two versions. Cake constructs `CodemodeSandbox` from it and nothing
  else.
- **`pi-durable` additions** Cake does not use: `findSlot()` / `FoundSlot` in
  `harness/live`, and `kind` tags on the internal codemode `OutputFile` and image
  `PrepareReply` replies.

## Verification

`apps/backend/src/storage/postgres/storage.test.ts` registers pi-durable's own
suite (`registerStorageConformance` from `@earendil-works/pi-durable/testing`)
against `PostgresStorage`, one table prefix per case, skipped without
`DATABASE_URL`. On 1.7.0 it reports **33/33** — the same 33 cases the suite had on
1.6.0, so this release added no conformance case. That suite is the reason a
storage contract change cannot land silently; keep it wired to the installed
version rather than to a copy.

The whole upgrade, against `DATABASE_URL=postgres://…`:

```bash
pnpm install && pnpm typecheck && pnpm lint && pnpm build
pnpm --filter frontend test          # 143
pnpm --filter @cake-harness/agent test  # 36
DATABASE_URL=… pnpm --filter backend test --maxWorkers=4  # 539, incl. the 33 conformance cases
```

## Checklist for the next upgrade

1. `pnpm view @earendil-works/<pkg> versions` for all five; move them together.
2. Read the changelog of every release between the installed and the new version.
   For `pi-ai` and `pi-codemode`, fetch the monorepo changelog or diff `dist/*.d.ts`.
3. `pnpm typecheck` — it finds most of it, but not everything (see parks above).
4. `grep -rn "sleep:\|wait:\|'value' in \|'refused' in \|\.submit(tx" apps/backend/src`
   — the four shapes 1.6.1 tagged or renamed (parks, `SignalState`, `CommitResult`,
   the transaction form of `submit`). After this upgrade the only hit is Cake's own
   `'refused' in checked` in `storage.ts`, which is an internal union, not Durable's.
5. Run the conformance suite against the new version before touching anything else;
   a `CommitResult`-shaped break shows up as a wall of failing cases, not one.
6. Write the next note: what changed, where Cake met it, what the fix was.
