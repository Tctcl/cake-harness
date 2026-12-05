# Files

The environment's files are readable from the app: a **Files** tab in the right panel, links in a
reply that open them, and the container's own file system underneath. This document is the contract
for the routes, the limits, the link syntax and the menus. It is read-only — nothing here writes,
renames, moves or deletes (see [`docs/deferred.md`](./deferred.md)).

## Where the bytes come from

An environment's container, not the backend's disk. `ExecutionEnvironmentProvider.openEnvironment()`
(`apps/backend/src/environments/execution-env.ts`) reuses the daemon connection the agent's tools
already use and returns an `ExecutionEnv` whose filesystem is the container's, rooted at the
environment's `folder` (`/home/dev/workspace` by default). An unknown environment is a `404`,
`ENVIRONMENT_NOT_FOUND`; one whose container is gone is a `409`, `FILE_NO_ENVIRONMENT`.

A conversation that runs nowhere — no project environment and none named for the chat — has nothing
to browse, and the tab says so instead of asking. Which environment a conversation runs in comes from
one resolver (`environments/thread-environment.ts`), so the panel and the agent's tools cannot
disagree about the tree.

Access is the ownership rule and nothing was added for it: an environment is an owner-scoped row, so
an id the owner cannot see is a `404`, not an empty tree. No new permission, no new table.

## Routes

All of them are mounted under `/environments/:environmentId/files` and registered in
`apps/backend/src/plugins/index.ts`. `path` is relative to the environment's folder (`src/app.ts`,
`.` for the root); a leading `/` is accepted and resolved the same way.

| Route | Query | Answer |
| --- | --- | --- |
| `GET …/files` | `path`, `hidden` | `{ path, entries: [{ name, path, kind, size, mtimeMs }], done }` |
| `GET …/files/content` | `path`, `startLine`, `maxLines` | a preview, discriminated on `kind` (below) |
| `GET …/files/raw` | `path`, `download`, `large` | the bytes, streamed |
| `GET …/files/git-status` | — | `{ statuses: { "<path>": "M" \| "A" \| "D" \| "U" \| "?" } }` |

`entries` are directories first, then names, case-insensitively. `done: false` means the directory
holds more than one page: the tab reloads rather than resuming, which is why there is no cursor in
v1.

`content` answers one of:

```text
{ kind: "text", path, size, mediaType, lines, firstLine, totalLines, truncated }
{ kind: "image" | "pdf" | "binary", path, size, mediaType }
{ kind: "too-large", path, size, limitBytes }
{ kind: "symlink", path }
```

The kind is decided by the bytes (magic bytes first, then a NUL byte / invalid-UTF-8 test), never by
the name: a PNG a tool exported as `.txt` previews as an image. An image or a PDF is not carried
inside the JSON — the panel points an `<img>` or an `<iframe>` at `raw`, so a hover does not cost
megabytes of base64.

### Containment

Every path goes through `resolveWorkspacePath` (`apps/backend/src/capabilities/workspace-work.ts`),
which canonicalises both `/home/dev/workspace` and the target and compares them: a `..`, an absolute
host path, an encoded `%2e%2e%2f` and a symlink pointing out of the tree all answer `403
FILE_PATH_OUTSIDE_WORKSPACE`. The literal path is then checked against the same root, so a link from
outside that happens to land inside is refused too. Nothing is ever joined by strings.

Preview and download open the file with `{ noFollow: true }`, so the final component may not be a
symbolic link: the tree shows a link (`kind: "symlink"`), the preview declines it, and `raw` does
not read through it.

### Limits

| Limit | Value | On the wire |
| --- | --- | --- |
| Entries per directory page | 500 | `done: false` |
| Text preview | 2 MiB, 2000 lines | `kind: "too-large"`; extra lines dropped, `truncated: true` |
| Lines before `startLine` | skipped by slice | `firstLine`, `truncated` |
| Download without confirmation | 50 MiB | `413 FILE_TOO_LARGE` naming the size |
| Whole request | 30 s | `504 FILE_TIMEOUT` |

A file over 50 MiB is not refused for ever: the panel asks for it with `large=true` behind an
explicit "download large file" press, and the route streams it then. It streams in every case —
`Readable.from` over 256 KiB positional reads — so neither a 4 KiB text file nor a 2 GiB disk image
is ever held in the backend's memory.

`Content-Type` comes from the same sniffing; anything that is not text, an image or a PDF is served
as `application/octet-stream` with `Content-Disposition: attachment`, because a file in the tree
served inline from the app's own origin would run as the app. Every response also carries
`Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.

### Errors

`AppError` with a stable code, rendered by the existing handler as `{ error: { code, message } }`:
`WORKSPACE_NOT_FOUND`, `FILE_NO_ENVIRONMENT`, `FILE_PATH_OUTSIDE_WORKSPACE`, `FILE_NOT_FOUND`,
`FILE_NOT_DIRECTORY`, `FILE_IS_DIRECTORY`, `FILE_INVALID_PATH`, `FILE_PERMISSION_DENIED`,
`FILE_TOO_LARGE`, `FILE_TIMEOUT`, `FILE_UNREADABLE`.

## The tab

`Files` is one kind in `lib/panel-layout.ts` (`PanelKind`), a singleton like Info or Todos: a link
from a reply is an
*intent* the open tab consumes, not a second tab. `App` renders that intent as a `fileTarget` prop
(`{ path, line, nonce }`), and the nonce is what makes a second click on the same link reveal the
line again.

Inside it: a lazily loaded tree (a folder lists on first expand, memoised per path), a filter over
what is loaded, git markers from `git-status`, and a preview that reuses the app's own renderers —
`components/layout/file-viewer.tsx` for text, an `<img>` for an image, an `<iframe>` for a PDF. On a
narrow screen the tab is two screens, the tree and then the preview with a back button, because the
panel covers the chat there and side-by-side is not a phone shape.

### Code files

A text file is highlighted by its name: `languageOfPath` (`lib/highlight.ts`) maps an extension, or a
whole file name (`Dockerfile`, `Makefile`, `go.mod`), to a Shiki grammar, and anything it does not
know is plain text. The gutter keeps the numbers the preview was asked from, so a `#L42` link still
scrolls to the line it named and marks it.

The theme is the app's, not the file's: light or dark, read off the `dark` class on `html`, with both
`github-light-default` and `github-dark-default` loaded together so switching never waits for a
download. A fenced block in a reply is highlighted by the same module, so a `ts` snippet in the chat
and the same file here are the same colours.

None of the highlighter is in the main bundle. `lib/highlight.ts` reaches Shiki through `shiki/core`
with the JavaScript regex engine — no WASM asset to fetch — and one chunk per grammar; the first code
file a session opens downloads core, engine and one grammar (66 kB gzipped for TypeScript), and a
grammar that fails to load leaves the text unhighlighted instead of blank.

| Limit | Value | What the tab does |
| --- | --- | --- |
| Highlighted file | 500 KiB or 10,000 lines | plain text, with a note naming the size |
| Long line | — | scrolls horizontally inside the pane; the panel never widens |

Plain text — an unknown extension, or a file over the limit — wraps instead, because a log line has
no gutter to keep straight.

### Markdown

A `.md`, `.mdx`, `.markdown` or `.mdc` file opens rendered, through the chat's `Markdown` component,
with a **Preview** / **Source** toggle above it; Source is the same highlighted view as any code file.
A link that names a line (`[doc.md](doc.md#L10)`) opens on Source at that line, because that is what
the link asked for.

## Links in a reply

`lib/app-links.ts` parses an `href` into a target or `null`; `null` is the whole contract for "not
ours", so every other URL keeps the browser's behaviour (and Streamdown's link-safety modal).

| Written | Means |
| --- | --- |
| `[app.ts](src/app.ts)` | a file in the tree |
| `[app.ts](src/app.ts#L10)` | that file, at line 10 |
| `[install.sh](install.sh#L1-L20)` | that file, lines 1–20 |
| `/src/app.ts` | the same file, from the environment's folder |
| `[todo](cake://todo/12)` | the Todos panel |
| `[call](cake://tool/<callId>)` | the tool call, if it is on screen |

A relative path is the chosen syntax because it is ordinary Markdown: the same reply pasted into an
issue, a PR or an editor still names a real file, where a `cake://file/...` URL would be a dead
link. `cake://file/...` is still accepted so an agent that invents it is not punished, and a path
that climbs (`../`, `src/../../etc`) is not a target at all.

The system prompt (`apps/backend/src/prompts/fragments/contract.ts`, composed by
`apps/backend/src/agents/base-prompt.ts`) tells the agent this much and nothing more: the syntax is presentation, not
tool behaviour, so it is not in a tool description.

Sub-agent reports and todo text will use the same parser when they get links; it lives in `lib/` for
that reason.

## Context menus

One mechanism, four surfaces:

- `components/ui/context-menu.tsx` — the shadcn-shaped wrapper over `radix-ui`'s `ContextMenu`. No new
  dependency: `radix-ui` was already installed for the dropdowns.
- `components/ui/context-area.tsx` — `<ContextArea items={…} label="…">` around any element. Radix
  handles arrow keys, Home/End, Escape and typeahead; the trigger is the element itself, so
  `Shift+F10` and the menu key open the same menu.
- `lib/context-menu.ts` and `lib/conversation-menu.ts` — the item arrays as data (`fileMenu`,
  `messageMenu`, `toolCallMenu`, `conversationMenu`), which is what makes them assertable without a
  DOM.
- `components/ui/menu-entries.tsx` — one array, two renderers. A conversation row shows the same
  items on a right click (`ContextMenuEntries`) and from its `⋯` button (`DropdownMenuEntries`), so
  the two cannot drift apart.

The browser's own menu is kept — deliberately — in four cases: inside an `input`, a `textarea` or a
`contenteditable`; when something is selected (copy-with-formatting, search, translate); on
`Shift`+right-click; and on links and images from another origin. `ContextArea` decides this in the
capture phase, before Radix sees the event.

Mobile has no right-click, so every file row also carries a `⋮` button that opens the same items in
a dropdown; a conversation row does the same with `⋯`.
