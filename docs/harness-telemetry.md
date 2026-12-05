# Harness telemetry

Status: **partly implemented**. Issue #185 built the `harness_events` table, the buffered writer behind it and five of
the events below: `turn.started`, `turn.finished`, `prompt.render`, `tool.call` and `check.run`. The raw rows expire
after 90 days. Everything else in this document — the rest of the event kinds, `turn_metrics`, the dashboards — is the
specification the follow-up issues build against.

## Why

Cake has `usage_calls` (spend per model call) and `insights.ts` (a per-conversation read model). It has no record of
*how* a turn went: how many steps, which tool failed, whether a check ran, whether the reminder was the full account
or the digest. That makes every prompt decision a guess, including the ones this repository is about to make.

Two findings set the bar. Harness releases move benchmark quality with the model held fixed (`[S-08]`), and a
benchmark's resource budget can close a 20-point gap (`[S-14]`) — so the harness is worth measuring. And prompt/context
interventions routinely measure in the low single digits (`[S-09]`, `[S-10]`), so the effect we are trying to see is
smaller than the noise a single run produces: `[S-08]` reports 87.7% run-to-run agreement, i.e. one task in eight flips
between identical runs.

## Definitions

| Term | Meaning |
| --- | --- |
| turn | one user message and everything the agent does until it stops; `turn` counts from 1 per conversation |
| step | one model call plus the tool calls it requested |
| session | one conversation, first message to last activity |
| edit-bearing turn | a turn in which a tool changed a file in the project |
| verified turn | an edit-bearing turn whose last edit was followed by a check that exited 0 |
| digest turn | a turn whose reminder was the shortened "unchanged since your last turn" form |

## Questions, and the event that answers each

| Question | Answered by |
| --- | --- |
| How long do conversations run? | `turn.started` / `turn.finished`, `turn_metrics` |
| Is context pressure real, and how often do we compact? | `context.compaction`, `turn_metrics.context_share` |
| Does the reminder digest fire? | `prompt.render.reminderMode` |
| Where do prompt tokens go, per layer? | `prompt.render.layerTokens` |
| Is the agent verifying its work? | `check.run`, `turn_metrics.verified` |
| Does it claim success it did not check? | `turn_metrics.claimed_done and not verified` |
| Is it over-editing, or editing tests? | `edit.applied`, `turn_metrics.test_edits` |
| Which tools fail, and how? | `tool.call.errorClass` |
| Does delegation pay? | `delegation.start` / `delegation.finish` |
| Is the prompt cache warm? | `turn_metrics.prompt_hash`, `cache_read / (input + cache_read)` |

## Events

Written to `harness_events` (§ Storage), append-only, best-effort. The five marked *emitted* are what this build writes
(the module is `apps/backend/src/telemetry/`); a row carries what its emitter knows, so the payloads that belong to the
rollup — turn token totals and cost, `edits`, `testEdits`, `verified` — arrive with `turn_metrics`, not before it.

| Event | Payload that is not a promoted column |
| --- | --- |
| `turn.started` *(emitted)* | agent, model, thinking level, mode, `promptHash`, `appendHash`, `toolSetHash`, `featureSetHash`, `reminderMode`, `isSteer`, `userChars` |
| `turn.finished` *(emitted)* | steps, toolCalls, checksRun, checksFailed, stopReason, durationMs |
| `prompt.render` *(emitted)* | `layerTokens` and `layerBytes` per layer, tool/skill/subagent counts, repo instruction files, history live vs masked |
| `prompt.changed` | changed sections, previous hash, cause (`config`/`file`/`release`) |
| `tool.call` *(emitted)* | tool, `argsHash`, durationMs, ok, `errorClass`, output bytes, truncated |
| `tool.result.truncated` | original bytes, kept bytes, strategy |
| `check.run` *(emitted)* | source, name, exit code, durationMs, phase (`before`/`after`), todoId, trigger |
| `check.gate` | todoId, failed checks, attempt |
| `edit.applied` | path (project-relative), isTestFile, added, removed, attribution |
| `context.compaction` | reason, tokens before/after, dropped entries, whether the pinned block survived |
| `context.restore` | boot instant, restored since last message |
| `delegation.start` / `.finish` | role, worktree, task length, has paths, has acceptance criteria, child turns/tokens, parent read after |
| `approval.request` / `.decision` | tool, decision, waitMs |
| `error.raised` | site, class, redacted signature |

## Storage

Raw events expire; rollups do not.

```sql
CREATE TABLE harness_events (
  id            bigserial PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  project_id    uuid,
  conversation_id bigint,
  agent_id      uuid,
  kind          text NOT NULL,
  turn          integer,
  step          integer,
  model         text,
  tool          text,
  outcome       text,
  duration_ms   integer,
  bytes_in      integer,
  bytes_out     integer,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX harness_events_conversation ON harness_events (conversation_id, turn);
CREATE INDEX harness_events_at ON harness_events (at);

CREATE TABLE turn_metrics (
  conversation_id bigint NOT NULL,
  turn            integer NOT NULL,
  project_id      uuid,
  agent_id        uuid,
  started_at      timestamptz NOT NULL,
  ended_at        timestamptz NOT NULL,
  model           text,
  mode            text,
  prompt_hash     text,
  feature_set_hash text,
  reminder_mode   text,
  steps           integer NOT NULL DEFAULT 0,
  tool_calls      integer NOT NULL DEFAULT 0,
  tool_errors     integer NOT NULL DEFAULT 0,
  edits           integer NOT NULL DEFAULT 0,
  test_edits      integer NOT NULL DEFAULT 0,
  checks_run      integer NOT NULL DEFAULT 0,
  checks_failed   integer NOT NULL DEFAULT 0,
  verified        boolean NOT NULL DEFAULT false,
  claimed_done    boolean NOT NULL DEFAULT false,
  stop_reason     text,
  duration_ms     integer NOT NULL DEFAULT 0,
  input_tokens    bigint NOT NULL DEFAULT 0,
  output_tokens   bigint NOT NULL DEFAULT 0,
  cache_read      bigint NOT NULL DEFAULT 0,
  cache_write     bigint NOT NULL DEFAULT 0,
  cost_usd        numeric(16,8),
  context_share   real,
  compacted       boolean NOT NULL DEFAULT false,
  layer_tokens    jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (conversation_id, turn)
);
```

No foreign key on `conversation_id`: a conversation may be reset while the record of what happened stays useful, the
same reasoning `usage_calls` already uses. `project_id` carries no foreign key either, for the same reason.

`harness_events` exists (migration 56) and no other table in this section does yet: `turn_metrics` is the rollup of the
follow-up issue, which is why the two queries that read it are still unreadable. `harness_events` itself is exactly the
statement above — a plain table, no `workspace_id`, no partitions.

Cake is single-user, so the volume is one person's traffic: a plain table is enough. Raw events older than 90 days are
deleted by a sweep the backend runs at boot; `turn_metrics`, once it exists, is kept. Partitioning and rollups wait until
a real install shows the table is too large to delete from.

## What is not collected

Message content, file contents, tool arguments, tool output, model reasoning, prompt text. Hashes, sizes, counts and
closed-vocabulary error classes only. Error signatures are redacted before the row is queued: digits over four, UUIDs,
emails, absolute paths and common secret shapes become placeholders.

## Gates this telemetry decides

Two proposals in `docs/prompts.md` are conditional on numbers that do not exist yet:

| Gate | Read | If it fails |
| --- | --- | --- |
| constraint carousel | `digest_rate` | under ~10% of turns digest → do not build the carousel |
| observation masking | shares of sessions that compact, p90 context share | under ~5% of sessions compact → defer indefinitely |

## What telemetry cannot decide

The gates above are descriptive: they ask how often something happens, and one person's traffic answers that.
Whether a prompt change *helps* is a different question. Its effect is in the low single digits and one task in eight
flips between identical runs (`[S-08]`), so a comparison needs paired, repeated runs on fixed tasks — the benchmark
(#114, `eval_runs`) — not production turns. Telemetry says where to look; the benchmark says whether a change worked.

## Instrumentation points

One wrapper, not twenty edits. `tool.call` is emitted around tool execution in the registry so a new tool is covered
automatically; `prompt.render` where the reminder and system prompt are composed; `check.run` in the todo check
runner; `delegation.*` in the delegation lifecycle; `context.*` where compaction entries are observed.

Writes are buffered and batched. A telemetry failure increments a dropped counter; it never fails a turn.
