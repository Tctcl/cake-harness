# Snapshots

Work gets destroyed silently, so Cake snapshots the environment on its own rather than trusting an
agent to remember `git commit`.

Status: **implemented.**

## Snapshots

Work gets destroyed silently. A generator re-emits a board from the netlist and the placement tuned
an hour ago is gone; a packaging step ships a directory built from an older outline, and nothing says
so until the gerbers do not fit. The agent is not a reliable bookkeeper — running `git` itself depends
on it remembering to — so Cake snapshots the environment on its own.

**Cake takes the snapshot, not the agent.** A run that answers asks its `afterRun` hooks for work, and
`src/snapshots/` answers with one durable task per turn (`cake.turn-snapshot`). The answer is already
committed when that task runs, so a snapshot never delays the answer; one commit per turn is written
only when something changed. The task is bounded at 60 s and cannot fail the turn: a snapshot that
times out becomes one line in the next reminder instead. It does keep the conversation busy for that
long, so a message sent during a snapshot starts when the task ends rather than mid-way. A run that
fails or is aborted never answers, so it asks for no task; the next answered turn stores everything
that changed in the meantime, because a snapshot stores the tree and not a run's own diff.

**It is a shadow repository outside the work tree.** `GIT_DIR=/home/dev/.cake/snapshots`,
`GIT_WORK_TREE=/home/dev/workspace`, initialised lazily on the first snapshot with the fixed identity
`Cake <snapshots@cake.local>`. It is not the project's own repository and never writes to one, so a
project that already is a git checkout keeps its history untouched. It lives under `/home/dev`, the
container's named volume, so it survives a container recreate — the one thing #94's reminder tells the
agent about persistence is what makes the store durable too.

**What it stores, and what it refuses to.** Everything except `.git` at any depth (a user's repository,
whether a directory or a worktree's pointer file), `.cake` (the worktrees a delegation checks out), and
the directories a checkout rebuilds: `node_modules`, `.venv`/`venv`, `__pycache__`, the pytest/mypy/ruff
caches, `.cache`, `.turbo`, `.next`, `.nuxt`, `.parcel-cache`, `.gradle`. A file larger than
`SNAPSHOT_LARGE_FILE_BYTES` (50 MB) is **not** stored but is reported by path and size, because a
372 MB artefact appearing in a packaging step is exactly the thing a one-line summary has to make
obvious, and storing it would make every later commit slow and the volume grow without bound. Those
paths are added to the store's own excludes, so they do not reappear as untracked files either.

**One commit per turn**, subject `turn <n> · <conversation> · <ISO time>`, where `n` counts the
conversation's stored snapshots. Nothing is committed for a turn that changed nothing.

**The reminder says what changed.** Before each turn's reminder is built, Cake reads the store once
(`git diff --numstat`/`--name-status` from the commit the *last* reminder ended at to the newest one,
plus the large-file list and any recent failure) and adds one line to the turn-specific half:

```text
Since your last turn: 12 files changed, 1 deleted, 1 added (372 MB not snapshotted: fabrication/out.zip)
```

The commit it ended at is recorded on the turn's entry beside the reminder, which is what makes "since
your last turn" mean the last reminder rather than the last commit — an unchanged turn adds no line,
and a steer, which carries no reminder, cannot consume the change the next turn has to see. Nothing
is printed when nothing changed. A snapshot that failed is one line (`The last project snapshot
failed: …`, which is the container's own wording) so silence never reads as success.
`apps/backend/src/snapshots/snapshot-report.ts` is the pure formatter; several conversations sharing one
environment report what any of them did, because the store is the environment's.

**Restore.** The `snapshots` tool lists the conversation's recent turns and puts one back:
`{ "mode": "list" }`, then `{ "mode": "restore", "turn": 3 }` for the whole tree or with `paths` for a
subset. Before restoring, Cake takes a snapshot of the current state in a commit of its own, so a
restore can itself be undone by restoring that turn — a restore is the one operation here that
overwrites the person's work, and it must not be the irreversible one. A path that is absolute or
contains `..` is refused before it reaches a shell. The Info panel offers the same list with a confirm
step, over `GET /threads/:threadId/snapshots` and
`POST /threads/:threadId/snapshots/:turn/restore`; both run the same commands in the same container, so
the panel and the agent cannot disagree about what is stored.

A verify delegation (`docs/durable.md`, #98) may **list** the store and may not restore it: the
allowlist keeps `snapshots` and the child's selection wraps the tool so `restore` answers a refusal.
Reading is exactly what a verification wants; writing the work tree is what its mode forbids.

A conversation that runs nowhere has no work tree, so it snapshots nothing and the reminder has no
line. A delegation that runs in a worktree under `/home/dev/workspace/.cake/worktrees` is not
snapshotted either: that path is excluded, so a child's work reaches the store once it is merged into
the tree the parent shares.

## Diff and revert

A stored turn can be read before it is restored. A snapshot's parent is the tree as it was
before that turn, so `git diff <commit>^ <commit>` is exactly what the turn changed: the paths, each
with its added and removed counts, and a three-line unified diff per path. `--no-renames` reports a
moved path as one add and one delete, because that is what a per-path revert can act on. A binary
file is named and counted and never diffed.

**The diff is capped in the container, not in the browser.** The script writes the whole diff to
`$GIT_DIR/cake/turn.diff`, reports its real size, and prints only the first 256 KB, so one 20 MB
generated file costs a bounded response. A file whose body fell past that cap is still listed, with
no hunks and one line saying the diff was clipped — silence there would read as "nothing changed in
this file", which is the opposite of what happened.

**The chip is under the answer, and it means that answer.** Turn numbers count commits, so an
unchanged turn has none and one run can commit several assistant entries: neither position nor time
places a snapshot under a line of the transcript. The `afterRun` hook has the run's answer entry id,
so it rides in the commit subject (`turn 4 · 12 · <iso> · answer 45`), and the list reads it back as
the entry the turn's own chip is drawn under. A snapshot Cake takes of its own accord — the undo
point before a restore or a revert — has no answer and no chip. The chip opens an `OverlayWindow`
(the same window settings use, which fills the screen below `md`), so the transcript keeps its place
while the diff is read.

**Reverting is per path or per hunk.** A whole path goes back to the version its parent commit had;
a path the turn created is removed instead, because the earlier state is a tree without it. One hunk
goes back by `git apply -R` of that hunk alone against the work tree. The client names a path and a
hunk index and never sends a patch: the backend re-reads that file's diff from the store, rebuilds
the patch from the header git printed plus exactly that hunk, and applies that. A hunk whose context
no longer matches — the person edited the file after the turn — fails with git's own reason instead
of overwriting the newer lines; nothing was changed.

**A revert is undoable, like a restore.** Both take a snapshot of the current state first, in a commit
of its own, so undoing a revert is restoring the turn it answers with. The window reads
`GET /threads/:threadId/snapshots/:turn/diff` and reverts through
`POST /threads/:threadId/snapshots/:turn/revert`, which run the same commands in the same container as
the `snapshots` tool, so the window and the agent cannot disagree about what the store holds.
