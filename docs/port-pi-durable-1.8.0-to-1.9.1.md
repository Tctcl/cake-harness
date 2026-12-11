# Porting pi-durable 1.8.0 → 1.9.1

Contract note for moving Cake's five `@earendil-works/*` dependencies from the 1.8.0 release line to 1.9.1, and
`chord-postgres` from 0.2.0 to 0.3.0: what changed underneath Cake, where Cake met it, and what the fix was.

Related: [`docs/port-pi-durable-1.7.0-to-1.8.0.md`](./port-pi-durable-1.7.0-to-1.8.0.md) (the previous move),
[`docs/durable.md`](./durable.md), [`docs/postgres-adapter.md`](./postgres-adapter.md).

## What moved

| Package | Before | After |
| --- | --- | --- |
| `@earendil-works/pi-durable` | `1.8.0` | `1.9.1` |
| `@earendil-works/chord` | `1.8.0` | `1.9.1` |
| `@earendil-works/pi-ai` | `1.8.0` | `1.9.1` |
| `@earendil-works/pi-env` | `1.8.0` | `1.9.1` |
| `@earendil-works/pi-codemode` | `1.8.0` | `1.9.1` |
| `chord-postgres` | `0.2.0` | `0.3.0` |

All six stay exact pins. `pi-schema` and `pi-telemetry` arrive transitively at 1.9.1. The release notes are
<https://github.com/earendil-works/pi/releases/tag/v1.9.0> and `v1.9.1`; most of 1.9 is the coding agent (codemode's
`api()` lookup, ranked model lists, a Google AI Ultra sign-in), which Cake does not ship.

## Where Cake met it

- **`Connection.close()` is async in pi-env 1.9.** It now resolves once the daemon and every transport it opened are
  gone. `ObservedConnection.close` (`apps/backend/src/environments/execution-env.ts`) awaits it; the provider's own
  `close()` waits for every cached connection with `Promise.allSettled`; the places that drop a dead or failed
  connection call it without waiting (`dropConnection`), because nothing is left to report and the caller is already
  handling the failure that made it drop the connection.
- **The daemon on disk moves.** `PI_ENV_VERSION` in `daemon-installer.ts` is `1.9.1`, so an environment gets
  `~/.local/share/cake/pi-env-1.9.1` on its next connection; the 1.8.0 binary is left where it was and never used again.
- **chord-postgres 0.3.0** is the same code as 0.2.0 with its peer range on `~1.9.0`: chord 1.9.1 leaves every
  SQL-emitting file byte-identical (its `docs/port-chord-1.9.md` records the diff).

Nothing else needed a change: typecheck, lint and the full suite (Postgres included) passed after the two edits above.
