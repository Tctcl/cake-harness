# Porting pi-durable 1.10.0 → 1.11.0

Contract note for moving Cake's five `@earendil-works/*` dependencies from the 1.10.0 release line to 1.11.0, and
`chord-postgres` from 0.4.0 to 0.5.0: what changed underneath Cake, where Cake met it, and what the fix was.

Related: [`docs/port-pi-durable-1.9.1-to-1.10.0.md`](./port-pi-durable-1.9.1-to-1.10.0.md) (the previous move),
[`docs/durable.md`](./durable.md), [`docs/postgres-adapter.md`](./postgres-adapter.md).

## What moved

| Package | Before | After |
| --- | --- | --- |
| `@earendil-works/pi-durable` | `1.10.0` | `1.11.0` |
| `@earendil-works/chord` | `1.10.0` | `1.11.0` |
| `@earendil-works/pi-ai` | `1.10.0` | `1.11.0` |
| `@earendil-works/pi-env` | `1.10.0` | `1.11.0` |
| `@earendil-works/pi-codemode` | `1.10.0` | `1.11.0` |
| `chord-postgres` | `0.4.0` | `0.5.0` |

All six stay exact pins. `pi-schema` and `pi-telemetry` arrive transitively at 1.11.0. The release notes are
<https://github.com/earendil-works/pi/releases/tag/v1.11.0>.

## Where Cake met it

- **`Conversation.abort()` resolves with `{ withdrawn }`** (breaking), the queued inputs the abort withdrew. Cake's
  callers, stopping a thread, resuming runs and ending a delegation, only wait for the abort, so nothing changes. The
  list is there if the composer should ever get withdrawn messages back.
- **`RemoteTerminal.foreground()` answers a tagged value** (breaking). Cake does not call it.
- **Closing a connection detaches kept terminals.** `runInPty` opens its terminal without `keep`, so a command still
  ends with its connection.
- **Code mode parks.** A script that waits only on calls held for an approval now stops its VM and replays from its
  journal once they are answered, instead of holding the process.
- **The file tools keep a leading `@`** and Unicode spaces in a path, so `@types/global.d.ts` can be read.
- **The daemon on disk moves.** `PI_ENV_VERSION` in `daemon-installer.ts` is `1.11.0`, so an environment gets
  `~/.local/share/cake/pi-env-1.11.0` on its next connection; the 1.10.0 binary is left where it was and never used again.
- **The store's schema version moves to 4.** The entry has no statements, but it is one-way: once 1.11 has opened the
  database, chord 1.10 refuses it. Rolling Cake back past this move needs a database from before it.
