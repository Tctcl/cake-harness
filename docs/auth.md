# Sign-in and the single account

Cake is single-user. An install has exactly one account — the seeded owner
(`00000000-0000-4000-8000-000000000001`) — and this document is about how that
person signs in and what protects the account.

There are no users to manage and no roles: a session is the whole check. Every
route but the public ones (`/health`, `POST /auth/login`, the environment
bootstrap pair and the `/s/` share links) answers `401 auth.unauthenticated`
without a cookie.

## How the one account gets its password

A fresh database has the owner row, but nobody can sign in through it: the
password hash is `NULL`, so `/auth/session` and `/auth/login` both answer `401`.

`node dist/bootstrap-admin.js <username>` (password on stdin) is what gives it a
name and a password. `deploy/install.sh` runs it once inside the app container
and writes the generated password to a root-only file. An owner that already has
a password is left alone (`exists`), so re-running the installer never resets a
password the owner has since changed.

That is the only account operation there is. Recovering a lost password means
resetting the row and running `bootstrap-admin.js` again, which is why the
installer keeps the file root-only.

Ownership is a column, not a permission: `projects`, `chat_threads`, `agents`,
`environments`, `user_credentials` and the rest carry an `owner_id`. The
column stays even though there is one owner, because it is cheap and it keeps
every row attributable.

## Sessions

| | |
| --- | --- |
| Cookie | `cake_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `TRUST_PROXY=true` and the request is https |
| Token | 32 random bytes, base64url; only its SHA-256 is stored in `sessions` |
| Lifetime | 30 days, sliding — `last_seen_at` is written at most once a minute |
| Ends | logout, password change, removing the second factor, or the installer setting the password |

Sign-in is `POST /auth/login { username, password }`. Passwords are hashed with
`scrypt` from `node:crypto` (per-password salt, `timingSafeEqual` comparison), so
there is no native dependency to keep current. A wrong username and a wrong
password answer identically, on purpose, and take as long: an unknown username is
still checked against a throwaway hash.

Ten failed sign-ins from one address within fifteen minutes answer
`429 auth.too_many_attempts` with `Retry-After` until the window passes
(`auth/login-throttle.ts`, in memory: one process serves an install). The address
is the one Fastify resolves, which is the client's own address only when
`TRUST_PROXY=true` makes it believe `X-Forwarded-For`. The production compose
file sets it, because Traefik is in front.

Passwords are 12 to 200 characters. Anything else answers
`400 auth.invalid_password`.

The client calls `GET /auth/session` on boot; it answers the same shape as
`GET /me` — `{ id, name, username, pending }` — so a reload does not guess.

## Half-signed-in sessions

A session row has `authenticated_at`. While it is `NULL` the session can reach a
few routes that finish signing in and nothing else — every other route answers
`401 auth.pending`. Two conditions leave a session in that state, in this order:

1. `pending: 'totp-setup'` — the install requires a second factor and this
   account has none. Reaches `POST /auth/2fa/setup` and `POST /auth/2fa/enable`,
   which is how it finishes signing in; the account screen is behind the gate, so
   that pair over the API is the only way through.
2. `pending: 'totp'` — an enrolled second factor has to be presented. Reaches
   `POST /auth/2fa/verify`, and the app's second-factor form uses it. A new
   enrolment is refused with `409 auth.no_step`, because replacing the secret is
   the one way past the factor this session already has.

`GET /account/second-factor` answers `{ enabled }`, which is how the account
screen knows whether to draw the enrolment form or the form that turns it off.

The state is computed from the rows rather than stored, so changing the policy
takes effect at the next sign-in without a migration.

## Second factor

TOTP (RFC 6238) via `otpauth`, 6 digits, 30 second period, one step of drift.
`POST /auth/2fa/setup` answers the base32 secret and an `otpauth://` URI; the
account is only considered protected after a code from it comes back to
`POST /auth/2fa/enable`.

The secret is sealed with AES-256-GCM under `SECRET_KEY` before it is stored, so
a database dump on its own is not a second factor as well. `SECRET_KEY` is
generated once by `install.sh` and must never be regenerated: a new key cannot
open what the old one sealed, and every enrolled authenticator is lost.

The second factor is turned off with the password, because the thing being
weakened protects that very account.

Whether a second factor is required at all is one install-wide setting,
`requireTwoFactor`, written through `PUT /settings` and switched in
**Settings → Account**. Turning it on cannot lock anyone out: an account with no
enrolment is taken through `totp-setup` at its next sign-in, and the two routes
that finish that enrolment are the ones its half-signed-in session may reach.

## There is no permission model

Every route used to be either signed-in-only or marked
`config: { permission }`, and roles held those permissions. All of it is gone:
migration 40 drops `roles`, `role_permissions` and `user_permission_overrides`
along with the `role_id`, `disabled` and `must_change_password` columns on
`users`, and deletes every `users` row that is not the owner. A second account
could never be created through the product, so no data hangs off one.

`apps/backend/src/plugins/actor.ts` checks one thing now: that a session
resolved. Ownership is what decides who may read a row, and it is a column on the
row rather than a boolean someone granted.

Adding people back is a different feature, not a switch. It needs ownership per
request — the actor's id has to reach the handlers instead of the captured
`ownerId` — a user list, and whatever model replaces roles.

## Rules that protect the install from itself

- `SECRET_KEY` is required in production; development derives a throwaway one and
  says so once.
- `bootstrap-admin.js` refuses a username of the wrong shape
  (`400 auth.invalid_username`) and a password under twelve characters
  (`400 auth.invalid_password`), and writes nothing when either fails.
- Setting the owner's password for the first time drops every session there is.
- Changing the password or removing the second factor drops every other session
  of the account; the one that made the change stays signed in.

## The public surface

Exactly one prefix answers without a session: `/s/`. It is the share links — an
artifact, or a conversation and whatever its link was allowed to show — and it
is a bearer-capability surface, not a reduced one:

| Route | Answers | Session |
| --- | --- | --- |
| `GET /s/:token` | the SPA's share page (the built `index.html`) | none |
| `GET /s/:token/data` | only the shared target, as JSON | none |
| `GET /s/:token/content` | an artifact share's bytes under its token | none |
| `GET /s/:token/artifacts/:artifactId/content` | one file a conversation share carries | none |

How it is kept narrow:

- The routes carry `config.public`, which is the one thing the actor hook in
  `plugins/actor.ts` reads before it looks for a cookie. Nothing else is public:
  the built SPA files and `/health`.
- A token is 32 random bytes as base64url (43 characters). Its shape is checked
  before the database is touched, so walking `/s/` costs a regular expression per
  request. Unknown, revoked and expired tokens all answer
  `404 SHARE_NOT_FOUND`, so a probe cannot tell a link that existed from one
  that did not.
- **What a link shows is a scope stored on the row, and the resolver filters by
  it** (`sharing/scope.ts`, `sharing/api.ts`). The messages are always part of a
  conversation share; tool calls, sub agents with their transcripts, and the
  files the conversation sent are each on or off, and a file can be left out by
  id. An absent key in the JSON is a part the link does not carry — not a
  field the page hides.
- The view is built from the link alone. An artifact share answers five fields —
  name, type, size, creation time — and never its id. A conversation share
  answers a title and `{ id, role, text }` lines: the reduction happens in
  `sharing/shared-message.ts`, before anything is serialised, so thinking,
  context lines (which carry the system prompt), job and check results and
  switch markers cannot reach a page whatever the scope says.
- A conversation share may name the ids of the files its scope carries — those,
  and no other: the file route looks the id up through an owner-scoped,
  conversation-scoped artifact read, so a file of another conversation, another
  owner's file and a file the link left out all answer the same 404. Nothing else
  of the conversation's machinery — no thread id, no artifact id, no sub agent
  worktree — appears.
- Every response sets `X-Robots-Tag: noindex, nofollow, noarchive`, a
  `Content-Security-Policy` of `default-src 'none'` with `script-src 'self'`,
  `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`. The page
  body is cached with `no-store`, because a link dies before its bytes do.
- Requests are limited per client address in this process: 60 a minute, then
  `429 SHARE_RATE_LIMITED` with `Retry-After`. One instance serves an install, so
  there is no second counter to keep in step.
- Creating, changing and revoking a link are ordinary authenticated routes.
  Ownership is checked where the target is read: artifacts are read through a
  repository scoped by owner, so a file of another owner is not found, and a
  conversation is compared against its thread's `owner_id`
  (`403 SHARE_TARGET_FORBIDDEN`). `GET /shares`, `PATCH /shares/:id` and
  `DELETE /shares/:id` are scoped to the caller in the same way, and a revoked
  link cannot be edited back to life.

The share page itself is a route of the SPA, not a second build: `main.tsx` reads
the path and loads the page instead of the app shell, so a visitor without a
session never mounts the conversation list, the projects or the panels.
