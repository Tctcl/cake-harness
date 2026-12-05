# Provider accounts, the model list and routing

How Cake connects a provider, decides which account pays for a call, and accounts for what was spent.

Status: **built.** `apps/backend/src/providers/` stores each sign-in as a `provider_accounts` row, merges every account's
catalog into one install-wide model list, routes each model across the accounts that offer it, and records what every call
cost — attributable to the account that served it. Settings → Providers is the page: an **Accounts** tab and a **Models**
tab. OAuth sign-in is started from the Accounts tab for the providers whose flows Cake implements (see *Signing in* below).

Every API in this area is expected to change; the project is pre-release.

## Why the shape is install-wide

Cake is single-user (#133), so an account is the install's, not a project's. Which account pays is a property of the
model a conversation runs, not of the project it runs in: the person says "use `gpt 6.1-luna`", and the route decides
whether that is the ChatGPT account, the work Go key, or a fallback. A project still carries a spend cap
(`project_budgets`), because a budget is about a project; the per-group "which logins may this group spend" selection is
gone, and with it its two link tables and `allow_all_models`.

## The account

```sql
provider_accounts (
  id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL,                 -- pi-ai Provider.id: anthropic, openai-codex, opencode-go, …
  label text NOT NULL,                    -- "Work key", "luke@…"
  auth_method text NOT NULL CHECK (auth_method IN ('api-key','oauth','token')),
  billing text NOT NULL CHECK (billing IN ('metered','subscription','personal')),
  secret text NOT NULL,                   -- sealed: the key, or the OAuth access token
  refresh text,                           -- sealed: refresh token only
  expires_at timestamptz,                 -- access-token expiry only
  config jsonb NOT NULL DEFAULT '{}',     -- baseUrl/region/project/accountId/deployment
  oauth_meta jsonb NOT NULL DEFAULT '{}', -- copilot account, chatgpt account id, plan
  status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','unverified','needs-reauth')),
  status_reason text, model_cache jsonb NOT NULL DEFAULT '[]', archived_at timestamptz, timestamps,
  UNIQUE (owner_id, provider, label)
)
```

`secret` and `refresh` are sealed with `SECRET_KEY` (`auth/secret-box.ts`), the same box the TOTP secret uses, and no route
returns them: the API answers `label`, `provider`, `billing`, `status`, `expiresAt`, `modelCount`, `costClass` and the
account's own quota row. `config` is validated per provider (`providers/catalog.ts`), so a provider that takes no settings
refuses one rather than losing it. `model_cache` is what the account's provider last listed — the merged list is built from
the cache, so a cold start reads no provider over the network.

Each account is registered with the model runtime as its own provider, id `<provider>~<account id>` (per-account
credentials were how pi-ai could tell two keys apart, and the message a call commits keeps naming the account that served
it).

### Signing in

A key is proven against its provider before it is stored (`providers/provider-client.ts`) and stored `unverified` when the
provider has no endpoint to prove it. A sign-in is started on the Accounts tab and finished there:

| shape | providers | mechanics |
| --- | --- | --- |
| **paste** | `anthropic`, `openai-codex` | the page shows the authorize URL; the provider displays a code (or a `localhost` URL that fails to load) and the person pastes it back |
| **device** | `github-copilot`, `xai` | the page shows `user_code` + `verification_uri` and polls the token endpoint until the provider answers |

The two shapes are the ones the owner asked for; a redirect flow (needing `PUBLIC_URL`) is not built, because neither
provider needs it. Cake implements the login front half (PKCE, authorize URL, exchange) in `providers/oauth.ts`, mirroring
pi-ai's own constants; **refresh and `toAuth` stay pi-ai's** (`providers/oauth.ts: oauthRefresh`), because they carry the
provider-specific rotation and, for Copilot, the derived short-lived token and per-credential base URL.

A flow is a row in `oauth_flows`: short-lived (15 minutes), single-use, with the PKCE verifier or device code sealed and
swept at boot. A refused exchange answers the provider's words; a token the provider later stops honouring writes
`status = 'needs-reauth'`, which the page and a shell banner both show, and adding the account again clears it.

**Not wired in this change:** `kimi-coding` and `openrouter` device/paste flows (same engine, one more table row each), a
redirect flow, and revocation (deleting the account deletes the tokens Cake holds; revoke access at the provider too).

## One model list

`providers/model-list.ts` is the only place model identity is decided, so the list, the router and the cost report cannot
disagree. Three passes, in order:

| pass | rule | example |
| --- | --- | --- |
| 1 | the same slug with the same explicit vendor segment | `anthropic/claude-fable-5` on two gateways → one row |
| 2 | punctuation-insensitive slug (`lower`, drop `-`, `.`, `_`) | copilot's `claude-fable-5.1` joins anthropic's `claude-fable-5-1` |
| 3 | a leading vendor segment stripped when the remainder matches | `openrouter`'s `anthropic/claude-fable-5` joins `claude-fable-5` |

The row key is `vendor:slug`, vendor being the id's leading segment when it had one, else inferred from its first word
(`claude` → anthropic, `gpt`/`o3` → openai, `qwen3` → alibaba, … else `other`). Two vendors that each declare the same
slug stay apart, and a row never merges two different slugs, so the worst failure is a duplicate row the user can turn off.
Per row: `name`, `contextWindow`/`maxOutput` = max across accounts, and **one price block per offering account** — prices
are never merged, because a call is priced from the account that serves it.

An account whose status is `needs-reauth` offers nothing. A model whose every account is gone stays in the list only if
the user had turned it off; otherwise it disappears (and a conversation naming it is refused with `MODEL_NO_ACCOUNT`).

### Activation

`model_settings (model_key, active)` stores only what the user turned off: **no row means on**, so a model a new account
brings arrives usable. Deactivating governs *new* selection (the agent editor, `POST /threads`); a conversation that
already names the model keeps running it, because otherwise turning a model off mid-week would brick running threads. The
refusals are one `400` each: `MODEL_UNKNOWN`, `MODEL_DEACTIVATED`, `MODEL_NO_ACCOUNT`.

The list is sorted by name (`Intl.Collator('en')`, ties by key) and served by `GET /models` with each row's offerings and
its current route.

## Routing

```sql
model_routes (model_key PRIMARY KEY, updated_at)
model_route_tiers (model_key REFERENCES model_routes ON DELETE CASCADE, tier integer,
                   strategy text CHECK (strategy IN ('single','failover','round-robin')), PRIMARY KEY (model_key, tier))
model_route_accounts (model_key, tier, account_id REFERENCES provider_accounts ON DELETE CASCADE, position integer,
                      PRIMARY KEY (model_key, tier, account_id), FOREIGN KEY (model_key, tier) REFERENCES model_route_tiers)
```

Tiers are ordered, each a strategy over a set of accounts. **Default** (no rows): one `failover` tier over every offering
account, in the order the accounts were added. `single` is a tier of one, enforced at write.

`providers/routing.ts` decides one call, purely:

1. Per tier in order: drop accounts whose quota is `exhausted` with a reset in the future (60 s skew).
2. The first tier that still has an account emits **its** attempts and the walk stops — a later tier is never consulted while
   an earlier one has a live account. Evaluation advances only when every account of a tier is exhausted.
3. Within a tier: `failover` follows the stored order, `round-robin` starts after the last account it served and wraps,
   `single` has one attempt.
4. A `single` tier whose account is exhausted **stops** — it does not fall over, which is what "this account only" means.
5. Every tier dead: one **Extra-Usage** attempt is made anyway, because a plan with Extra Usage on still honours a request
   past its reported allowance and whether it is on is a console setting Cake cannot read. If that attempt succeeds the call
   is logged as served past an allowance; only if it also fails is the call exhausted. An account inside its 15-minute
   refusal backoff is not spent again.
6. An account whose stored reset is a **throttle** — exhausted, resetting within two minutes — is `paused`: it is skipped in
   step 1 and it earns no Extra-Usage attempt either, because the provider asked for a pause and a request sent anyway is the
   one that keeps the pause going.

### A throttle is not an exhausted allowance

A `429` is two different refusals, and treating both as "allowance gone" once killed every session of an install at the same
time: six sessions on one OpenCode Go key, a `429 rate_limit_error` with a reset 45 s away, and all six turns failed with
`is out of allowance` although the plan had plenty left.

`providers/rate-limit.ts` therefore waits instead of refusing. On `stream`, when every account is blocked or every attempt
was refused before it produced anything, the call asks `waitFor()`: when the refusal was a rate limit (or, with only a stored
row to go on, when its reset is within two minutes), it sleeps until that reset **plus a jitter** — so sessions refused
together do not come back in lockstep — and routes again. Three limits keep it honest: the total wait per call is capped at
five minutes, the rounds at ten, and the sleep ends as soon as the caller's abort signal fires (the call then ends `aborted`,
not as a refusal). Nothing is pushed into the stream while it waits, so a wait never looks like an answer.

Everything else is still refused, and the sentence says which it was: `outOfAllowance()` composes
`<model> is out of allowance on <account> — the <account> account resets in <wait>`, `rateLimited()` composes
`<model> is rate-limited on <account> — retry in <wait>`, and `isOutOfAllowance()` recognises both so the stop reason stays
`exhausted` (`threads/stop-reason.ts`) and the banner offers a retry either way. Starting a run on a model with no live
attempt is refused before the turn with `409 PROVIDER_EXHAUSTED`, unless the only block is such a throttle: the run starts and
its first call waits, which is what `routingOf()` answers by asking the same decision as of the moment the throttle lifts.

### The seam

Routing lives **in front of** `Models`, not inside a `Provider`: a provider receives a normalized `TranscriptContext`, and
every retry must send the caller's own `Context` unchanged. `providers/router-models.ts` builds a structural `Models` facade
(durable accepts `Models | (() => Models)`) that answers the constant provider id `router`, whose model id is the model key.
On `stream`:

- resolve the route; per attempt resolve the account's real model (`<provider>~<account id>`, its own catalog) and call the
  inner `models.stream`;
- peek the attempt's events. A refusal **before the first content event** (known from pi-ai's `onResponse`, which fires
  before the body is read) is discarded whole and the next account is tried; the caller sees one continuous stream. A
  refusal **after** content ends the call: rewinding half an answer into another account would make the transcript lie
  about who wrote it.
- 429/402 and 5xx move on; 401/403 marks the account `needs-reauth` and propagates.

Round-robin pointers live in the process (`Map<'modelKey:tier', accountId>`, advanced synchronously). They are not seeded
from the ledger after a restart: fairness is not correctness, and one container per install means no cross-process state.

## Quota state

```sql
account_quota (account_id, model_key text NOT NULL DEFAULT '' /* '' = the account's own window */,
  state text CHECK (state IN ('ok','exhausted','unknown')), window text, resets_at timestamptz,
  source text CHECK (source IN ('meter','header','error','manual')), detail text,
  last_error text, last_error_at timestamptz, observed_at timestamptz NOT NULL, PRIMARY KEY (account_id, model_key))
```

`providers/quota.ts` reads what a response says: `retry-after`, `<vendor>-ratelimit-<bucket>-remaining: 0` (with its
`-reset`), `x-ratelimit-remaining-<bucket>: 0`, and the 429/402 statuses. Per-minute buckets are not exhaustion; only a
`retry-after`, an empty bucket or a refusal is written. A subscription that reports nothing is `unknown`, never `ok` — usable,
but not proof. An expired window needs no write: the skew treats it as open, and the next observation overwrites the row.
Reads are on demand (the Providers page, the router's decision), not a polling loop.

Each refusal also carries its **kind** (`QuotaObservation.refusal`), because the two are the same row and not the same
problem:

| what the provider said | kind | block |
| --- | --- | --- |
| `402`, `GoUsageLimitError`, `FreeUsageLimitError`, a body saying usage/quota/allowance/limit reached/billing | `quota` | its reset, or **15 minutes** with no hint |
| `429` whose body says rate limit / too many requests, or whose reset is within 2 minutes | `rate-limit` | its reset, or **60 seconds** with no hint |
| an empty bucket or a `retry-after` whose reset is within 2 minutes | `rate-limit` | its reset |
| a meter at 100 % | `quota` | its reset, or 15 minutes |

The body wins where it names one, so a `GoUsageLimitError` with a short hint is still the plan; the reset decides only when
the body says nothing. Nothing is stored about the kind: a rate limit's *short reset* is the record of it, which is why the
wait and the sentence decide from the same distance rule that classified the refusal in the first place. The one gap that
buys: a quota refusal carrying a short reset is waited out once by another session before it refuses again, in the right
words. A served call **clears** the row it was blocked by (`routing.clear`), so a throttle never outlives the reset it named
and never blocks the next message.

## Cost

`Usage.cost.total` arrives per call from pi-ai's catalog arithmetic and the ledger stores it (`usage_calls.cost_usd`); nothing
is recomputed on read. Three classes, distinguished **per account and model**:

| account | priced from | stored as |
| --- | --- | --- |
| metered (`api-key`) and OpenCode Go | the catalog's `input`/`output`/`cacheRead`/`cacheWrite`; Go's published prices are the plan's own unit | exact, `estimated = false` |
| other subscriptions (`openai-codex`, `anthropic` Max, `github-copilot`, `xai`, …) | the equivalent API price of the same model — the subscription does not bill per token | `estimated = true`, shown `~$0.004 est.` |

`providers/prices.ts` holds the OpenCode Go price table, and `prices.test.ts` fails when it disagrees with the installed
catalog, so an "exact" number cannot drift silently.

### The ledger

```sql
ALTER TABLE usage_calls ADD COLUMN account_id uuid REFERENCES provider_accounts (id) ON DELETE SET NULL,
  ADD COLUMN estimated boolean NOT NULL DEFAULT false, ADD COLUMN failovers integer NOT NULL DEFAULT 0,
  ADD COLUMN attempts jsonb NOT NULL DEFAULT '[]';
```

A call is attributed by the provider id the committed message carries (`<provider>~<account id>`); the attempts a call was
refused by are what the router journal keeps in memory and the recorder claims by (provider, model, time) — accounting
only, never replayed into a prompt. Budgets are unchanged in behaviour: `project_budgets` per project, UTC month, 80 % warning,
`409 BUDGET_EXCEEDED`, and the banner names how much of the spend is estimated.

### What one account spent

The same ledger read along its other column: `GET /provider-accounts/spend` groups this month's `usage_calls` by
`account_id` and answers `{ accountId, provider, label, calls, costUsd, estimatedCostUsd, pricedCalls }` per account. It is
a query, not a counter, and it is owner-scoped by joining `provider_accounts` rather than by trusting the column: a call
whose account is null — one whose account was removed, or one written before the column existed — is nobody's spend and
appears under no account. `estimatedCostUsd` is the part of `costUsd` the `estimated` flag marked, so the Accounts tab can
say "$1.50 this month · $0.50 of it estimated" without a second request.

`PUT /provider-accounts/:accountId` renames an account: `{ label }` only. The row's other columns, and the key with them,
are untouched, and the Accounts tab edits the label inline.

### Migration 48

```sql
ALTER TABLE agents DROP COLUMN IF EXISTS credential_id;
ALTER TABLE chat_threads DROP COLUMN IF EXISTS credential_id;
ALTER TABLE oauth_flows ADD CONSTRAINT oauth_flows_account_id_fkey
  FOREIGN KEY (account_id) REFERENCES provider_accounts (id) ON DELETE CASCADE;
```

Migration 42 moved the keys into `provider_accounts` and left two columns holding an id nothing reads: which account pays
is the model's route, so an agent and a conversation no longer name one, and both `credentialId` fields left the API with
them. The constraint is the opposite fix — a flow writes the account it created, so the row must go when that account does
instead of outliving it as a dangling uuid. `providers/model-id.ts` went with the legacy `provider/model` key shape it
existed for; the merged list is keyed `vendor:slug` (`providers/model-list.ts`).

## Tests

- `providers/model-list.test.ts` — five providers one row, the punctuation pair, the aggregator strip, two vendors apart,
  widest window, per-account prices, needs-reauth, sorting.
- `providers/routing.test.ts` — default policy, skip exhausted, skew, unknown never blocks, advance only when a whole tier is
  dead, `single` stops, round-robin wrap, one Extra-Usage attempt, backoff, the exhaustion payload.
- `providers/router-models.test.ts` — the facade is a `Models` to durable's type; a 429 before the first delta yields one
  continuous stream from account two; after a delta nothing is spliced; 401 does not fall over; the refusal sentence; six
  parallel sessions on one throttled account all answer after waiting the reset out; a served call clears the row.
- `providers/rate-limit.test.ts` — when a reset is worth waiting for, the cap and the rounds, the jitter's bound, the
  accounts a wait skips, and `pause()` ending on an abort.
- `providers/quota.test.ts` — header families, `retry-after`, meters, the backoff, `unknown` stays unknown, and the
  rate-limit/quota classification.
- `providers/router-models.postgres.test.ts` — the same router against a live `account_quota`: a throttle is stored, waited
  out, served and cleared; `GoUsageLimitError` refuses without a wait; an abort ends the call; a throttle that never lifts is
  refused once the cap is spent.
- `providers/prices.test.ts` — the Go table against the installed catalog.
- `routes/providers.test.ts` — add by key, no secret on the wire, the merged list, activation, the route round trip, removal,
  sign-in shapes, renaming an account without touching its key.
- `routes/account-spend.test.ts` — this month per account against a real server: the estimated split, an empty month, and a
  call whose account was removed.
- `usage/accounting.test.ts`, `usage/usage-repository.test.ts` — the estimated split and the new columns.

## Sources

- `@earendil-works/pi-ai@1.8.0`: `dist/models.d.ts`, `dist/auth/types.d.ts`, `dist/auth/oauth/*.js`,
  `dist/providers/data/*.json`.
- `@earendil-works/pi-durable@1.8.0`: `dist/harness/types.d.ts` (models option), `dist/harness/generation.js` (the model is
  resolved from the run's settings on every attempt).
- OpenCode Go plan shape and prices: <https://opencode.ai/docs/console/go/>, <https://opencode.ai/console/models>.
