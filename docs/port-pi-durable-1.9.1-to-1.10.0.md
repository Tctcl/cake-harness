# Porting pi-durable 1.9.1 → 1.10.0

Contract note for moving Cake's five `@earendil-works/*` dependencies from the 1.9.1 release line to 1.10.0, and
`chord-postgres` from 0.3.0 to 0.4.0: what changed underneath Cake, where Cake met it, and what the fix was.

Related: [`docs/port-pi-durable-1.8.0-to-1.9.1.md`](./port-pi-durable-1.8.0-to-1.9.1.md) (the previous move),
[`docs/durable.md`](./durable.md), [`docs/postgres-adapter.md`](./postgres-adapter.md).

## What moved

| Package | Before | After |
| --- | --- | --- |
| `@earendil-works/pi-durable` | `1.9.1` | `1.10.0` |
| `@earendil-works/chord` | `1.9.1` | `1.10.0` |
| `@earendil-works/pi-ai` | `1.9.1` | `1.10.0` |
| `@earendil-works/pi-env` | `1.9.1` | `1.10.0` |
| `@earendil-works/pi-codemode` | `1.9.1` | `1.10.0` |
| `chord-postgres` | `0.3.0` | `0.4.0` |

All six stay exact pins. `pi-schema` and `pi-telemetry` arrive transitively at 1.10.0. The release notes are
<https://github.com/earendil-works/pi/releases/tag/v1.10.0>; most of it is the coding agent (GPT-6.3 Astra, llama.cpp
thinking levels, faster long-transcript rendering), which Cake does not ship.

## Where Cake met it

- **Pending tool namespaces.** pi-durable 1.10 lets an extension declare a namespace whose tools are still coming
  (`registerPendingNamespace`), and codemode's `reachesTools` no longer names late-registered tools. Cake registers no
  extension tools late and declares no namespaces, so nothing here changes. Tool checkpoints move to version 5; older
  ones still read.
- **The daemon on disk moves.** `PI_ENV_VERSION` in `daemon-installer.ts` is `1.10.0`, so an environment gets
  `~/.local/share/cake/pi-env-1.10.0` on its next connection; the 1.9.1 binary is left where it was and never used again.
- **chord-postgres 0.4.0** is the same code as 0.3.0 with its peer range on `~1.10.0`: chord 1.10.0 leaves its whole
  store and SQLite layer byte-identical (its `docs/port-chord-1.10.md` records the diff).

Nothing else needed a change: typecheck, lint and the full suite (Postgres included) passed after the version bumps.
