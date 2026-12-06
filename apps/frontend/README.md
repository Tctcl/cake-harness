# frontend

React + Vite web client for Cake.

**Status: chat shell.** Every conversation of every workspace on the left, grouped
under the workspace it belongs to and folded by clicking that heading, the live
transcript in the middle, and on the right a column of tabbed panels — the open
conversation's workspace, container, agent, model and spend, its sub agents, a
terminal, or what the workspace's providers have cost. Neither column has a bar
above the chat: each is hidden from a button in its own corner and comes back
from a button floating over the chat, and the right column splits into groups
that can be rearranged by dragging tabs. It exercises the durable chat routes
end to end (see [`docs/durable.md`](../../docs/durable.md)) against the backend's
`/threads/*`, `/workspaces` and `/agents` endpoints. Prompt input, transcript,
streaming, tool traces, adding and archiving workspaces in settings and renaming
a conversation are real; the terminal draws, but no session is attached to it
yet; editing an agent's capabilities is not built here yet.

## Scripts

| Script | Command | Notes |
| --- | --- | --- |
| `dev` | `vite` | dev server with HMR |
| `build` | `tsc -b && vite build` | type-checks the project references, then bundles to `dist/` |
| `preview` | `vite preview` | serves the built `dist/` locally |
| `typecheck` | `tsc -p tsconfig.json --noEmit` | no emit |
| `lint` | `oxlint` | shared config from `@cake-harness/oxlint-config/react.json` |
| `test` | `vitest run` | jsdom + Testing Library, one-shot run |
| `test:watch` | `vitest` | watch mode |

## Running

```bash
pnpm dev:frontend         # from the repo root, with pnpm dev:backend in another shell
# or
pnpm --filter frontend dev
```

Vite prints the local URL (default `http://localhost:5173`). Without the backend
the panes report the failure instead of rendering a transcript.

## How the chat pane works

- **One stream per conversation, owned outside React.** `src/lib/chat-store.ts`
  keeps a module-level map of thread id → snapshot + `EventSource` + listeners.
  Selecting a conversation opens `/threads/:threadId/stream` once; switching to
  another conversation unmounts `ChatPane` but leaves the stream running, so
  clicking back is instant and a run that started earlier keeps delivering.
  Components read through `useSyncExternalStore` (`snapshotOf` /
  `subscribeToThread`), so the store stays the single source of truth.
- **Paged, not fully loaded.** The newest page is read from
  `GET /threads/:threadId/messages`; older pages are fetched by cursor only when
  the scroller reaches the top (`loadOlder`). `mergeMessages` folds both
  directions together — a streamed line wins over an older copy of the same id
  (a partial answer growing into the final one) and lines the window does not
  carry survive.
- **It follows the newest line until you scroll up.** The transcript is pinned to
  the bottom by default, and growth — a new message, the live turn getting longer,
  a tool call added — scrolls it back down. Scrolling up unpins it, so reading
  older lines is never interrupted, and a *Jump to newest* button appears at the
  bottom of the pane: pressing it scrolls to the end and pins again. Switching
  conversation remounts the transcript (keyed on the thread id), so each one opens
  at its newest line.
- **Sending is optimistic.** `send` shows the typed line immediately, `POST
  /threads/:threadId/messages`, and drops the optimistic row once the stream
  delivers the stored entry. A failure marks the row "Not sent" with a Retry
  that re-posts the same text under the same local id.
- **The work in flight is visible.** Every frame carries `live`: the answer's
  blocks as the provider writes them (reasoning, then text, then the calls whose
  arguments are still arriving), the current tool round's slots with the output
  each has published so far, the rounds taken, running compactions, and the
  reason the last run died. `live-run.tsx` renders that in order — reasoning in a
  `Reasoning` panel, text as markdown, calls as one line each, running tools as
  open slots — so nothing the model does is hidden behind a spinner. An idle
  conversation carries an empty `live`, which is how the view tells "working"
  from "waiting for you".
- **Stream status is visible.** `connecting` / `live` / `error` live in the
  snapshot and drive the error line above the composer; `EventSource` reconnects
  on its own, so a broken stream is reported, not re-created by hand.
- **A frame is the whole visible state.** Besides the messages, every frame
  carries the run's tool calls, the model and provider that answered, the
  conversation's token and cost totals, and the live activity; the snapshot keeps
  them and the pane and the info panel render them. Nothing is fetched a
  second time to fill in the info panel.
- **The composer is one box.** `prompt-input.tsx` holds the textarea and, in a
  row under it, `run-controls.tsx`: a button naming the conversation's agent
  (its menu lists the workspace's agents with their descriptions, the current one
  checked), and one compact `model · thinking` button whose menu holds the
  models, a *Thinking ›* submenu and a *Key ›* submenu, each starting with "Agent
  default". Picking an agent is `PATCH /threads/:id/agent`, picking any of the
  three settings is `PATCH /threads/:id/run-settings`; both show optimistically
  and are put back if the backend refuses, with the refusal above the composer.
  The menus are the app's `DropdownMenu` (`radix-ui`), so they are keyboard
  operable: Enter or Space opens, arrow keys move, Escape closes. The row wraps
  and each trigger truncates, so the composer still works at 375px.
- **The column has a reading width.** The transcript and the composer sit in a
  `max-w-3xl` column centred in the pane, so a wide window does not stretch a
  reply's measure, and tool payloads open inside that column rather than
  widening it.

## The conversation list

`src/components/layout/session-list.tsx` renders every conversation of every
workspace, grouped under a heading per workspace, in the order the backend returns
them. The heading is gray, carries a down chevron while its group is open and a
right chevron while it is folded, and clicking it folds the group away; the +
at the end of the heading starts a conversation in that workspace and reopens the
group if it was shut. Folded groups are remembered in `localStorage`
(`src/lib/workspace-groups.ts`, key `cake-collapsed-workspaces`) because that is
how this browser is reading the list, not what the list is.

The order is the user's and lives in the database: a new workspace takes position
0 and pushes the rest down, and dragging a heading onto another rewrites the whole
order with `PUT /workspaces/order`. The move shows immediately and is put back if
the server refuses it, because the stored order is what survives a reload. There
is no workspace selector any more — the conversation names its workspace, so the
heading is a label and a fold, never a filter — and adding, renaming or archiving
a workspace happens in the workspace manager (account menu → Workspaces).

A conversation row is also a menu about that conversation:
`src/components/layout/conversation-row.tsx` offers **Rename** (inline, saved
through `PATCH /threads/:id`), **Share…**, **Manage sharing…** and **Archive**
(`POST /threads/:id/archive`) on a right click and from the `⋯` button that
appears on hover. The two surfaces render one array — `conversationMenu` in
`src/lib/conversation-menu.ts` — through `components/ui/menu-entries.tsx`, so
they cannot list different things. The share dialogs are
`components/share/create-share-dialog.tsx` (the scope: tool calls, sub agents,
files and their exclusions, expiry) and
`components/share/manage-sharing-dialog.tsx` (the conversation's live links, with
copy, edit scope and revoke); `components/share/share-page.tsx` is what the
signed-out visitor reads, and it draws only what the link carries.

Both lists are live. `src/lib/live-lists.ts` keeps one `EventSource` per tab on
the backend's `GET /events`, whose frames are invalidations rather than rows: a
`threads` frame means the conversation list is out of date, a `workspaces` frame
the workspace list, and the shell re-reads that list with the loader it already
has. A burst is debounced to one refetch per list, a dropped stream is reopened
with a backoff (and a re-open re-reads both, since the events of the gap are
gone), and the tab becoming visible or the network returning re-reads both — a
phone that slept through a change holds a socket that died without an error.

## Settings

`src/components/settings/settings-page.tsx` is a screen, not a pane: opening it
from the account menu at the foot of the left sidebar replaces all three columns,
and the one control at the top of its section list brings them back untouched.
Sections run down the left — Account, Providers, Keys, MCP, Environments, SSH, Agents &
prompts, Library, Appearance, Application, Background jobs and Shared links — and each
one has an address
(`/settings/mcp`, `lib/settings-history.ts`), so a reload, the back button and an
MCP sign-in callback all land where they came from.

What belongs to one workspace is *not* here: a skill, a tool, an environment, the
agents and the projects are edited in the workspace manager. MCP servers and
provider accounts are install-wide — described once, with a per-workspace enable
list on the server — so they have sections of their own.

**Background jobs** (`components/settings/background-jobs-section.tsx`) lists what
the install ran on its own — an automatic conversation title today — with the model
it used, when, how long it took, how it ended and the redacted detail. A row's
conversation is a button that closes Settings and opens that chat, which is why
`SettingsPage` takes an `onOpenThread`. A run is written by the backend's one
wrapper around background work and kept for 30 days
([`docs/background-jobs.md`](../../docs/background-jobs.md)).

## Workspace manager

`src/components/workspaces/workspaces-page.tsx` is the second full-screen
screen, opened from the same account menu (Workspaces). The list on the left is
every workspace with the form that adds one; the right side is the workspace
selected out of that list and stays a placeholder until one is picked, so nothing
is loaded for a workspace nobody asked about. Switching workspaces remounts the
detail (`key` on the id), which is what starts the next one on Overview rather
than on the tab the last one was left on.

The detail (`workspace-detail.tsx`) is a tab per concern, Overview first:

- **Overview** — `workspace-overview.tsx`: rename, describe and archive it.
- **Environment** — `workspace-environment.tsx`: the container the workspace runs
  in and the image it is created from (`GET /workspaces/:id/environments`, then
  `PATCH /environments/:id`). A workspace attached to no environment says so
  instead of drawing an empty form.
- **Tools, Skills, Prompts** — `workspace-capabilities.tsx`: the catalogs, with
  what the workspace grants.
- **MCP** — `workspace-mcp.tsx`: the servers started in this workspace's
  container. Transport is `stdio` (one text box per word of the command line, so
  `["npx", "-y", "example-mcp-server"]` is three boxes) or `http` (a URL), plus
  working directory and environment variables for the local case.
- **Providers** — `workspace-providers.tsx`: the logins this workspace may use and
  the models behind them, allowed or disallowed one by one. Two keys on one
  provider are one row with a count, because the models hang off the provider, not
  off the key; a new key is created globally and linked here.

The MCP and Providers tabs speak to endpoints the backend does not serve yet
(`/workspaces/:id/mcp-servers`, `/providers`, `/workspaces/:id/providers`); the
screens are built and the calls fail loudly until those routes exist. Today's
backend keeps MCP servers and provider credentials in global tables
(`docs/capabilities.md`, `docs/providers.md`) with no workspace column.

Nothing renders until `AuthGate` (`src/components/auth/auth-gate.tsx`) has read
`GET /auth/session`. A `401` shows the sign-in form, then any step the session
still owes: enrolling a second factor, or presenting one. Any call that later
answers `401 auth.unauthenticated` fires `cake:signed-out` from
`src/lib/http.ts`, and the gate shows the form again, so no screen handles a lost
session on its own.

The account menu (`src/components/layout/user-menu.tsx`) shows the name from
`GET /me` behind an initials mark, because there is no avatar upload. Sign out
ends the session. There is one account, so there is no user or role screen: the
Account section reads `GET /account/second-factor` and nothing else about who
exists.

## Columns and panels

There is no top bar. The left column is the conversation list and its footer holds
the update notice and the account menu; its header holds one button that hides it.
A hidden column leaves nothing behind: `SidebarToggle` (`sidebar.tsx`) floats over
the chat in the corner the column came from, and the column has its own button to
go away again. The right column works the same way, with its button at its own
top-right corner (`right-panel.tsx`). Both columns' open state, the right column's
width and the shape of its panels are stored in this browser
(`lib/panel-layout.ts`), so nothing about the shell's geometry is the server's.

The theme switcher lives in Settings → Appearance
(`src/components/settings/theme-picker.tsx`), which is the only place it appears.
The conversation's name is in the info panel, where it can be renamed; the panel
is also where the running sub agent count is reported.

### The panel tree

The right column is a tree (`src/lib/panel-layout.ts`): leaves are groups with a
tab bar, inner nodes are splits with one share per child. Every edit — open,
activate, close, move, resize — is a pure function of the tree, so the shape a
drag produces is a value that can be asserted in a test (`panel-layout.test.ts`)
rather than a sequence of component states. The invariants are written at the top
of that module and re-established by `parseLayout` for anything read back from
storage: stale or invalid saved data falls back to the one group with the info
tab.

A tab is one open view: `info`, `insights`, `subagents`, `terminal` or `usage`. Only terminals
repeat — the others describe the one open conversation, so asking for a second
`info` tab focuses the existing one. Tabs are dragged with the native HTML5 drag
API: onto a tab bar to reorder or to move between groups, or onto one of a group's
four edge zones (highlighted while a tab is in the air) to split that group in
that direction. A group whose last tab closes is removed, except the last one,
which shows a launcher list instead. Moving a terminal tab remounts its panel, so
the emulator reattaches to the same backend session: the session and its
scrollback are the server's, so nothing is lost.

Conversation info is a column of collapsible sections — `Conversation`,
`Environment` and `SSH`. It says what surrounds the conversation, not what it has
spent: the context and the ledger are the Insights tab's, so no figure is said
twice. The workspace Environment tab holds the full SSH setup: generated or
uploaded keys are managed in Settings, and a workspace-specific config block
opens `/home/dev/workspace` through VS Code Remote-SSH. Its listening-port list
is polled while visible and provides copyable SSH forwarding commands;
development ports are not published directly.

### Insights

`components/layout/insights-panel.tsx` is the conversation's context and budget,
top to bottom: a summary (context against the window, total cost, model calls,
cache hit rate), the context chart, activity lanes, the budget, what fills the
context, and the time each tool took (folded shut until asked for). Everything is
derived server-side — `GET /threads/:threadId/insights`, typed in
`lib/insights-api.ts` — and read again when the run the tab was waiting on
finishes: `chat-store.ts` already streams the live state, so the tab's own
`useEffect` refetches on the true-to-false edge of "a run is in flight" and never
polls. A conversation with no model calls gets an empty state instead of zeroes.

The drawings are hand-written (`insights-charts.tsx`), because a chart is a line
and an area, not a dependency. They are also bucketed: `lib/insights-series.ts`
turns a series into at most `MAX_CHART_POINTS` (200) buckets, each keeping the min
and max of the calls it swallowed, so a peak — or the cliff a compaction left —
survives the downsample and a conversation with thousands of model calls still
costs one `<path>` per series and a bounded number of elements. Every derived
series is memoised and every chart is a `memo` component, so a transcript frame
the tab is not waiting on does not rebuild a five thousand call drawing.

The context chart plots each call's request as a share of its own model's window
— 25/50/75/100% gridlines, a dashed line where pi compacts
(`window - DEFAULT_COMPACTION_POLICY.reserveTokens`), and the cliff a compaction
left — with the x axis switchable between call number and clock time. A dot is
one HTML element per bucket, not per call: an SVG scaled with
`preserveAspectRatio="none"` would stretch a `<circle>` into an ellipse as the
column widens. The plot itself is one tab stop rather than one per call;
hovering resolves to the nearest bucket by x and the arrow keys walk them.

The activity lanes share one time axis — the main agent and one lane per sub
agent — with a band per generation and per tool call (consecutive segments merged
into at most 200 bands a lane), coloured by tool family (`shell`, `edit`, `read`,
`web`, `mcp`, `other`) from the theme's `--chart-*` tokens, and zoom buttons
anchored at the newest end. Token counts with no source are estimated at
`chars / 4` and printed with an "≈"; the spend figures come from the provider's
own usage and are exact.

A tooltip never takes part in the layout. `chart-tooltip.tsx` draws it as an
`absolute`, `pointer-events: none`, `max-w` box inside the chart's own `relative`
container, anchored by a share of the plot and shifted by the same share of its
own width so it cannot leave the panel — the earlier in-flow readout changed the
chart's height when it appeared, which moved the point under the cursor and made
the tooltip flicker. Each chart's heading ("Context at each model call of this
conversation", "Work each agent did, by segment") is an ordinary `<h3>` in the
flow that names the chart's visually hidden table: as a table `<caption>` of an
`sr-only` (absolutely positioned, clipped) table it escaped the clipping and
floated over the panel. The hidden tables are bucketed like the charts they
describe, with a column counting the calls a row stands for.

Every sidebar declares its own resize range and opening width: the conversation
list's is `THREAD_LIST_WIDTHS` (`src/App.tsx`), and the right column's lives with
the rest of its layout in `lib/panel-layout.ts` (`PANEL_WIDTH`). `min`/`max` bound
what a drag can produce and `open` is the width it is created at. Inside the right
column, each split has its own grab strip that redistributes the two shares it
sits between, and a keyboard drag works too (arrow keys on the strip).

The terminal is `@xterm/xterm` with the fit addon, one emulator per session so
scrollback survives a tab switch, and a tab strip at the top of the panel for
switching and adding sessions. Sessions are the backend's, not the panel's: the
panel lists what the workspace's environment already has, opening a tab calls
`POST …/terminals` and closing one calls `DELETE`, and a hidden tab keeps its
socket so output arriving in the background is not lost. The socket path and the
frame shapes are in `src/lib/terminal-api.ts`; the protocol is
`docs/terminals.md`. Attaching happens in two steps the server controls — a
`ready` frame with the session's size, then the retained scrollback as one
binary frame before live output — so a full-screen program's first bytes land at
the right width. Sizing is reported on mount, on every fit and again when a tab
is shown, because a hidden element measures 0×0 and the backend clamps that to
1×1 rather than keeping the old size.

## Layout

```text
index.html                        Vite entry document
vite.config.ts                    React, Tailwind, `@` alias, a dev proxy entry for every backend route prefix
vitest.config.ts                  shared React preset plus the `@` alias
components.json                   shadcn/ui preset (style, base colour, aliases)
docs/ai-elements.md               the AI Elements components, where each is used, what is unused
src/main.tsx                      React root (StrictMode): the sign-in gate around the shell
src/components/auth/              auth-gate.tsx: session check, sign-in, second factor, initial password
src/App.tsx                       the shell: conversations left, chat + panels right; settings and the
                                  workspace manager replace it
src/components/layout/            sidebar.tsx (columns, resize, split grab strip), session-list.tsx
                                  (workspace groups + conversations), conversation-row.tsx (a conversation,
                                  its menu and its share dialogs), right-panel.tsx (tab groups and splits),
                                  panel-body.tsx (what a tab holds + the launcher), panel-kinds.tsx (icons),
                                  thread-info.tsx, info-section.tsx (collapsible section + rule),
                                  insights-panel.tsx, insights-charts.tsx (the hand-written, bucketed charts),
                                  chart-tooltip.tsx (the overlay readout),
                                  environment-card.tsx, ssh-card.tsx, provider-usage.tsx,
                                  agent-environment.tsx, terminal-panel.tsx, user-menu.tsx
src/components/settings/          settings-page.tsx: the full-screen settings sections (app, user),
                                  theme-picker.tsx (light, dark or the system's)
src/components/workspaces/        workspaces-page.tsx (list + detail screen), workspace-detail.tsx (tabs),
                                  workspace-overview.tsx, workspace-environment.tsx,
                                  workspace-capabilities.tsx, workspace-mcp.tsx, workspace-providers.tsx
src/components/chat/              chat-pane.tsx, prompt-input.tsx, markdown.tsx, tool-trace.tsx,
                                  turn-changes.tsx (a turn's diff and its per-hunk revert)
src/components/ui/                shadcn/ui + AI Elements primitives (see docs/ai-elements.md)
src/lib/http.ts                   one fetch helper: status before body, HttpError, the signed-out event
src/lib/auth-api.ts               session, sign-in, sign-out, second factor, initial password
src/lib/chat-api.ts               typed fetches: threads, messages, stream path, workspaces, agents
src/lib/capability-api.ts         tools, skill and prompt catalogs, workspace MCP servers, grants
src/lib/environment-api.ts        environments, the workspace's container and an agent's environment
src/lib/provider-api.ts           provider logins, their models, what a workspace links and allows
src/lib/insights-api.ts           the Insights tab's payload and its one read
src/lib/insights-format.ts        how that payload prints: tokens, money, durations, shares
src/lib/insights-series.ts        how a payload becomes a drawing: buckets, paths, bands, bounds
src/lib/terminal-api.ts           terminal sessions and the socket protocol
src/lib/update-api.ts             the update notice
src/lib/live-lists.ts             the invalidation stream, its debounce and its wake-ups
src/lib/chat-store.ts             thread snapshots, streams, paging, optimistic sends
src/lib/snapshots-api.ts          a conversation's stored turns, one turn's diff, restoring and reverting
src/lib/use-turn-changes.ts       which turn changed files behind which answer line
src/lib/theme.ts                  light/dark/system palette, stored and mirrored onto <html>
src/lib/workspace-groups.ts       which workspace groups are folded, stored per browser
src/lib/utils.ts                  `cn()` — clsx + tailwind-merge
src/index.css                     Tailwind entry and theme tokens
src/test/setup.ts                 Testing Library setup (jest-dom matchers, cleanup)
```

## Configuration

- TypeScript: extends `@cake-harness/typescript-config/vite.json`; build info is kept in
  `node_modules/.tmp/tsconfig.tsbuildinfo`.
- Lint: `.oxlintrc.json` extends `../../packages/oxlint-config/react.json`
  (React rules, browser environment).
- Tests: `vitest.config.ts` extends `@cake-harness/vitest-config/react` (jsdom,
  Testing Library, jest-dom matchers, and a setup file that unmounts between
  tests) and adds the `@` alias the shadcn components import through. Test files
  are `src/**/*.test.ts` and `src/**/*.test.tsx`.
- `@` resolves to `src/` (alias in `vite.config.ts`, `vitest.config.ts` and
  `tsconfig.json`).
- Styling: Tailwind CSS v4 through `@tailwindcss/vite` — no `tailwind.config.js`;
  theme tokens live in `src/index.css`. Components follow the shadcn/ui
  "new-york" preset recorded in `components.json`, so new primitives come from
  the shadcn CLI (registry `@ai-elements`) rather than being hand-written.
  Dependencies: React 19, `@radix-ui/*`, `class-variance-authority`, `clsx`,
  `tailwind-merge`, `lucide-react`, `streamdown`, `shiki`, `tw-animate-css`.
  The registry's `motion` and `@streamdown/*` extras are not installed: the one
  component that wanted them (`reasoning.tsx`) uses the stylesheet's `.shimmer`
  class and plain `streamdown` instead.
- Fonts: `@fontsource-variable/inter` for the interface and
  `@fontsource-variable/jetbrains-mono` for code, imported in `src/index.css`;
  replies are set in the serif stack. Nothing is fetched from a CDN.
- Theme: `src/lib/theme.ts` stores `light`, `dark` or `system` in
  `localStorage` under `cake-theme`, toggles `.dark` on `<html>`, and follows
  the media query while `system` is selected. The inline script in `index.html`
  applies the stored choice before the first paint so dark mode never flashes
  white. `theme-picker.tsx` is the control, in the left sidebar header.
- Dev proxy: `vite.config.ts` forwards `/threads` and `/workspaces` to
  `http://127.0.0.1:8080`, so the page reaches the backend without CORS. Both
  entries are objects with `ws: true`, which is what makes the development
  server forward the terminal attach upgrade instead of answering it with a 404.
- Environment variables: none defined. Vite only exposes variables prefixed with
  `VITE_`, and only when they are present in a `.env*` file at this package root.
