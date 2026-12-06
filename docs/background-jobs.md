# Background jobs

Background jobs are the work Cake does on a conversation's behalf while nobody is asking: today, naming a
conversation automatically. This document is the contract for how such a job starts, what it is allowed to store, and
where a person reads what it did.

It is not the shell's background job. `apps/backend/src/jobs/` is a `bash` command that outlives its tool call and wakes
the conversation when it finishes. These jobs are Cake's own, on the install's background model.

## Starting a job from a run's end

An automatic title is generated when a conversation's run **ends**, which `apps/backend/src/telemetry/turns.ts` already
knows: it observes `pi.live` on every harness to write `turn.finished`, so it sees a run start and go away whether or not
a browser is watching. `createTurnTelemetry` takes an optional `onRunFinished(conversationId)` and calls it there, inside
the commit, wrapped so a listener can never fail the turn.

`apps/backend/src/threads/title-on-run-end.ts` turns that into a title job. The observer names a durable conversation id;
the job is keyed on a thread; the mapping is one `chat_threads` reverse lookup, the same one a webhook and a tool already
use. A conversation with no thread — a sub agent's — is not a chat a person opened, so nothing is titled.

This replaced a trigger in the chat stream watcher (`agent.ts`), which only existed while someone looked at the
conversation. That version never fired for a run nobody watched, and could miss the end when `pi.live` cleared after the
last entry change, which is why an install with the background model configured had untitled conversations.

## What a title job decides

`AutoTitles` (`apps/backend/src/threads/auto-title.ts`) serializes the jobs of one thread, so two runs that end together
cannot spend duplicate requests or write an older title over a newer one. A job skips without a model call when:

| Situation | `detail` |
| --- | --- |
| the conversation is gone | `the conversation is gone` |
| a person named it | `a person named this conversation` |
| the background chain is empty | `no background model is configured` |
| there is no prose yet | `there is nothing to read yet` |
| the newest prose is the one already titled | `nothing new since the last title` |
| a rename landed while the answer was in flight | `a person named this conversation meanwhile` |

The chain itself is `background/model-chain.ts`: entries are tried in order and the next one is spent only after an
explicit quota or auth failure. The completion reports which entry answered, so the row names the model that actually ran
and not the one the setting lists first.

## The rows

`background_job_runs` (migration 57) is one row per run, written by one wrapper — `apps/backend/src/background/run-log.ts`
— and never by a job's own code. A job returns how it ended; the wrapper writes it down.

| Column | Meaning |
| --- | --- |
| `kind` | `title` today; the column exists so a second kind does not need a migration |
| `thread_id` | the conversation it worked on, with no foreign key: a deleted thread leaves a run that outlived it |
| `model_id` | the model that answered, null for a job that called none or failed before one answered |
| `started_at`, `finished_at` | the wall clock of the run, not of the commit that caused it |
| `outcome` | `succeeded`, `failed` or `skipped` |
| `detail` | a failure's signature or the reason a job was skipped, redacted by `telemetry/redact.ts` and clipped; empty on success |

A row carries no prompt, no transcript and no model answer. Telemetry stores digests of a prompt; this stores nothing of
it at all, because nothing in the view needs it.

Rows are kept for **30 days** and swept at boot, the way `harness_events` are swept for 90. A failed run is also logged
through the backend's logger, so a broken background model shows up in the log and not only in a settings screen.

## Reading them

`GET /background-jobs?limit=` answers `{ "runs": [...] }`, newest first, joined with `chat_threads` so the view names a
conversation rather than an id. `limit` is 1 to 50 and defaults to 50. The route is authenticated like every other one
here: the session hook covers it because it is not marked public.

The view is **Settings → Background jobs**, next to **Application**, where the background model is chosen. Each row shows
the kind, the conversation (a click opens it), the model, when it ran, how long it took, the outcome and the detail; an
install that has run nothing yet is told what is listed there.

## Tests

- `threads/title-on-run-end.postgres.test.ts` — a run that ends with no stream open is titled, a person's title is never
  replaced, and an empty chain does nothing. A faux model answers, so the run is durable's own.
- `background/run-log.postgres.test.ts` — the wrapper records success, skip and a redacted failure, lists newest first
  within a limit, sweeps past 30 days, and does not fail a job whose row cannot be written.
- `routes/background-jobs.test.ts` — the route over the real server: 401 without a session, a succeeded and a failed run
  newest first, and nothing of the conversation in the answer or in the table.
