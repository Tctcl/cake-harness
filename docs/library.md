# The Library, and what installing an item makes

The Library is where Cake reads from the pantry: the index of agents, sub agents,
skills, MCP servers and recipes that
[`Tctcl/cake-pantry`](https://github.com/Tctcl/cake-pantry) publishes. Browsing it
is a read of that index; installing an item creates a Cake object of the matching
kind and records that it came from the pantry. The screen is **Settings → Library**
and the module behind it is `apps/backend/src/library/`.

The format of an item, its manifest and the generated index are fixed by the
pantry; this page describes the Cake side of that contract.

## Sources

| setting | what it means |
| --- | --- |
| index URL | the pantry's `index.json`. Default `https://github.com/Tctcl/cake-pantry/releases/download/index/index.json`, overridable with `LIBRARY_INDEX_URL` |
| custom sources | further index URLs added in the sources tab, stored install-wide in `library_settings` |
| only first-party and verified | hides `community` items from the list; a setting, not a permission — an item can still be installed by name |

The index is fetched with a timeout and one retry, cached in memory for a short
TTL, and validated with zod. A source that fails is reported next to the list
rather than failing the whole page, and an item whose shape does not validate is
dropped with a log line, not shown half-parsed.

## Installing

An install fetches the files of the chosen version from
`https://raw.githubusercontent.com/Tctcl/cake-pantry/<commit>/<path>/<file>` (the
base URL is `LIBRARY_RAW_BASE_URL`, which the tests point at an in-process
server), verifies every file's sha256 against the index, and only then writes
anything. A mismatch aborts the install before the object exists.

| kind | what it becomes |
| --- | --- |
| `agent` | a global agent (`project_id` NULL) with the manifest's instructions, tool grants and model/thinking hints |
| `subagent` | a global sub agent with its instructions and grants |
| `skill` | a skill row, with the skill's files stored alongside it |
| `mcp` | an install-wide MCP server with the declared transport and auth methods, left unconnected |
| `recipe` | nothing yet: recipes are listed and read, and installing one is coming soon |

Tool grants are mapped from the pantry's tool ids to the ones Cake's registry
knows. A `modelHint` or `thinkingHint` is applied only when a model of that name
exists in this install; otherwise the agent is created with the defaults, because
a hint is advice about a model the person may not have an account for. An
installed MCP server has its auth methods recorded and **no** connection: the
person presses Connect on the server's own page, since credentials are never in a
manifest.

An item whose manifest sets `runsCode`, or which is not first-party, requires
`confirm: true` in the install request. The screen turns that into a dialog that
names the reason; the route refuses the install otherwise.

## What was installed

`library_installs` (migration 50) records one row per installed item: `kind`,
`local_id` (the Cake object it created), `source` (the index URL it came from),
`name`, `version`, `commit`, `trust` at the time of installing, and when.

## Updates

The installed tab compares each row's `version` with the index's `latest`. When
they differ, the read carries the changelog entry for the newer version and a
summary of what changed — instructions or prompt, files, tools, requirements,
auth. Updating is explicit: it takes the new version's files, verifies them the
same way an install does, and replaces only the fields the Library owns, so a
local edit to, say, an agent's description survives. `Stay` records nothing; it
only hides the notice for that item.

## Export and import

Any installed global agent, sub agent, skill or MCP server exports as one JSON
file: the manifest in the spec's format with every other file inlined.

```json
{ "spec": 1, "manifest": { "...": "the cake-item.json of the installed version" },
  "files": { "AGENT.md": "the file's text", "...": "..." } }
```

Importing such a file installs it as if the pantry had published it, with
`source` set to `file`, no commit, and trust `community` — a file makes no trust
claim, so it always asks for confirmation first.

## Routes

| route | what it answers |
| --- | --- |
| `GET /library?kind=&q=` | the cards, the per-source status and the settings |
| `GET /library/items/:kind/:name` | one item: README, manifest, file list, versions |
| `POST /library/installs` | install one item (`{kind, name, version?, confirm?}`) |
| `GET /library/installed` | the installs, each with its update proposal or `null` |
| `POST /library/updates` | apply the proposal (`{kind, name, confirm?}`) |
| `GET`/`PUT /library/settings` | the index URL overrides, custom sources, first-party-only |
| `GET /library/export/:kind/:id` | the bundle of one installed object |
| `POST /library/import` | install a bundle (`{body, confirm}`) |

## Not built

- Third-party MCP registries and public skill libraries as sources. Only an index
  in the pantry's format is read.
- Materialising an installed skill's files into an environment. A skill is stored
  with them; nothing copies them into a container yet.
- Installing recipes.
- The item viewer on the project site.
