# Triggers

A trigger is work that arrives without a person. Something happens somewhere — a
webhook delivery, a cron line coming round, a repository publishing a release —
and Cake puts a message into a conversation as an agent, exactly as if someone
had typed it.

This document is the contract. `apps/backend/src/triggers/` holds the
implementation, `apps/frontend/src/components/triggers/` the panel, and
`apps/backend/src/routes/triggers.ts` the routes the panel speaks to.

## What a trigger belongs to

A trigger belongs to a **project**, or to a project-less place. It never belongs
to a workspace: the same way a conversation in a project runs where that project
runs, a trigger in a project fires into that project, and a trigger with no
project names an environment of its own, or none.

| Column | Meaning |
| --- | --- |
| `project_id` | The project the work is about; `NULL` is a trigger with no project |
| `environment_id` | Where a project-less trigger runs; ignored when there is a project |
| `agent_id` | The agent a fire runs as; a global agent is fine, since agents are not workspace-owned |

Both reference rows that outlive the trigger only by cascade: a trigger of a
deleted project goes with it, and one that names a deleted environment keeps
firing but has nowhere to run, which is what its run history says.

## The three kinds

| Kind | Fires when | `config` |
| --- | --- | --- |
| `webhook` | something POSTs to the trigger's URL with its secret | `{}` — the secret is a column, not config |
| `schedule` | a five-field cron expression, read in an IANA zone, comes due | `{ "cron": "0 3 * * *", "tz": "Europe/Berlin" }` |
| `poll` | a GitHub repository publishes a release the trigger has not seen | `{ "source": "github-releases", "repo": "owner/name", "intervalMinutes": "360" }` |

Every config value is a string, which is what a form sends and what the column
holds; `apps/backend/src/triggers/config.ts` is the one place that validates
them, so the HTTP route and the agent's tool refuse the same things with the
same message.

A poll's interval is 5 to 1440 minutes and defaults to 360. A schedule's cron is
`minute hour day month weekday`, and a time zone is required in practice: the
field defaults to `UTC`, because `0 3 * * *` means nothing without one.

## The message

`message_template` is not a template language. `{{field}}` is replaced by one
whitelisted field of the event and everything else is literal text. There are no
expressions, no conditionals and no loops: a model is on the other end of the
message to decide what it means.

| Kind | Fields |
| --- | --- |
| `webhook` | `eventType`, `action`, `repo`, `sender`, `ref`, `title`, `url`, `payload` (raw JSON, capped at 8 KiB) |
| `schedule` | `scheduledFor`, `now`, `project`, `folder` |
| `poll` | `repo`, `tag`, `name`, `url`, `publishedAt`, `body` (release notes, capped at 4 KiB) |

An unknown field renders as nothing. A template that renders to nothing at all
skips the run rather than spending a model request on a blank turn.

## New conversation or append

`target` decides where a fire lands:

- `new` (the default) opens a conversation titled after the trigger and the
  minute it fired, and submits the message into it.
- `append` submits into `thread_id`, the conversation named when the trigger was
  made. The schema refuses an appending trigger without one.

A fired conversation is the agent's, with the agent's own grants. When an agent
created the trigger, the tool set it held at that moment is frozen onto the row
(`granted_tools`) and narrows what the fired conversation may be offered — a
trigger an agent built while it could only read does not become a trigger that
can write.

A fire is attributed. The submission carries the input entry kind
`cake.trigger` with the trigger's id, name, kind and run id, so the transcript
says what fired it and the panel can link back to the run.

## Execution

`TriggerService` (`apps/backend/src/triggers/service.ts`) is the only thing that
fires anything. Three properties matter, and each is a database guarantee rather
than a process-local one:

1. **The clock claims before it fires.** Every 20 seconds the ticker reads the
   enabled schedules and polls whose `next_due_at` has come, and claims each row
   with a compare-and-set on that value. Two backend instances, or two ticks
   that overlap, cannot both win the same row.
2. **One delivery is one run.** `trigger_runs` has a unique
   `(trigger_id, dedupe_key)`. A webhook's key is GitHub's `X-GitHub-Delivery`
   (or the body's digest when there is none), a schedule's is its due instant,
   and a poll's is the release tag it saw. A redelivery inserts nothing and
   answers `duplicate`.
3. **A restart does not repeat work.** A run is written as `queued` before the
   conversation is opened, so a process that dies mid-fire leaves a row behind.
   The next boot sweeps those rows to `failed` with the reason instead of firing
   them again: the conversation may already exist and the message may already
   have been submitted, and firing twice is worse than a visible failure.

One more rule sits in front of all of them: a trigger with a run still in flight
records `skipped` rather than starting a second.

### Rate limits

Two budgets per rolling hour, checked before a run is recorded:

| Limit | Default | Constant |
| --- | --- | --- |
| One trigger | 30 runs | `DEFAULT_RATE_LIMITS.perTriggerHourly` |
| The whole install | 120 runs | `DEFAULT_RATE_LIMITS.perOwnerHourly` |

A run over budget is written as `skipped` with the reason, so the panel explains
why nothing happened rather than showing silence.

## Webhooks

A webhook trigger has a secret, generated when it is created (32 random bytes,
base64url) and sealed with the install's key before it is stored. It is shown
once, on the answer that created it, and never read back through the API. An
edit keeps it; `rotateSecret: true` replaces it.

The delivery URL is `/webhooks/triggers/<id>`. It is the one route in Cake a
machine calls without a session, so:

- the body is read as bytes, because the signature covers what arrived rather
  than a re-encoding of it;
- the signature is checked before anything in the body is read;
- a bad signature and a rate limit both answer `429` with the same body, so a
  caller cannot probe for which it was, and an unknown id answers `404`.

`X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the body with the trigger's
secret>` is what GitHub sends and what the check expects, compared in constant
time.

### A worked example: a release on GitHub

1. Create a webhook trigger with the message
   `New release {{name}}: {{url}}\n\n{{body}}` and target `new`.
2. Copy the secret and the URL from the panel's one-time notice.
3. In the repository: Settings → Webhooks → Add webhook. Payload URL is the
   trigger's URL, content type `application/json`, secret is the trigger's
   secret, and the events are "Releases" (or "Let me select individual events").
4. Publish a release. GitHub delivers, the signature checks out, the template
   renders, and the agent starts a conversation about the release.

A `pull_request` delivery works the same way with `{{action}} {{repo}} {{title}}
{{url}}`; nothing about the trigger is GitHub-specific, only the field names the
template uses.

### A GitHub event through the API's own webhook

GitHub is the worked example because it is what most repositories already have,
but any sender that can POST JSON and compute an HMAC-SHA256 does. A delivery
without `X-GitHub-Delivery` still cannot fire twice: the body's digest is the key.

## The agent's own tool

`trigger_create` lets an agent build work that outlives the run that made it. It
creates the trigger in the conversation's project, as the agent that is running,
disabled unless the call asked otherwise.

Creating a trigger is an action the approval policy can gate, and the built-in
default asks first (`docs/approvals.md`): a trigger keeps firing after the
conversation that created it is closed, which is exactly the kind of act that
should not happen because a model decided to tidy the week up. An install that
trusts its agents can allow it once and for the conversation like any other
tool.

## The Triggers tab

The sidebar's Triggers tab lists every trigger the owner has — triggers are
owner-level, like global agents, so the list is not scoped to the open
conversation. Each row shows the kind, the project it belongs to, the agent it
runs as, and what it is waiting for (its next fire, or the webhook it answers).

From there: enable and disable, edit every field, read the run history of one
trigger, and delete it. Deleting archives the row and disarms it; its runs
survive as long as the rows do.

## Routes

| Route | Body | Answer |
| --- | --- | --- |
| `GET /triggers` | — | `{ "triggers": [...] }`, every live trigger |
| `POST /triggers` | the editable fields; `rotateSecret` for a webhook | `201` and the trigger, with `secret` once |
| `PATCH /triggers/:id` | the same fields, whole: a patch is an edit, not a merge | `200` and the trigger |
| `DELETE /triggers/:id` | — | `204`, archived |
| `GET /triggers/:id/runs` | — | `{ "runs": [...] }`, newest first |
| `POST /webhooks/triggers/:id` | GitHub's body and headers | `202` fired or duplicate, `200` skipped, `429` refused, `404` unknown |

A `PATCH` carries the whole editable shape because the panel has the whole shape:
`enabled` is not a second endpoint, it is one field of the same edit, and a
schedule's next fire is re-armed in the same write.

## What v1 does not do

- One poller: GitHub releases. `source` is stored, so a second one is a new value
  rather than a migration.
- No delivery replay: a run is a row, not a queue. A failed run is retried by
  whatever sent it (GitHub redelivers, a schedule comes round again next
  minute), not by Cake.
- No per-trigger concurrency: one at a time, always.
- No signing outbound calls: a trigger fires into a conversation, and the agent's
  own tools do whatever it then decides to do.
