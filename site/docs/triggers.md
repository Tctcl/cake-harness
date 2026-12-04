---
title: Triggers
description: Let Cake start work on its own — on a schedule, from a webhook, or when a release appears.
sidebar:
  order: 12
  label: Triggers
---

A trigger is work that arrives without a person. Something happens — a cron line comes round, a repository publishes a release, GitHub delivers a webhook — and Cake puts a message into a conversation as an agent, exactly as if you had typed it.

A trigger belongs to a project, or to no project at all. It does not belong to a workspace: the conversation a trigger opens runs where that project runs, the same as a conversation you start yourself.

## The panel

The Triggers tab in the sidebar lists every trigger you have, with its kind, its project, the agent it runs as, and what it is waiting for. From there you can enable and disable it, edit it, read the run history of one trigger, and delete it.

The list is not tied to the open conversation: triggers are yours, not a thread's.

## The three kinds

| Kind | Fires when | You set |
| --- | --- | --- |
| Webhook | something POSTs to the trigger's URL with its secret | nothing else |
| Schedule | a cron expression, read in a time zone, comes due | `cron` and `tz` |
| Release poll | a GitHub repository publishes a release Cake has not seen | `owner/name` and an interval |

A schedule is five fields — `minute hour day month weekday` — plus a time zone such as `Europe/Berlin`. A poll checks every 5 to 1440 minutes, 360 by default, and remembers the last release it saw (and GitHub's ETag), so an unchanged repository costs one request and fires nothing.

## The message

Write the message the way you would write one yourself, and put `{{field}}` where something from the event belongs. There is no template language beyond that: no conditions, no loops. A model reads the result and decides what it means.

| Kind | Fields |
| --- | --- |
| Webhook | `eventType`, `action`, `repo`, `sender`, `ref`, `title`, `url`, `payload` |
| Schedule | `scheduledFor`, `now`, `project`, `folder` |
| Release poll | `repo`, `tag`, `name`, `url`, `publishedAt`, `body` |

An unknown field renders as nothing, and a template that renders to nothing skips the run instead of spending a model request on an empty turn.

## New conversation or append

By default every fire opens its own conversation, titled after the trigger and the minute it fired. Select "Append to a thread" and the fires go into one conversation instead, which is what you want for a running log of one repository.

A fire is attributed in the transcript: it says which trigger delivered it and when.

## Webhooks

A webhook trigger has a secret, generated with it. Cake shows the secret and the delivery URL once, when the trigger is created, and never again — copy them then, or edit the trigger to replace the secret.

Every delivery must be signed: `X-Hub-Signature-256: sha256=` followed by the HMAC-SHA256 of the request body, computed with the trigger's secret. Anything else is refused, and a refusal says nothing about whether the trigger exists.

### A release through GitHub

1. Create a webhook trigger with the message `New release {{name}}: {{url}}` and set it to open a new conversation each time.
2. Copy the secret and the URL from the notice.
3. On the repository: Settings → Webhooks → Add webhook, paste the URL as the payload URL, choose `application/json`, paste the secret, and pick "Releases" as the event.
4. Publish a release. GitHub delivers, Cake verifies, and your agent gets to work.

## What happens under load

A trigger fires at most once per delivery and at most once per schedule slot, even if Cake is restarted in the middle or two instances run at the same time. A run interrupted by a restart is marked failed rather than repeated — you see it in the history instead of paying for it twice.

Two budgets cap a runaway trigger: 30 runs per hour for one trigger and 120 per hour for the whole install. A run that hits one is recorded as skipped, with the reason, so the history answers "why did nothing happen".

## Letting agents build triggers

Agents can create triggers themselves with the `trigger_create` tool: on a schedule, from a release poll, or as a webhook. The default approval policy asks before it — a trigger outlives the conversation that made it, which is not something to do silently. Approve once, or for the conversation, like any other tool call.
