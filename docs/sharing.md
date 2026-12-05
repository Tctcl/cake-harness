# Sharing

A share link opens one conversation, or one artifact, for somebody with no account
and no way into the rest of the install. This document is the contract of that
signed-out surface: what a link may carry, what a request for one is allowed to
read, and what a chat client is told about it before anybody opens it.

`apps/backend/src/sharing/` holds the implementation, `apps/backend/src/routes/`
the routes (`public-share.ts` for the signed-out page and its data, `shares.ts`
for the owner's own list), `apps/frontend/src/components/share/` the dialogs and
the page the link renders.

## The link

A link is a row in `share_links`: a kind (`conversation` or `artifact`), the id of
the thing it opens, the scope it was created with, who created it, when, and when
it expires. The token itself is 32 random bytes, base64url — the only thing
standing between a stranger and the contents, because the URL is the whole
credential.

A conversation link names a thread. An artifact link names one artifact. Ownership
is checked when the link is created, not on every read: the public read has no
session to check with, which is exactly why resolving a token answers nothing but
the view the row allows.

## The scope

A conversation link always carries the conversation's words — a person's lines and
the agent's answers, as text — and everything else is a choice the owner made:

| Part | Key in `scope` | Default |
| --- | --- | --- |
| Tool calls, with arguments and results | `toolCalls` | off |
| Sub agents, each with the words of its own transcript | `subagents` | off |
| The files the conversation sent, minus `excludedArtifactIds` | `artifacts` | off |

The scope is one `jsonb` document, read whole with the row and never queried by
field. Whatever the scope, a shared conversation never carries thinking blocks,
compaction lines, background-job results, the system prompt, the offered tools, the
project, the environment, the agent, the model, or anything from another
conversation. Redaction happens where the view is built
(`sharing/shared-message.ts`, `sharing/conversation-share.ts`), before anything is
serialised, so a renderer cannot bring back what was dropped.

The scope is filtered on every read (`sharing/api.ts`), not baked into a stored
copy: editing a scope changes what a URL somebody already holds shows, which is why
an edit keeps the token and a revocation is the only way to make a URL dead.

## The routes

| Route | Answers |
| --- | --- |
| `GET /s/:token` | The SPA's `index.html`, with that share's link-preview tags in its head |
| `GET /s/:token/data` | The public view as JSON |
| `GET /s/:token/content` | An artifact link's bytes |
| `GET /s/:token/artifacts/:artifactId/content` | One file a conversation link carries |

All four are marked `public`, so the session hook never runs for them, and all four
carry the same headers: `X-Robots-Tag: noindex, nofollow, noarchive`, a
`Content-Security-Policy` that allows this origin and its own images and nothing
else, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and
`Cross-Origin-Resource-Policy: same-origin`. A share is not indexed and not framed;
that is not changed by link previews, which are a card, not an index entry.

Requests are limited per client address, sixty a minute, counted before the token
is looked at — walking tokens is what that stops, not a person reloading a page.
The page, the data and the bytes all count against the same window.

A token that is unknown, one that expired and one that was revoked answer exactly
the same 404. There is no page saying "this link was revoked", so a scanner cannot
tell the three apart.

## Link previews

A pasted share link has to show what it opens in Discord, WhatsApp, Slack, Telegram
and iMessage. None of them runs JavaScript, so the Open Graph tags cannot come from
the bundle: `GET /s/:token` answers `index.html` **with the share's tags inserted
into `<head>`**. The file is read once at startup (`src/static.ts`); the insertion
happens per request, and every value is escaped for an HTML attribute.

`apps/frontend/index.html` wraps its site-wide defaults in
`<!-- social-meta:start -->` … `<!-- social-meta:end -->`, and a share page
replaces that whole block, so a page holds one `og:title`, never the app's and the
share's. A build without the markers gets the tags before `</head>` instead, which
still answers a crawler.

| Tag | Value |
| --- | --- |
| `og:type` | `website` |
| `og:site_name` | `Cake` |
| `og:title` | The conversation's title, or the artifact's name; `Shared conversation` / `Shared file` when there is none |
| `og:description` | The first 200 characters of the conversation's own words, or a file's type and size |
| `og:url` | `<PUBLIC_URL>/s/<token>` |
| `og:image` | `<PUBLIC_URL>/og-image.png`, or an image artifact's own `/s/<token>/content` |
| `twitter:card` | `summary_large_image` |

Every value comes from the public view the link already shows, so a card can never
say more than the page it describes: the description is built from the messages —
the part every link carries — and never from tool output, a sub agent, or a file the
scope left out, and it never names the project, the environment or the agent prompt.
The origin is the one configuration already had (`PUBLIC_URL`, then `DOMAIN`, then
the loopback address): `sharing/link-preview.ts` builds both absolute URLs from it,
and there is no second variable to keep in step.

The card image is one committed 1200×630 PNG, `apps/frontend/public/og-image.png`,
built from the Cake mark on `#FFF8EF` with the wordmark in `#b94d2c` and generated
once with a headless browser; it is not generated at runtime. Living in `public/`
puts it at `/og-image.png` in the build, where the static mount already answers it
to anybody — no session, and none of the share route's headers, so nothing stops a
crawler fetching it.

Revoking a link takes its page and its card with it: the page is a 404 with no tags
in it, and an image artifact's card URL is gone with the token.

## Reading the code

- `sharing/api.ts` — creating, editing, revoking and resolving; the only place a
  token becomes a view.
- `sharing/scope.ts` — the scope document, strict when writing, forgiving when
  reading an older row.
- `sharing/conversation-share.ts`, `sharing/shared-message.ts`,
  `sharing/shared-transcript.ts` — the reduction from a transcript to what a link
  may carry.
- `sharing/share-token.ts` — the token's shape and minting.
- `sharing/public-rate-limit.ts` — the per-address window.
- `sharing/link-preview.ts` — the card: title, description, image, and the tags the
  page is served with.
- `routes/public-share.ts` — the four public routes; `routes/shares.ts` the
  owner's.
