# Use cases

What a person actually does in Cake, in the order they do it. Each case lists the state it
starts from, the clicks, what should appear, and the checks that separate "the agent said it
worked" from "it worked". The checks are the point: they are written so a later pass — manual
or scripted against the API and a Playwright run — can turn them into an acceptance test.

Everything here runs against one install with one container-backed environment. A conversation
with no environment is a different thing: no shell or file tools, so none of these flows work
there.

## The seed every case starts from

1. Install Cake ([install](./deployment.md) or the tctcl.de pages), sign in as the owner.
2. **Settings → Providers** → **Accounts**: add an OpenCode Go key. It is checked against
   the provider before it is stored.
3. **Settings → Environments**: add one, then start it and wait for `running`.
4. Sidebar: **+** on a project heading, or **New conversation** with no project, and pick
   **Build**. A new conversation gets a project through the dialog's project select, and the
   project names the environment it runs in.
5. **Settings → Agents → Build**: choose a model and thinking level, then save. Which
   account pays for that model is the model's route (Settings → Providers → **Models**), not
   a choice of a project.

The environment's container starts in `/home/dev/workspace`, with pnpm, ripgrep, `gh`, jq, `unzip`
and a C/C++ toolchain in the image. `/home/dev` is a volume, so clones and global tools
survive a container restart.

---

## 1. Fix a failing test in a cloned repository

**Why this one:** it is the shortest path through everything Cake claims — container tools, a
todo list with a check that gates "done", a verify sub agent, and the snapshot for the turn.

**Setup**

- Pick a public repository with a test suite you can run in the container and one failing test
  in it: either a test that already fails on a fresh clone, or one you add on purpose (assert
  the wrong value, run the suite, watch it fail). Node projects work out of the box, because
  pnpm, Corepack and a C/C++ toolchain are in the image. Another language needs its toolchain
  first: **Environment → Tooling** installs apt and npm packages.
- `demo` → **Environment** → **Terminal**: `git clone <repo-url> work && cd work`, then run the
  suite once with `<test command>` and keep the failing output.
- The commands below use `work/` and `<test command>`; replace the second with what the project
  actually runs (`pnpm test`, `go test ./...`, `cargo test`).

**Steps**

1. Sidebar **+** beside `demo`, choose **Build**.
2. Prompt:

   ```text
   One test in work/ fails under `<test command>`. Reproduce it first, then fix the cause with
   the smallest change. Write the work as a todo list; the last item must have a check that
   runs `cd work && <test command>` and expects exit 0.
   ```

3. Open the **Todos** panel (right panel **+** → Todos) before the first tool call finishes.
4. Let the agent work. Do not accept a `done` claim; watch the check line instead.
5. Ask for an independent check in the same conversation:

   ```text
   Use Verifier in verify mode on this turn: read the diff, say whether it fixes the cause,
   and name anything the change leaves untested.
   ```

   **Verifier** is created in `demo` → **Sub agents** → **New sub agent**, with a model, an
   allowed-models list, and **Callable by** set to **Build**. Its own tool grants do not
   matter for `verify`: the mode hands the child a fixed read-only set.

**What you should see**

- The transcript shows the reproduction `bash` call with its failing output, then `read` and
  `edit` calls, each expandable.
- The **Todos** panel shows the items with the last one `in_progress`; its check is listed as
  `not run` until the agent calls `todo_complete`.
- When the check runs, a check line appears in the transcript and the panel shows
  `passed` with a time. Only then does the item turn `done`.
- The **Sub agents** panel lists `Verifier` with a status and its report; the item the child
  was started for shows the child's own todo progress indented under it.

**What proves it works**

- In the terminal, `git -C /home/dev/workspace/work diff` shows the change the transcript
  claimed, and `cd work && <test command>` exits 0 when you run it yourself.
- The Todo item is `done` and its check says `passed`; an item whose check fails stays
  `in_progress` with the failing output, not `done`.
- The verify child's transcript contains no `write`, `edit`, `bash` or `codemode` call, and no
  successful `snapshots restore`.
- `demo` conversation → **Conversation info → Snapshots** has a snapshot for the turn that
  changed files, with a change count that matches `git diff --stat`.

**Known limits**

- A verify child has no shell either, so it cannot run the test suite. Evidence about the test
  comes from the parent's `todo_complete` run; the child judges the diff and the reported
  output.
- The test must be able to run inside the container. A suite that needs a database, a browser
  or a network you do not have fails for reasons the agent cannot fix.

---

## 2. Plan with Plan, build with Build

**Why this one:** the two seeded profiles exist to be used together, and it shows that a
profile is a grant set, not a prompt suggestion.

**Setup:** `demo` from above. Nothing else.

**Steps**

1. Sidebar **+** beside `demo`, choose **Plan**.
2. Prompt:

   ```text
   I want to add a `--json` output flag to work's main command. Read the code, ask me anything
   that changes the design, then give me an ordered plan with the files involved and the checks
   that would prove it.
   ```

3. Answer the `ask_user` question card if it appears: pick an option or type an answer.
4. When the plan arrives, copy it. Start a second conversation with **Build** (**+** →
   **Build**) and paste it, prefixed with `Implement this.`.

**What you should see**

- **Plan** answers without a single write: its offered tools are `read`, `grep`, `find`, `ls`,
  `git`, `web_fetch`, `todo_update` and `ask_user`.
- The plan names files and steps rather than describing intentions.
- **Build** implements and runs commands; its transcript has `write`/`edit`/`bash` where
  Plan's had none.
- Switching the agent inside one conversation (the agent control above the composer) changes
  the granted tools for the next turn, but the system prompt append stays as frozen at the
  conversation's first request. For a different role with different instructions, start a new
  conversation.

**What proves it works**

- Plan's transcript has no `write`, `edit` or `bash` call, and no file in the tree changed
  (`git status` in the terminal), while its answer still names the real files.
- Build's transcript applies the plan and its `todo_complete` checks pass.
- The first turn of each conversation carries a context row with the prompt sections and the
  tools offered; open it and compare Plan's list with Build's.

**Known limits**

- Plan cannot run tests or typecheck, so its plan can be wrong about behaviour. That is why
  Build gets the checks.

---

## 3. Watch a long-running script without blocking the chat

**Why this one:** the two ways a long command can run — the agent's background job and your own
terminal — behave differently, and both are easy to confuse with "the agent is stuck".

**Setup:** a command in the container that takes minutes — a full `pnpm install && pnpm build`
in a large repository, a test suite with plenty of cases, a migration against a copy of a
database. The `work/` clone from case 1 works if its suite is slow enough.

**Steps**

1. New conversation with **Build**. Prompt:

   ```text
   Run `cd work && <slow command>` in the background; it takes about ten minutes. While it
   runs, list the files in the source directory and summarise what each one does.
   ```

2. Keep watching the chat. Then, without waiting, send a second message:
   `When the job finishes, tell me the exit code and the last twenty lines.`
3. Separately: **Environment → Terminal**, run the same command yourself, close the terminal
   tab, and reopen a terminal from **Environment**.

**What you should see**

- The `bash` call returns at once with a job id instead of an output block, and the run
  continues with the file listing.
- When the command ends, a job line appears in the transcript with its outcome, and the run
  reads it at its next boundary. Nothing polls.
- A message sent while the agent works is a steer: durable places it at the run's next
  boundary, so the agent answers it in this turn rather than after the answer it has not
  given yet.
- The terminal keeps the scrollback through a closed tab: reopening replays it. A backend
  restart ends terminal sessions, not the conversation.

**What proves it works**

- The job line exists exactly once, with an exit code, and the agent's summary matches it.
- The conversation answered the second message in the same turn: the correction appears in the
  transcript before the turn's final answer, not in a turn of its own.
- `ps` in a terminal shows the command still running while the chat is responsive.
- After a backend restart, the job line is still in the transcript (a job itself is abandoned
  on restart, so nothing re-runs and no side effect repeats).

**Known limits**

- A background job reports its output when it ends, not while it runs. For live output, use
  the terminal.
- A job is not durable across a backend restart, on purpose: re-running a command whose side
  effects already happened is worse than losing its output.

---

## 4. A todo list whose checks gate "done"

**Why this one:** it is the difference between an agent saying it is finished and the harness
finding out.

**Setup:** `demo`, a repository that can be tested in the container.

**Steps**

1. New conversation with **Build**.
2. Prompt:

   ```text
   Do this in three items, with checks the harness runs:
   1. Add a `--json` flag to work's main command.
   2. Cover it with a test.
   3. Run `<test command>` and `<lint command>` and make both pass.
   ```

3. Open **Todos**. Expand an item to see its checks and the recorded output.
4. If a check fails, wait. Do not press anything: the failing output is in the tool result and
   the agent is expected to fix and re-run.

**What you should see**

- The list renders each item with a status glyph, and only one item is `in_progress`.
- A check line appears in the transcript only when the checks ran and the outcome differs
  from the last recorded run — one line per change, not one per attempt.
- A failing check leaves the item `in_progress`, with the exit code and the tail of the output
  clipped to 4,096 characters. A passing run marks it `done` and records the evidence.
- `todo_update` writes the list; `todo_complete` is the only way to `done`. An agent that
  writes `done` into the list gets a refusal that names the item.

**What proves it works**

- Every `done` item has a `passed` check line with a timestamp; every `passed` command actually
  exits 0 when you run it in the terminal.
- An item with no checks, if you allow one, is marked done on the agent's word and the harness
  says so — it wrote no check entry.
- The list holds at most 40 items, 8 checks per item, and one completion run has a ten-minute
  budget in total.

**Known limits**

- Checks run with the environment container's shell, as `dev`, in `/home/dev/workspace`. A check
  that needs a service the container does not have will fail no matter what the agent does.
- The list belongs to one conversation and one agent. A sub agent keeps its own list.

---

## 5. Restore a snapshot after a bad turn

**Why this one:** it is the recovery path when a turn deletes the wrong thing, and it is where
people look first when something went wrong.

**Setup:** a conversation with at least two turns that changed files, for example case 1.

**Steps**

1. Open **Conversation info** (right panel **+** → Conversation info) → **Snapshots**.
2. Pick the turn before the bad change, click restore, and confirm the row's question.
3. Alternatively, ask the agent: `List the snapshots of this conversation, then restore turn 3.`

**What you should see**

- One entry per turn that changed something, with `changed`, `added` and `deleted` counts and
  the store's own commit time. Newest first.
- A restore asks first; it does not overwrite the work tree on a single click.
- Before restoring, Cake stores the current tree as its own turn, so the restore can be undone
  by restoring that turn. The answer names the turn that holds the undo point.
- A partial restore is possible: `{ "mode": "restore", "turn": 3, "paths": ["cmd/"] }` puts back
  one subtree instead of everything.

**What proves it works**

- `git status` in the terminal shows the tree as it was at that turn, and files added after it
  are gone.
- The confirmation answer names the undo turn, and restoring that turn brings the bad state
  back — the restore is not a one-way door.
- The snapshot list gained an entry for the restore itself.

**Known limits**

- The store lives in `/home/dev/.cake/snapshots` inside the container and only tracks
  `/home/dev/workspace`. Work outside that tree, and a conversation with no environment, is not
  snapshotted.
- A path that leaves the work tree or is a symlink out of it is refused, not restored.

---

## 6. Steer a run that chose the wrong approach

**Why this one:** it is the cheapest interaction in the product and the one people miss.

**Setup:** any conversation with **Build** and a repository in the environment.

**Steps**

1. Send a prompt that invites a wrong first step: `Refactor the code in work/ into classes.`
2. While the agent is still working, send: `Stop. Keep it plain functions; no new files.`
3. If you want it to end instead: press the stop button beside send.
4. Optionally, pin the decision so it survives compaction: `Pin that decision with the state
   tool.`

**What you should see**

- The message is not queued behind the answer: the run reads it at its next boundary and
  changes course in the same turn.
- **Stop** ends the run; the transcript keeps everything that happened before the stop, and
  the composer is usable again.
- The pinned state block is re-stated in every later turn, including after a compaction.

**What proves it works**

- The transcript shows the correction before the final answer, and the changes after it match
  the correction.
- After a stop, no new tool calls appear and the run is marked stopped rather than failed.
- After a reload, the conversation, the steer and the pinned state are all still there.

---

## Benchmarks

Planned, not measured. There are no numbers in this file on purpose: a comparison without a
fixed task set, machine and model is noise, and I have not run one yet.

The plan is to run the same six tasks from this file, each from a clean environment at the same
commit, on the same host, with the same model and thinking level:

- **Task success** — did the task's own check pass (the `todo_complete` command, or the
  repository's test suite), scored by the harness rather than by reading the transcript.
- **Wall time** — from submit to the last turn that ends with a passing check; medians over
  three runs, since model latency varies more than the tasks do.
- **Tokens and cost** — input and output tokens per task from the conversation's **Insights**
  panel, cost as each model call reports it and Insights sums it. Sub agents count toward the
  conversation that started them.
- **Quality of the result** — a blind review of the diff by a second model and, where it makes
  sense, by me: smallest change, tests touched, anything claimed but not done. Reported as
  pass/fail per task, never as a score out of ten.

Baselines, in this order: plain Pi CLI on the same task, Claude Code, and no agent at all for
the tasks a person can finish in a minute. Each baseline gets the same repository state, the
same model where it accepts one, and the same check. The point is not which tool wins; it is
where the container, the todo checks and the verify sub agent change the outcome, and what
that costs.

Three runs per cell, results in this file plus raw transcripts in the release notes. Until
that exists, treat every claim in a comparison post — mine included — as unmeasured.
