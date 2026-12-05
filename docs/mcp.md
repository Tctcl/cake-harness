# MCP servers, their auth methods, and Settings → MCP

Cake speaks the Model Context Protocol over stdio and streamable http. What a
grant means is in [`docs/agents.md`](./agents.md); this page is the
catalog behind it: how a server is described, how it authenticates, and who may
reach it.

## One catalog, three kinds of row

A server is described **once for the install**, not once per project. Every
container of an install runs the same image with the same `/workspace`, so a
server's command, working directory and literal variables mean the same thing in
each of them. Which project may use which server lives in the link tables instead.

| table | what a row is |
| --- | --- |
| `mcp_servers` | name, description, icon, transport, and either `command`/`args`/`cwd`/`env` (stdio) or `url` (http) |
| `mcp_server_auths` | one way of authenticating one server: `none`, `key`, `bearer`, `oauth` or `env`, plus a client registered by hand for `oauth` |
| `project_mcp_exclusions` | a project hid a server from its own conversations |
| `project_mcp_auths` | the auth a project's runs use when the agent named none |
| `agent_mcp_servers` | an agent was granted a server, and the auth its runs use when it named one |

An agent's grant is resolved against the project a run happens in: a server that
project excludes is not offered to that turn. A global agent (one with no project of
its own) carries its server grants everywhere, so its editor stores them without a
project check and each run intersects them with the servers of the project the
conversation is in. A grant is never pruned: archiving the server or hiding it in
the project leaves the row in place, so the agent's editor marks the grant
**unavailable** and names the reason in the badge's tooltip.

`mcp_server_auths` holds no cleartext: the secret, the OAuth material and the
client secret of a hand-registered client are sealed with the install's
`SECRET_KEY`, the same box `user_credentials` uses, and a read over HTTP answers
`hasSecret`/`hasClientSecret` rather than the value. The client ID is not a secret
and is read back, because the sign-in needs it. A server is archived
rather than deleted while anything still names it; the delete route refuses with
`CAPABILITY_IN_USE`.

The migration that introduced this shape (version 41) dropped the older
per-group `mcp_servers` definition rather than converting it: its names were unique
per group, the new table's are unique per owner, and MCP rows are staging data. The
enable list followed the same route in version 47: a group's enablement became the
project's exclusions, and its default auth became `project_mcp_auths`. `user_credentials` — including the GitHub token — is not
touched.

## The five auth methods

| kind | http | stdio |
| --- | --- | --- |
| `none` | nothing | nothing |
| `bearer` | `Authorization: Bearer <secret>` | `MCP_CREDENTIAL=<secret>` |
| `key` | `<header_name>: <secret>` | refused — a header is not a variable |
| `env` | refused — a variable is not a header | `<env_name>=<secret>` |
| `oauth` | `Authorization: Bearer <access token>` | refused — a grant is an http one |

A row is checked against its server's transport when it is written
(`MCP_AUTH_INVALID`), and again before a run uses it (`MCP_AUTH_UNUSABLE`). The
one table lives in `apps/backend/src/mcp/auth-resolution.ts`, so a run, a test and
this page cannot drift.

## Which auth a run uses

First hit wins:

1. the agent's `agent_mcp_servers.auth_id`;
2. the project's `project_mcp_auths.auth_id` for that server;
3. the server's only auth method;
4. no auth at all.

Several methods and neither of the first two answered is **ambiguous**, and the
run refuses with `MCP_AUTH_AMBIGUOUS` naming the server rather than guessing who
pays. A `none` row is a real method: "no auth" is a choice the UI shows, not an
absence.

## Signing in to an OAuth server

An `oauth` row is completed in the browser, with nothing hardcoded per server:

1. an unauthenticated call to the server reads `WWW-Authenticate:
   Bearer resource_metadata="…"`;
2. that RFC 9728 protected-resource metadata names the authorization server;
3. its RFC 8414 metadata (or `openid-configuration`) gives the endpoints;
4. RFC 7591 dynamic client registration registers this install, when the
   authorization server offers it. A server that does not is signed in with the
   client ID — and optional client secret — someone registered with it by hand,
   which the auth row keeps sealed (migration 49). With neither, the route answers
   `MCP_OAUTH_NO_REGISTRATION` rather than pretending;
5. the browser is sent to the authorization endpoint with **PKCE S256**, the
   RFC 8707 `resource`, the scopes the metadata advertises, and a redirect to
   `/settings/mcp`;
6. the code comes back as a query on that page (or is pasted into the sign-in box
   the same page shows), and the token endpoint answer is sealed onto the row.

`mcp_oauth_flows` holds the attempt between those steps: the state, the sealed
verifier and the redirect, for fifteen minutes, deleted as it is consumed. The
redirect needs an absolute origin reachable from the browser, which is
`PUBLIC_URL`, then `DOMAIN` over TLS, then the loopback address the backend
listens on.

An access token that has expired is renewed before the call, and a call the server
refuses with `401` is retried once after the same renewal: `grant_type=refresh_token`
against the token endpoint discovery found, with the client the sign-in used. A
rotated access and refresh token are sealed back onto the row. Only one renewal per
row runs at a time, so a rotating refresh token is not spent twice by two calls
starting together.

A renewal the server refuses marks the row `needs-reauth`: the run reports that the
server cannot be used and the section offers "Sign in again". Clients registered by
hand may have no refresh token at all — a `client_credentials` grant answers
without one — and then the row is marked the same way.

## Settings

Settings has real URLs: `/settings/<section>`, with `/settings` for the first.
Settings → MCP is `/settings/mcp`, which is why an OAuth callback lands somewhere
meaningful.

The section lists the servers with their auth methods. An agent's own grant and its
auth method are edited in the agent's editor, because they are part of that profile;
a project's own view of the catalogue — what it excludes, and the auth its runs fall
back to — is the MCP tab of that project's page.
