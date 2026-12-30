# How work is saved and resumed

Any session can end at any second, because its account has no usage left, its machine is
gone or its context is full. Another account then goes on. The owner says one sentence,
"Resume delivering Ktrader autonomously", in any session with a ktrader repository.

`node scripts/progress.mjs` without a command lists the commands.

## Save

- One background process per machine, the saver, saves every session of that machine every
  150 seconds. A push may take 90 seconds, so two saves are never 4 minutes apart.
- A save is one commit on the branch `progress/<session>` of the private
  macanderson/ktrader-data. It replaces the one before.

| File          | What it holds                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `status.json` | State, time, and each folder with its branch, last commit and files. `state` is `working`, `waiting` (its turn is over), `limit` or `error`     |
| `progress.md` | What the owner asked, the last words of the session and of its subagents, and its own summary from before the last compaction                   |
| `<n>.bundle`  | Per folder, everything GitHub lacks: unpushed commits, and on top one commit with all changed and new files. `git fetch <file> refs/heads/save` |

- A save never goes to macanderson/ktrader, because that is public. Not in it: ignored
  files, `.env` files, files with a key in them, files above 10 MB. The save names those of
  the last two kinds. A file is not lost only because it is left out: push its branch.
- Nothing in a folder changes when it is saved.
- The owner's computer has a second job of its own that copies every ktrader folder there:
  `HOW.md` on the branch `handoff` of ktrader-data.

## What starts the saver

| Session                                            | What starts it                                                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| On a computer, or in the cloud with one repository | `.claude/settings.json`: hooks at the start, at each prompt and after each tool. They start it again too |
| In the cloud with several repositories             | The agent, with `node scripts/progress.mjs start`. Claude Code reads no hooks of a repository there      |
| The same, after its machine was paused             | The next commit: `start` writes a `post-commit` hook into the clones of that machine                     |

A cloud session needs write access to macanderson/ktrader-data. Without it `start` fails and
says so, and the hooks repeat it every 4 minutes.

## Resume

- `list` reads the saves, the open pull requests with their checks, the branches without
  one, the notes on `handoff`, the copies from the owner's computer and the issues. It joins
  what belongs together into lanes, so that two sessions never share a branch.
- A lane is busy for 20 minutes after its last change. It is free at once when the account
  that worked on it has no usage left.
- `take` claims it on the branch `claims/<lane>` with a push that GitHub refuses when
  somebody else claimed it since. Then it puts each saved folder back into a folder of its
  own below `~/ktrader-work`, with the unsaved files unsaved again, and writes `BRIEF.md`.
- `done` and `free` give it back. A lane that is done shows up again only when something in
  it changes.
- `.claude/skills/resume-ktrader` is what the sentence starts.
  `.claude/workflows/deliver-ktrader.js` finishes lanes: one agent works, another one
  reviews, a third fixes and merges.

## Limits

- What a session thinks is in no save, only what it says. So say in one line what comes
  next, and write the handoff note for what the code does not show.
- The words come from the transcript that Claude Code writes, whose form is not documented.
  `scripts/progress/words.mjs` passes over lines that it does not know.
- A cloud session cannot delete a branch. A daily job in ktrader-data deletes saves that are
  30 days old and hold no bundle. One with a bundle can be the only copy of somebody's work,
  so it stays until its lane is done and a person deletes it.
- ktrader-data and ktrader-contracts have a small `scripts/progress.mjs` of their own. It
  runs the one here, from the clone next to it or from a copy of the public main branch.
