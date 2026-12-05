---
title: Providers
description: Add an account for every model provider pi-ai supports, merge their models into one list, and see which secrets are checked before they are stored.
sidebar:
  order: 6
  label: Providers
---

Cake talks to model providers through `@earendil-works/pi-ai`, and offers every provider that library ships. You add an account once in **Settings → Providers** — a key or a sign-in — and its models join the install's one list. Which account pays for a call is decided by that model's route, not by a project.

## What can be added

Most providers are reached with an API key: Anthropic, OpenAI, Google, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together, Fireworks, Cerebras, Moonshot, Z.AI, Qwen’s token plans, MiniMax, Xiaomi, Cloudflare, Amazon Bedrock, Google Vertex, Azure, OpenCode and more. The provider list on the **Accounts** tab is generated from the installed pi-ai version, so an upgrade can add providers without a Cake change. Two providers have no API key at all — **OpenAI Codex** and **GitHub Copilot** are sign-ins — and the tab starts that flow for you.

## Settings a provider asks for

A login is a label, the key, and — only where the provider needs them — non-secret settings:

| Setting | Provider | Meaning |
| --- | --- | --- |
| Base URL | any, required on Azure | Send this login’s requests to a gateway, proxy or regional endpoint instead of the provider’s own address |
| Region | Amazon Bedrock | The AWS region the models are served from |
| Project, Location | Google Vertex | The Google Cloud project and region |
| Account ID | Cloudflare Workers AI and AI Gateway | The Cloudflare account |
| Gateway ID | Cloudflare AI Gateway | The AI Gateway requests are routed through |
| Deployment | Azure | The deployment name, when the resource uses one for every model |

Settings are validated when the account is saved: a base URL must be `http(s)` without credentials, query or fragment, and plain `http` is accepted only for a loopback address. A viewer never sees a secret: it is encrypted with the installation’s secret-box key and not returned by any route.

## How a key is checked

Cake proves a key against its provider before storing it, using the cheapest read that authenticates the same way the models do — a model list for OpenAI- and Anthropic-compatible APIs, a key or account endpoint for OpenCode, OpenRouter and Hugging Face. A rejected key, one the plan does not cover, and an unreachable provider are reported differently, because only two of the three are yours to fix.

Where no such read exists — Bedrock’s bearer token, Azure’s deployment, a Copilot token — the key is stored **unverified** rather than refused. That is deliberate: a wrong guess about an endpoint must never reject a key the provider would accept.

## Models

Adding an account loads the models that provider serves, from the installed pi-ai catalog, with context window, output limit, per-million prices and whether the model reasons. Every account's models are merged into one install-wide list — a model two accounts both offer is one row — and the **Models** tab says which accounts can pay for each model and in what order. A model with no route is not offered to an agent.

A model's key is `vendor:slug`, so two providers offering a model of the same name stay apart, and punctuation differences between catalogs join rather than duplicate. An agent names a model of that list; Cake refuses an unknown model when the profile is saved instead of failing on the first message.

## When a provider says wait

A provider's **rate limit** and a plan's **spent allowance** are treated differently, because they are not the same thing. A `Rate limit exceeded` answer with a reset a minute away is a pause: Cake waits for that reset — with a little jitter, so that sessions throttled together do not come back in lockstep — and asks again, up to five minutes per call. A gone allowance, a usage-limit error or a reset hours away is refused at once, and the sentence says which one it was: *rate-limited, retry in 45 s* or *out of allowance*. Stopping the run ends a wait immediately.

Six sessions on one key were enough to show the difference: the first burst was throttled for 45 seconds, and before this every one of them failed with "out of allowance" although the plan had plenty left.

## Subscriptions and sign-ins

pi-ai also knows subscription sign-ins — Claude Pro/Max, ChatGPT, SuperGrok, GitHub Copilot, Kimi Code, OpenRouter and Radius among them. Cake starts the two flows the providers need: a **paste** flow (**Anthropic**, **OpenAI Codex**), where the page shows the authorize URL and you paste back the code the provider displays, and a **device** flow (**GitHub Copilot**, **xAI**), where the page shows a code to enter at the provider's address and polls until it answers. A flow expires after fifteen minutes and can be used once. A token the provider later stops honouring turns the account to **needs re-auth**; adding the account again clears it.

## Renaming and spend

An account's label is only a name for you: the pencil on its row renames it in place, and nothing else about the account changes with it — the key, its models and its route stay as they are.

Each account's row also says what it was charged this month, read from the usage ledger: the total and how many calls it paid for. Where a subscription’s cost is the equivalent API price rather than a bill, the line adds how much of that total is estimated, so an exact figure and a guess are never presented as the same number.

## What usage shows

The usage panel lists one row per provider and billing kind. Two keys on one provider are two logins, so they share a row; a subscription allowance and a pay-per-token key never share one, because a plan’s dollars and a key’s list price are different currencies. The counters are summed from the usage ledger, which records one row per model call; before a project has spent anything they read zero, and a zero means “not recorded”, never “free”.
