---
title: Providers
description: Add a key for every model provider pi-ai supports, let its models reach a workspace, and see which keys are checked before they are stored.
sidebar:
  order: 6
  label: Providers
---

Cake talks to model providers through `@earendil-works/pi-ai`, and offers every provider that library ships. You add a key once in **Settings → Credentials**; a workspace then chooses which of those logins it may spend.

## What can be added

Most providers are reached with an API key: Anthropic, OpenAI, Google, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together, Fireworks, Cerebras, Moonshot, Z.AI, Qwen’s token plans, MiniMax, Xiaomi, Cloudflare, Amazon Bedrock, Google Vertex, Azure, OpenCode and more. The provider list on the credentials page is generated from the installed pi-ai version, so an upgrade can add providers without a Cake change.

Two providers are listed and cannot be added yet, with the reason shown on the page:

- **OpenAI Codex** is sign-in only; pi-ai offers no API key for it.
- **TypeSafe** serves structured classifiers in pi-ai, not chat models an agent could run.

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

Settings are validated when the credential is saved: a base URL must be `http(s)` without credentials, query or fragment, and plain `http` is accepted only for a loopback address. A viewer never sees a key: it is encrypted with the installation’s secret-box key and not returned by any route.

## How a key is checked

Cake proves a key against its provider before storing it, using the cheapest read that authenticates the same way the models do — a model list for OpenAI- and Anthropic-compatible APIs, a key or account endpoint for OpenCode, OpenRouter and Hugging Face. A rejected key, one the plan does not cover, and an unreachable provider are reported differently, because only two of the three are yours to fix.

Where no such read exists — Bedrock’s bearer token, Azure’s deployment, a Copilot token — the key is stored **unverified** rather than refused. That is deliberate: a wrong guess about an endpoint must never reject a key the provider would accept.

## Models

Adding a key loads the models that provider serves, from the installed pi-ai catalog, with context window, output limit, per-million prices and whether the model reasons. A workspace’s **Providers** tab allow-lists the models its agents may pick, or allows every model. **Refresh from providers** re-reads the catalog, so a model or price that changed in a pi-ai upgrade appears without re-entering the key.

Model ids are provider-qualified (`anthropic/claude-sonnet-5`, `openrouter/anthropic/claude-sonnet-5`), so two providers offering a model of the same name stay apart. An agent’s key must belong to the provider that serves its model; Cake refuses a mismatch when the profile is saved instead of failing on the first message.

## Subscriptions and OAuth

pi-ai also knows subscription sign-ins — Claude Pro/Max, ChatGPT, SuperGrok, GitHub Copilot, Kimi Code, OpenRouter and Radius among them. Cake does not start them yet: the flow needs a pending login session in the backend and a credential store that can be written back when a token is refreshed. Until that exists, those providers are listed with the reason, and an API key is the way to use them.

## What usage shows

The usage panel lists one row per provider and billing kind. Two keys on one provider are two logins, so they share a row; a subscription allowance and a pay-per-token key never share one, because a plan’s dollars and a key’s list price are different currencies. The counters are summed from the usage ledger, which records one row per model call; before a workspace has spent anything they read zero, and a zero means “not recorded”, never “free”.
