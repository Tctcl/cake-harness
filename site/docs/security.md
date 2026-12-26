---
title: Security internals
description: How Cake separates people, stores keys, checks approvals and limits workers.
sidebar:
  order: 3
---

This page explains the mechanisms. For the simple version, see [approvals and safety](https://candleon.top/docs/safety/) in the user guide.

## Accounts

Accounts are created by invite only. Every row, key, note and worker belongs to a user ID, and every query filters by it. Sharing a project shares its chats, notes and pages. It never shares keys or workers.

The first account on a new server needs a setup token from the Hub's log, so nobody else can claim the server first.

## Keys

API keys are encrypted with AES-256-GCM. The encryption key is derived from `CAKE_MASTER_KEY` with HKDF, separately for each user, and the user ID is part of what is authenticated. A stored value can't be decrypted for another user. The code is in [`crypto.ts`](https://github.com/Tctcl/cake-harness/blob/main/apps/hub/src/security/crypto.ts).

Whoever runs the server has the master key and the database, so they can read what is on it. Cake protects users from each other, not from the owner of the machine.

## Approvals

Every tool call goes through one gate, no matter if it comes from Cake's agent, a coding tool, an MCP server or a subagent. The code is in [`approval-gate.ts`](https://github.com/Tctcl/cake-harness/blob/main/apps/hub/src/security/approval-gate.ts).

- **The mode sets the limit.** Ask can't act, Plan can only read, Build can read, write and run commands. Automatic approval doesn't raise that limit.
- **An approval belongs to one exact call.** The Hub hashes the tool name and its arguments. The answer has to carry the same hash, so the arguments can't change between the question and your yes.
- **Decisions are saved first.** The Hub stores the answer before the agent goes on, and then removes the question on your other devices.

## Untrusted text

Websites, files, tool output and guests can contain text that looks like an instruction. Such text can influence what a model suggests, but permissions are checked outside the model, and no text can change them.

## Shared links

A link to a chat contains a long random token. Unknown, expired and revoked links all answer with the same 404. Guests never see keys, system prompts or worker details, and they can't approve anything.

## Workers

A worker checks each request against its [local policy](../workers/#local-policy), even if the Hub has already allowed it. **Revoke** closes the connection and stops what is running. **Pause All** stops all runs on all workers.

## Report a problem

Please don't open a public issue. Write to [security@tctcl.de](mailto:security@tctcl.de) or use the private report on [GitHub](https://github.com/Tctcl/cake-harness/security/advisories).
