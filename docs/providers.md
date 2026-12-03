# Provider credentials, models and usage

How a workspace decides which credentials it may spend, which models an agent may
pick, and how Cake accounts for what was spent.

Status: **a slice is built, and it is accounted for.** `apps/backend/src/providers/`
stores a login as a `user_credentials` row of kind `provider`, proves the key against
its provider where the provider has an endpoint that can be read without a model call,
caches the model list pi-ai ships for that provider, and answers which logins and
models a workspace may spend through `/providers/*` and
`/workspaces/:workspaceId/providers`. **Every provider `@earendil-works/pi-ai` ships
can be added as a login** — 41 of its 43 entries are API-key providers, and the two
that are not are listed with the reason they cannot be added yet. OAuth/subscription
logins are listed and not built; pi-ai has no non-interactive flow for them.
`apps/backend/src/usage/` records one row per model call from the durable log, sums it
per workspace, model and agent, and enforces an optional monthly cap; `providers/usage`
answers those numbers grouped per provider and billing kind. The three allowance meters
of a subscription key are read on demand when a workspace's Usage tab asks — nothing is
stored, so nothing is stale. What is still deliberately not built: the credential
dimensions in their full shape (a budget belongs to a workspace here, not to a
credential), meter snapshots and polling, and the per-credential spend curve. Sources
are listed at the end; everything about OpenCode Go is from their documentation read on
2026-11-24.

## Why

Two questions that look like one but are not:

- **Which key pays for this request?** A store may hold three OpenCode Go keys
  and one Anthropic key. A workspace should be able to allow two of the Go keys
  and none of the Anthropic one, so a mistake in one workspace cannot spend
  another's budget.
- **What did the request cost?** A subscription meters dollars in windows; a
  pay-per-token key meters tokens. Both must produce one number, or the stats
  screen lies.

## Every provider pi-ai ships

The provider catalogue is read from the installed `@earendil-works/pi-ai`
(`builtinProviders()`), not kept by hand: a provider upstream adds is describable
without editing Cake, and one it drops leaves the catalogue with it.
`apps/backend/src/providers/catalog.ts` adds only what pi-ai does not say — which
settings a login needs, how the login is billed, and where a key can be proven.

Three auth shapes, of which one is built:

| shape | what it is | today |
| --- | --- | --- |
| **API key** | a pasteable secret, sometimes with a provider setting beside it | built for 41 providers |
| **Base URL** | the same key pointed at a gateway, a regional proxy or a self-hosted endpoint | built: `baseUrl` on any provider that takes it |
| **OAuth / subscription** | Claude Pro/Max, ChatGPT, SuperGrok, Copilot, Kimi Code, OpenRouter, Radius | not built: pi-ai’s flows all need an interactive prompt channel and Cake has no login session |

Two entries cannot be added at all, and say so on the page:

- **OpenAI Codex** is OAuth only; pi-ai offers no API key for it.
- **TypeSafe** is a structured-classifier provider in pi-ai: it lists no chat
  model an agent could run.

A login for a provider that needs more than a secret asks for it, and the fields
are validated with zod at the route edge
(`providerConfigOf` in `providers/catalog.ts`), unknown fields refused rather than
dropped:

| field | provider | read by pi-ai as |
| --- | --- | --- |
| `baseUrl` | any, required on Azure | the endpoint of every model of that login |
| `region` | Amazon Bedrock, required | `AWS_REGION`, and the models’ regional endpoint |
| `project`, `location` | Google Vertex, required | `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` |
| `accountId` | Cloudflare Workers AI and AI Gateway, required | `CLOUDFLARE_ACCOUNT_ID` |
| `gatewayId` | Cloudflare AI Gateway, required | `CLOUDFLARE_GATEWAY_ID` |
| `deployment` | Azure, optional | `AZURE_OPENAI_DEPLOYMENT_NAME_MAP` for every model of the login |

A `baseUrl` is stored in the clear next to the sealed key, so it may not be a
place to hide one: it is an `http(s)` URL, without credentials, query or
fragment, and plain `http` only for a loopback address. That is also how a
self-hosted OpenAI-compatible endpoint is reached — point a provider that speaks
the same API at it and its models use that address. pi-ai itself ships no Ollama
or LM Studio provider, so those are not in the catalogue.

### A key stored before this change

Before logins were generic, the only kind of provider row was OpenCode Go and it
carried the account email in a column of its own. The migration that added
`provider`, `config` and `billing` converts those rows in place rather than
leaving them to fail the new check: `kind` becomes `provider`, `provider` becomes
`opencode-go`, `billing` becomes `subscription`, and the email moves into
`config.email` — login metadata, not something the page asks for again, because
the account is the provider's to know. The sealed key is not touched, so every
converted key still opens to what was stored. Conversion runs before the new
constraints are added, which is why a database that already held an
`opencode-go` key migrates instead of refusing to start.

### Proving a key before storing it

A key is checked before it is written, so a mistyped or uncovered key is refused
on the page that took it. Which read proves a key is a property of the provider’s
chat API family (`providers/provider-client.ts`):

| family | read |
| --- | --- |
| OpenAI-compatible, Responses | `GET {base}/models` with `Authorization: Bearer` |
| Anthropic-compatible | `GET {base}/v1/models` with `x-api-key` and `anthropic-version` |
| Google Generative AI | `GET {base}/models?key=…` |
| curated | OpenCode Go’s `/usage`, OpenRouter’s `/key`, Hugging Face’s `/whoami-v2`, Mistral’s `/v1/models` |
| none | Azure, Bedrock, GitHub Copilot — the token is exchanged, signed, or sent to a deployment |

`200` means verified, `401` a refused key, `403` an entitlement, `429`/`5xx` a
provider problem. `404`, `405` and `501` mean "there is no probe here" and the
key is stored **unverified**: a wrong guess must never refuse a key the provider
accepts, so "validated where possible" is the rule and the answer says which it
was.

### Model ids are provider-qualified

Model ids are unique only within a provider — `openrouter` and `opencode-go` both
serve a `claude-sonnet-5` — so everything a workspace allows and an agent runs
names the provider: `anthropic/claude-sonnet-5`
(`providers/model-id.ts`, split on the first `/`, which a provider id never
contains). One flat allow-list stays unambiguous, and a key of another provider
cannot be selected to pay for a model it does not serve
(`AGENT_MODEL_PROVIDER_MISMATCH`).

### The catalog people read is pi-ai’s

Adding a login caches that provider’s chat models from the installed pi-ai
catalog: name, context window, maximum output, input and output price, and
whether it reasons. `POST /providers/refresh` re-reads every provider with a
login, so a model or a price that changed in a pi-ai upgrade lands without
re-entering a key. Nothing calls a provider to list models: the prices come from
the same place `Usage.cost` is computed, and the one dynamic provider (Radius)
refreshes through pi-ai’s own `refreshModels`.

A model that leaves the catalog stops being selectable; an agent still set to it
is refused at save rather than at the first message.

## Credentials belong to the store, workspaces allow a subset
Credentials already live in the store, encrypted with the `SECRET_KEY`-derived
key used for TOTP secrets (`apps/backend/src/auth/secret-box.ts`). What changes
is that a workspace names which of them it may use:

| table | columns |
| --- | --- |
| `workspace_credentials` | workspace id, credential id |

That is the whole mechanism: a workspace's usable models are the union of the
models its **allowed credentials** offer. Nothing about credentials is copied
into the workspace, so rotating a key in the store rotates it everywhere.

An agent then narrows further, inside the workspace's set:

| column on `agents` | meaning |
| --- | --- |
| `allowed_models` | provider-qualified ids (`opencode-go/claude-haiku-5-5`) the agent may run || `model` | the one it runs now |
| `thinking_level` | `off`/`low`/`medium`/`high`/`xhigh`/`max`, as the catalog names them |

The UI order follows from this: pick credentials for the workspace once, then the
agent screen offers only the models those credentials can serve. A model whose
credential is removed from the workspace stops being selectable; an agent running
it is refused at harness open with a message that names the missing credential
rather than falling back to something else. The refusal names the provider, so
"no Anthropic key reaches this agent" says which key to add.

## Two billing kinds, one accounting shape

Every provider **login** carries exactly one of two shapes, decided by the
provider and stored on the row (`user_credentials.billing`) so accounting never
derives it from an id later. There is no third, and no "unknown":

**`subscription`** — a fixed price buys an allowance measured in **dollars in
windows**. OpenCode Go’s plan keys and GitHub Copilot’s subscription token are
this kind.

- `plan` (`go`, `go-plus`, `go-teams`), `monthly_allowance_usd`;
- meters: `rolling` (5 hours), `weekly`, `monthly`;
- usage is reported by the provider as a percentage of the allowance, not as
  tokens.

**`metered`** — pay per token, no windows. An API key on Anthropic, OpenAI,
OpenRouter, Bedrock and the rest is this kind.

- `unit_prices` come from the model catalog (input, output, cache read, cache
  write, per million tokens, with tiered prices above a token threshold);
- usage is computed from token counts the response reports.

The distinction is not cosmetic: it decides what a "budget" is (a percentage of
an allowance versus dollars spent), which meter can refuse a request, and which
number the stats screen shows.

## OpenCode Go, concretely

**Three meters, one allowance.** The 5-hour limit is 20% of the monthly
allowance and starts with first use; the weekly limit is 50% and resets Monday
00:00 UTC; the monthly allowance resets with the paid period. Each model has its
own monthly dollar limit — the same allowance buys different amounts per model —
and every request reports what it counted.

**Usage endpoint.**

```bash
GET https://opencode.ai/inference/go/v1/usage
Authorization: Bearer <go-api-key>
```

```json
{
  "usage": {
    "rolling": { "status": "ok", "percent": 30, "resetsAt": "2026-11-21T15:00:00.000Z" },
    "weekly": { "status": "rate-limited", "percent": 100, "resetsAt": "2026-11-23T00:00:00.000Z" },
    "monthly": { "status": "ok", "percent": 50, "resetsAt": "2026-12-01T00:00:00.000Z" }
  }
}
```

`percent` is a whole number 0–100, `status` is `ok` or `rate-limited`, `resetsAt`
is ISO 8601. An invalid key answers `401`; a key the plan does not cover answers
`403` with `{ "type": "error", "error": { "type": "EntitlementError", ... } }`.
On Go and Go Plus the key is the subscriber's personal key or a service account
key; on Go Teams any member's personal key works.

**Models endpoint.** `GET https://opencode.ai/inference/go/v1/models` returns the
model list with metadata including each model's monthly usage limit. The local
catalog already carries the per-token prices
(`node_modules/@earendil-works/pi-ai/dist/providers/data/opencode-go.json`), so
Cake reads the model list from pi-ai rather than from this endpoint, and does not
read the monthly limits yet. The usage endpoint above is what proves a Go key
before it is stored.

**Exactness, stated plainly.**

| question | answer | how |
| --- | --- | --- |
| what did this request count against the allowance? | **exact, from the provider** — Go reports `opencode.allowance` per response | needs upstream support in `pi-ai`, which does not surface it today |
| what did this request cost at list price? | **exact arithmetic** — tokens × catalog price, and `pi-ai` already returns `Usage.cost` computed that way | `Usage` in `pi-ai/dist/types.d.ts:292` |
| how much of the month/week/5h is gone? | **exact, from the provider** — the three meters | read on demand by `usage/meters.ts`; not stored, not polled |
| what is left in the rolling window? | exact: `100 - percent` applied to that model's monthly limit ÷ 5 | derived |

So per-message dollars are available two ways and they should agree: the
provider's own allowance figure (authoritative) and tokens × catalog price
(computable today). Storing both turns the second into a reconciliation check for
the first.

## Recording usage

Built as `usage_calls` (`apps/backend/src/storage/postgres/schema.ts`, migration 34),
one row per model call:

| column | why |
| --- | --- |
| `conversation_id`, `entry_id`, `call_index` | the primary key: a replay of the same commit inserts nothing |
| `workspace_id`, `agent_id` | the two axes a workspace screen groups by; a sub agent's child conversation counts for the sub agent |
| `provider`, `model` | "what answered", and the axis a per-model breakdown needs |
| `input`, `output`, `cache_read`, `cache_write`, `reasoning` | `pi-ai`'s `Usage` already separates these; `reasoning` is a subset of `output` |
| `billed_tokens` | `Usage.totalTokens`, the unit a token budget counts |
| `cost_usd` at catalog price, written at the time | prices change; a row must not be recomputed later. `null` when nothing could price the call |
| `recorded_at` | the answering message's own timestamp, so a row says when it happened |

The write is a commit observer, not a hook in the client: `Harness` extends
`Session`, so `observeCommits()` publishes every stored entry for every
conversation in the log, chat and sub agent alike. The observer only queues —
`advance` runs synchronously inside the storage commit and may not block — and a
serialized writer resolves the conversation's workspace and agent, then inserts the
batch in one statement. `(conversation_id, entry_id, call_index)` is what makes the
reopen path safe: a second observation of the same entry is a no-op, never a second
charge. Attribution is read from `chat_threads` for a thread and from `delegations`
for a child conversation; nothing in this build creates an unattributed
conversation, and one is logged and skipped rather than guessed at.

Cost is written, not derived on read. A price change must not rewrite history, so
the row carries the numbers that were true when it happened — the same reason the
entry stores the model that answered.

**A zero is never a price.** `cost_usd` is `null` when the catalog could not price
the call, and the screens print "unpriced" instead of `$0`; the tokens are still
counted. Its complement, `pricedCalls`, is what lets a total say "2 of 3 calls have
no catalog price".

Two things this deliberately does not do yet: write `allowance_usd` (`pi-ai` does
not surface `opencode.allowance`), and keep meter snapshots. Both stay open below. The
billing kind is not in this ledger at all: it lives on the login
(`user_credentials.billing`), so a row's provider is joined to it rather than copied.

## Budgets

A workspace may set an optional monthly cap: dollars or tokens, in
`workspace_budgets`. There is no cap by default, and "no cap" is not "zero". The
window is the calendar month in UTC, and a token cap counts `billed_tokens`.

- At **80 %** the chat says so. Nothing is refused.
- At **100 %** a new turn is refused with `409 BUDGET_EXCEEDED`, and the chat offers
  to send that one message anyway (`budgetOverride` on the request, never
  remembered). Nothing else is admitted.
- A **run already going is never stopped**: the check happens before a turn is
  admitted, and killing a run would still pay for what it used and lose what that
  bought.

The check is a read of the month's spend from the ledger, so it is only as complete
as the ledger is: a row the writer could not store (the process died with the batch
in flight) is spend the cap cannot see. Pre-release that is accepted and written
down here, rather than repaired with a reconciliation pass.

## Where this plugs into the client
Four facts from `@earendil-works/pi-ai`, checked in `apps/backend/node_modules/@earendil-works/pi-ai/dist/types.d.ts`,
because they decide how much of this is configuration and how much is a fork:

1. **`StreamOptions.apiKey`** (types.d.ts:52) — the key can be passed per request, so
   "which credential pays" needs no environment variable and no process restart.
   Today `apps/backend/src/agent.ts` opens every stored login as its own provider
   (`<provider>~<credential id>`, `providers/stored-credentials.ts`) so a
   conversation’s model reference names the key that pays for it; a bare provider
   id answers the newest login on that provider, which is what a conversation
   written before per-key providers names. One workspace’s key per turn is still
   a routing decision Cake makes at open, not per request.
2. **`StreamOptions.sessionId`** (types.d.ts:144) becomes the `x-opencode-session`
   header (`dist/providers/opencode-headers.js`), which Go asks every client to send
   so it can route and cache per conversation. We pass nothing today, so every
   conversation looks like one anonymous stream and prompt caching is left on the
   table — which is a cost item, not a nicety. The conversation id is the right
   value, and it is already stable.
3. **Prices come from the catalog, tiers included.** `providers/data/opencode-go.json`
   carries `cost.input`, `cost.output`, `cost.cacheRead`, `cost.cacheWrite` and
   `cost.tiers` (`inputTokensAbove`), and `Usage.cost` is already resolved from them.
   So no price fetching at runtime, and no risk of our arithmetic drifting from
   theirs on tiered prompts.
4. **Cost is already summed per conversation.** `UsageTotals` in
   `apps/backend/src/agent.ts` carries `cost` alongside the four token counts,
   summed from the engine's usage ledger. It has no axis to group by, which is why
   the ledger is written per call with the workspace, agent and model on the row.

Because of (1) and (2), the credentials feature is a routing change: pick credential →
pass `apiKey` and `sessionId` → record what came back. Nothing in the client blocks it.

## The Go meters are admission control, and that is delicate

Two properties of Go make "refuse when the meter is full" wrong as stated:

**Extra Usage.** With it enabled, a `rate-limited` meter does not block — the request
continues against Console credits at list price. Whether it is on is a console
setting we cannot read. So a platform that refuses on `rate-limited` will refuse
turns the provider would happily serve, and the user who pays extra for exactly
that continuity pays for nothing. The right shape: **warn, do not block**, unless the
workspace says "stop at the limit" — a setting that exists precisely because the
answer lives in a console we cannot see.

**Granularity.** `percent` is a whole number, so on a $60 allowance one step is 60
cents. Snapshots cannot tell a $0.12 request from a $0.60 one; per-request dollars
have to come from the response (`opencode.allowance`) or from tokens × catalog
price. Snapshots draw the curve and prove the windows; they do not bill.

**Go Teams meters per member.** A credential's percentage belongs to the person who
owns that key, not to the workspace, so a workspace's allowances are listed per key
rather than summed: two members' 50 % are two windows, not one full one. That is why
the panel names each key, and why a per-credential budget does not exist yet — the
number a cap would count does not live on the workspace.

## Schema

Built (migrations 34 and 35), plus what the design still wants.

```sql
usage_calls                        -- one row per model call, written from the commit
  conversation_id, entry_id, call_index   -- primary key: a replay cannot double count
  workspace_id, agent_id            -- the axes a workspace screen groups by
  provider, model
  input, output, cache_read, cache_write, reasoning
  billed_tokens                     -- Usage.totalTokens, the unit a token budget counts
  cost_usd                          -- catalog price at write time; null when unpriced
  recorded_at

workspace_budgets                 -- optional: no row means no cap
  workspace_id, kind ('usd' | 'tokens'), amount, updated_at

user_credentials                  -- a provider login, built: migration 35
  provider text not null           -- the pi-ai provider id, e.g. 'anthropic'
  config jsonb                     -- validated non-secret settings, see the table above
  billing text not null            -- 'subscription' | 'metered'

-- designed, not built
provider_plan                     -- plan text ('go' | 'go-plus' | 'go-teams'),
                                  -- monthly_allowance_usd; null for metered
meter_snapshot                    -- one row per credential per poll:
                                  -- meter, status, percent, resets_at, fetched_at
```

Two choices here are the load-bearing ones. **The primary key on
`(conversation_id, entry_id, call_index)`** is what makes the write idempotent: the
log can publish an entry twice (a reopen re-observes it) and the second one is a
no-op instead of a second charge. **`cost_usd` stored, not derived** is what makes a
price change a price change rather than a silent rewrite of last month's bill — the
same rule that puts the model name on the entry that answered.

## What the stats show

Built:

- **Per turn:** `1.2k in · 340 out · $0.004` under each assistant line in the
  transcript, from the usage the message itself carries — no ledger read, so a long
  transcript is still one request.
- **Per conversation:** the Insights tab already derives calls, model spend, agent
  spend and the cost curve from the transcript; nothing was added to it, because the
  transcript is the exact source. The transcript line and the tab agree by
  construction: both read `Usage.cost.total` from the same messages.
- **Per workspace and per agent:** Workspace settings → **Usage**, from the ledger:
  this month's cost and tokens, the split by agent and by model, how many calls had
  no price, and where the cap stands. `GET /workspaces/:id/usage` serves it;
  `GET /workspaces/:id/providers/usage` serves the per-provider counters the right
  panel draws, now from the same rows.
- **Per key:** the three allowance meters, read through when that tab opens
  (`usage/meters.ts`) and never stored, listed per key with each window's percentage
  and reset time. A percentage proves a window and cannot bill a request, which is
  why the dollars above come from the ledger instead. A key the endpoint does not
  answer for is counted, not drawn as a full meter.

Not built, and why a static figure would lie if it were drawn from this:

- **Per credential:** the billing kind is on the login, so dollars per key can be
  summed from the ledger. A *cap* per key needs a place to write it, and a spend curve
  per key needs the allowance figure below; what exists instead is one cap per
  workspace and the plan's own percentages.
- **Across time:** the rows carry `recorded_at`, so dollars per day/week/month is a
  query rather than a spreadsheet — no screen asks it yet.

When a per-request allowance figure exists (`opencode.allowance`, which `pi-ai` does
not surface), it must reconcile with the meter delta observed between two reads, or
the screen has to say so. A discrepancy is displayed, not hidden — silent
disagreement between an estimate and a bill is worse than a visible gap.

**Two currencies, never blended.** `cost_usd` is list price; an allowance is what
the plan was charged, and a $10 plan buys $15 of usage on some models, so they are
different numbers on the same request. A single "total spend" that adds both would
be arithmetic over currencies. The rule, for the day a row carries an allowance:
a subscription's spend is reported in allowance dollars, a metered key's in list
dollars, a mixed workspace shows the two totals side by side and says which is
which, and no query ever sums across the billing kind. Today only the second kind
of number exists, so nothing is blended because nothing can be.

**Two refusals, kept apart.** A plan's meter is a percentage, and on Go a
`rate-limited` window does not necessarily block — Extra Usage may carry the request
on credits, and whether it is on lives in a console we cannot read. So a meter
**warns**: the Usage tab shows each window with its reset time and the chat says
nothing about it. What refuses a turn is the workspace's own monthly cap, where the
number is ours and the consequence is the user's own decision. That distinction is
the whole reason the budget lives on the workspace rather than being derived from a
meter.

## Open

- **Scope of the first implementation is API-key logins.** Every pi-ai provider
  that takes a key can be added; OAuth/subscription logins (Claude Pro/Max,
  ChatGPT, SuperGrok, Copilot, Kimi Code, OpenRouter, Radius) are listed with the
  reason they are not built. Building them needs a login session: a pending flow
  in the backend, a device code or URL delivered to the page, and a credential
  store that can be written back when pi-ai refreshes a token — which the current
  read-only `CredentialStore` deliberately refuses.
- **`opencode.allowance` is not surfaced by `pi-ai`.** Reading it means either an
  upstream change to `@earendil-works/pi-ai` (report the field alongside `Usage`)
  or a second reader of the raw provider response, which would mean bypassing the
  client. Until one of those lands, per-message dollars are computed at list price
  and reconciled against meter deltas.
- **A cap is only as trustworthy as the ledger.** The monthly ceiling is enforced
  from `usage_calls`, and a row lost with the process (the writer died with a batch
  in flight) is spend the cap cannot see. Pre-release this is accepted; making it
  exact means either writing inside the durable commit (which `advance` forbids) or
  a reconciliation pass that reads the transcripts back.
- **One cap, one unit.** A workspace with both a subscription key and a metered one
  cannot express "stop at $20 of list price *and* $60 of allowance" — the second
  number does not exist on a credential row yet.
- **Where persistence of a meter would live.** Reading on demand needs no timer and
  cannot go stale, and that is what is built. A spend *curve* inside a window needs
  snapshots: a timer in the backend process is the obvious answer and dies with the
  process; a durable task saves the timestamp but needs the alert path to be
  idempotent.

## Sources (read 2026-11-24)

- Go plans, limits and the usage endpoint: <https://opencode.ai/docs/console/go/>
- Usage endpoint documented upstream: <https://github.com/anomalyco/opencode/pull/65455>
- Pay-as-you-go prices: <https://opencode.ai/console/models>
