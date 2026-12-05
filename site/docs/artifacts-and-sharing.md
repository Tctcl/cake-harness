---
title: Artifacts and sharing
description: Send files from a conversation, preview and download them, and share one artifact or one conversation with a link that needs no account.
sidebar:
  order: 10
  label: Artifacts and sharing
---

An artifact is a file an agent hands to you: a screenshot, a chart, a log, a report, a patch. Cake copies it into the conversation, so the card and the download keep working after the container that produced the file is gone.

Share links are the other half. A link opens exactly one artifact, or one conversation and exactly the parts of it you chose — for somebody who has no account and no way into the rest of your install.

## Sending an artifact

The agent uses the `artifact_send` tool. It takes either a path inside `/home/dev/workspace` or the text itself, plus the name the card shows:

```text
artifact_send { path: "reports/coverage.png", name: "coverage.png" }
artifact_send { content: "# Weekly report\n\nAll checks pass.", name: "weekly.md" }
```

- A path is read through the same environment the other file tools use, and it must stay inside `/home/dev/workspace`. The bytes are copied; editing the file afterwards does not change what the conversation holds.
- An artifact holds **at most 25 MiB**. A larger file is refused with the limit and the actual size in the message, so the agent can shrink or split it rather than retrying.
- The type is recorded from the file's own signature where that is known — PNG, JPEG, GIF, WebP, PDF — and from the extension otherwise. That is what decides the preview.
- The tool is only offered in a conversation that runs a container: without one there is no tree to read from, so there is no `artifact_send` either.

Sending twice makes two artifacts. Nothing is overwritten.

## Reading one

An artifact appears in the transcript as a card in place of the tool call that sent it, and in the conversation's **Info** tab under **Artifacts**. Both show the name, the size and a **Download**.

| Type | Preview |
| --- | --- |
| Images (PNG, JPEG, GIF, WebP) | drawn in the card |
| Markdown and text | the first part of the text, markdown rendered |
| PDF | a download, because the bytes are served sandboxed |
| Anything else | name, size, download |

The preview is not a second copy: it is the same URL the download uses, served by the backend with the recorded type.

## Sharing one artifact

Select the share button on an artifact's card, choose how long the link should last — an hour, a day, seven days, thirty days, or until you revoke it — and copy the URL. The link is `https://your-host/s/<token>`.

## Sharing a conversation

Sharing is a conversation's own business, so it lives on its row in the sidebar. Right-click a conversation — or use the **⋯** button that appears on hover — and the menu offers **Rename**, **Share…**, **Manage sharing…** and **Archive**.

**Share…** asks what the link may show before it makes one:

| Part | Choice |
| --- | --- |
| Messages | always included — your lines and the agent's answers, as text |
| Tool calls | on or off, with each call's arguments and output |
| Sub agents | on or off, each with the words of its own transcript |
| Artifacts and files | on or off, and then each file the conversation sent can be left out on its own |

Then choose how long the link should last — an hour, a day, seven days, thirty days, or until you revoke it — and copy the URL. The link is `https://your-host/s/<token>`.

What was ticked is what the page holds: the backend stores the scope with the link and filters by it on every read, so a part that was not chosen is absent from the page and from the JSON behind it. A file that was left out answers 404, exactly like one that does not exist.

Whatever the scope, a shared conversation never carries thinking, compaction lines, background-job results, the system prompt, the offered tools, the project name, the agent, the model, or anything from another conversation.

**Manage sharing…** lists the live links to that conversation — what each one shows, when it was made, when it expires and its URL — with **Copy**, **Edit scope** and **Revoke**. Editing a scope keeps the URL somebody already has; revoking kills it at once, so the next request for that page is a 404.

## What a share page is

A share page is a document, not a session:

- it is served without a session cookie being read, and it sets `X-Robots-Tag: noindex` and a strict `Content-Security-Policy`;
- the files it carries are served sandboxed — their bytes get their own policy, `sandbox` without `allow-scripts`, so a shared HTML or SVG file is inert and cannot act as Cake. Images, text and Markdown still preview; a PDF downloads instead, because a sandboxed page cannot draw one everywhere;
- it links back into nothing: no conversation list, no project, no settings, no way to another share;
- requests to it are limited per client address, sixty a minute;
- a token that was revoked, one that expired and one that never existed answer the same 404, so a page saying "this link was revoked" cannot be told from a page saying "there is no such link".

Anyone who has the URL can read what it names. Treat a share link like a pasted document: the only thing standing between the link and its contents is the randomness in the token (32 bytes, base64url).

## Link previews

Paste a share link into Discord, WhatsApp, Slack, Telegram or iMessage and it arrives as a card: the conversation's title or the file's name, the first line of the conversation (or a file's type and size), and one Cake image.

The tags are in the HTML the page answers with, because none of those clients runs JavaScript. What the card says is what the page shows and nothing else: the excerpt comes from the conversation's own words, never from a tool call, a sub agent or a file the link's scope left out, and never from the project, the environment or the agent. An image artifact is its own card; every other Cake URL carries a card for the site.

A preview is not indexing: the page keeps `noindex`, and revoking a link takes its card with it.

## Revoking

Settings → **Shared links** lists every live link you created, what it opens, when it expires, and its URL. A conversation's own links are also one menu item away, under **Manage sharing…** on its row in the sidebar. **Revoke** kills a link immediately: the next request for that page is a 404.

Revoking a link does not delete the artifact or the conversation, and deleting either one leaves the link pointing at nothing — which also answers 404.

## Limits and what is stored

| | |
| --- | --- |
| Artifact size | 25 MiB |
| Where the bytes live | Postgres, in a table of their own beside the artifact's metadata |
| Link lifetime | 1 hour to 365 days, or until revoked |
| Messages per shared conversation | every one the conversation has |
| Token | 32 random bytes, base64url |
