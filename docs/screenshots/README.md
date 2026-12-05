# Screenshots

The images the README and the tctcl.de pages point at. None of them exist yet, so every
page that shows one is a placeholder with alt text and a `TODO` marker. This file is the
list to capture, not a claim that the shot is taken.

## Where the files live

- Canonical file: `docs/screenshots/<name>.png` (or `.gif`). The README links this path,
  so it renders on GitHub.
- Published copy: `site/assets/<name>.png`. tctcl.de only serves images that sit under
  `site/`, and the English and German landing pages reference `./assets/…` and
  `../assets/…` respectively. Copy the file; do not point the site at `docs/`.
- One file per name, same name in both places. Re-capture means replacing both. The site
  pages already reference the two placeholders they need (`landing-chat.png`,
  `todos-gate.png`); add the rest as they get used, not before, because a reference without a
  file is a broken page.

## Before capturing

- Use a throwaway install, not the one with real keys. Do not show a real domain, a real
  provider key, an email address or a customer repository.
- Seed a project from a public repository (for example `cli/cli`), so the file names in
  the transcript are recognisable and not private.
- Fixed width: 1440 CSS px for the browser window (1600 for the hero), device pixel ratio
  2, so the PNG is 2880 px wide. Crop the browser chrome off: the shot is the app, not the
  window.
- Same model and thinking level in every capture of a session, so the transcript reads as
  one story.
- Theme is given per shot. The app has light and dark; the landing page picks its own
  background, so the hero is dark and the rest alternate.
- No cursor over the UI, no tooltip open unless the shot asks for it, no hovered row that
  is not part of the state being shown.

## The six stills

### 1. `landing-chat.png` — the hero

- View: a conversation in a project that runs in a container, scrolled to the middle of a turn.
- State: the Build agent is working on a small change; one `bash` call is streaming test
  output, an earlier `read` and `edit` are collapsed above it, the assistant's thinking is
  open.
- Panels: **Todos** open on the right, three items with the middle one in progress.
  Left sidebar shows two project groups, "No project" last, and three conversations.
- Window: 1600×1000. Dark.

### 2. `subagents-verify.png` — delegation and verify mode

- View: the same conversation, one turn later.
- State: the parent's `delegate` call in `verify` mode is running; the **Sub agents**
  panel lists the child, its model and status, and the reply so far. The
  Todo item the child was started for shows the child's progress indented under it.
- Panels: **Sub agents** and **Todos** in one split on the right.
- Window: 1600×1000. Dark.

### 3. `todos-gate.png` — a check that decides "done"

- View: **Todos** panel of a conversation whose list has a failing check.
- State: two items `done` with their check lines showing `passed`; one item `in_progress`
  whose check is `failed`, expanded so the command, the exit code and the tail of the
  output are visible. Nothing is marked done while a check fails.
- Panels: **Todos** only, chat visible behind it.
- Window: 1440×900. Light.

### 4. `snapshots.png` — the way back

- View: **Conversation info** panel, **Snapshots** section open.
- State: five turns listed with their change counts (`4 changed, 1 added`), one row in the
  "restore this?" confirmation state rather than restored, and the notice of the previous
  restore visible.
- Panels: **Info**.
- Window: 1440×900. Light.

### 5. `agent-profile.png` — what a profile is

- View: **Settings → Agents & prompts** → the **Build** profile open in the editor.
- State: model and thinking level set, a short system prompt append and two lines of
  instructions; **All tools available here** off, with `read`, `write`, `edit`, `bash`,
  `todo_update`, `todo_complete` and `delegate` checked. The **Plan** profile is visible in
  the list beside it.
- Panels: none.
- Window: 1440×900. Light.

### 6. `insights.png` — what a long conversation costs

- View: **Insights** panel of the same conversation at its end.
- State: context composition bar, cost curve over the turns, per-model split, and the tool
  time table with real entries. Numbers from the seeded session, not edited.
- Panels: **Insights**.
- Window: 1440×900. Dark.

## The two GIFs

Both are captures of the real app at 1440×900, 15 fps, trimmed to the interaction, looping
without a fade, under 6 MB each. Record at device pixel ratio 1 and scale down, or the
file gets large.

### 7. `steer.gif` — correcting a run in flight

- Starts: a run has just started a `bash` command that is clearly the wrong approach.
- Action: type one sentence into the composer, press Enter, and keep the camera on the
  transcript.
- Ends: the run acknowledges the correction and changes course at its next step. The
  message does not queue behind the answer.
- Dark.

### 8. `ask-user.gif` — a decision the agent will not guess

- Starts: the agent calls `ask_user` and the question card appears with three options.
- Action: click the second option.
- Ends: the answer becomes the tool result and the run continues.
- Dark.

## Alt text

The alt text lives with the page, not here. Keep it a description of what is on screen
("a Cake conversation mid-turn with the todo panel open, one item in progress"), not a
promise about what the product does.
