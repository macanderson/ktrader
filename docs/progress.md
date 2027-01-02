# How work is saved and resumed

Any session can end at any second, because its account has no usage left, its machine is
gone or its context is full. Another account then goes on. The owner says one sentence,
"Resume delivering Ktrader autonomously", in any session with a ktrader repository.

`node scripts/progress.mjs` without a command lists the commands. The top of
`scripts/progress.mjs` says which file does what.

## Save

- One background process per machine, the saver, saves each session of that machine every
  150 seconds, up to four at the same time. What GitHub has is less than 4 minutes old as
  long as a save takes less than 90 seconds. When it is older, `check` and the hooks say so.
- A save is one commit on the branch `progress/<session>` of the private
  macanderson/ktrader-data. It replaces the one before. A bundle that did not change is
  not sent again.

| File          | What it holds                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status.json` | State, time, and each folder with its branch, last commit and files. `state` is `working`, `waiting` (its turn is over), `limit` or `error`               |
| `progress.md` | What the owner asked, the last words of the session and of its subagents, and its own summary from before the last compaction                             |
| `<n>.bundle`  | What GitHub lacks of one folder: unpushed commits, and on top one commit with all changed and new files. Or one branch that no folder shows, or one stash |

- In the cloud, a save holds every ktrader clone and worktree of the machine. On a computer
  it holds those that the session and its subagents worked in, going by their commands and
  edits, and the branches and stashes of these clones that changed since the session began.
- A save never goes to macanderson/ktrader, because that is public. Not in it: ignored
  files, files that hold secrets by their name, files above 10 MB, and more than 30 MB of one
  folder. The small files go first. A key is cut out of a file. A commit with a secret stays
  behind, and its files go without it. The save names what it left out, and the session hears
  it once when that was work. `scripts/progress/keys.mjs` has the rules.
- Nothing in a folder changes when it is saved.
- A folder that git cannot read now keeps its last good copy on GitHub, marked `old`.
- A cloud session that comes back on a new machine does not overwrite what the old machine
  saved. That becomes the lane `<session>.<machine>`, which this session can take at once.
- A clone of a clone on the same machine is not seen: clone from GitHub, or use a worktree.
- The owner's computer has a second job of its own that copies every ktrader folder there:
  `HOW.md` on the branch `handoff` of ktrader-data.

## What starts the saver

| Session                                            | What starts it                                                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| On a computer, or in the cloud with one repository | `.claude/settings.json`: hooks at the start, at each prompt and after each tool. They start it again too |
| In the cloud with several repositories             | The agent, with `node scripts/progress.mjs start`. Claude Code reads no hooks of a repository there      |
| The same, after its machine was paused             | The next commit: `start` and `take` write a `post-commit` hook into the clones of that machine           |

The same hooks tell the agent when its saves fail, every 4 minutes, and once when another
session took over its work. A cloud session needs write access to macanderson/ktrader-data.
Without it `start` fails and says so.

## Resume

- `list` reads the saves, the open pull requests with their checks, the branches without
  one, the notes on `handoff`, the copies from the owner's computer and the issues. It joins
  what belongs together into lanes, so that two sessions never share a branch: all sessions
  that have the same branch are one lane, and so are a session and the one that took it over.
- A lane is busy for 20 minutes after its last change, and for as long as the session that
  took it works. It is free at once when the account that worked on it has no usage left.
- `take` claims it on the branch `claims/<lane>` with a push that GitHub refuses when
  somebody else claimed it since. Then it puts each saved part back below `~/ktrader-work`:
  a folder with its unsaved files unsaved again, a merge as a merge, a branch as a branch, a
  stash as a stash. `BRIEF.md` there says where all of it is, and what could not be put back.
- `~/ktrader-work/.shared` has the history of each repository once per machine, and the
  clones of all lanes borrow from it. Never delete it while a lane is open there. Delete the
  folder of a lane when `done` says so.
- `data/` of ktrader-data takes gigabytes in each checkout, so it is hidden in the folders of a
  lane, unless unsaved work lies in it. git and the saver take a hidden file for unchanged. To
  see a part of it: `git sparse-checkout add /data/<part>/`.
- Taking a lane again brings only what others saved in it since, into a new folder.
- What a session does in the folders of a lane belongs to the lane, not to the session: its
  save shows it there, and whoever has the lane next gets it.
- `done` and `free` give it back. Only the session that has a lane can do that. `done` is
  refused with a list when the folders of the lane hold work that GitHub lacks, or when
  something in the lane changed since it was taken. With `--drop` the work in the folders is
  given up: no save has it again until it changes. `done` settles what the session has seen.
  Each part shows up again when it changes.
- `.claude/skills/resume-ktrader` is what the sentence starts.
  `.claude/workflows/deliver-ktrader.js` finishes lanes: one agent works, another one
  reviews, a third fixes and merges.

## Limits

- What only the index has goes with the file as it is on disk: a staged text that was changed
  again is not saved apart. Changes to a file marked `skip-worktree` or `assume-unchanged`,
  and commits that only a tag or the reflog leads to, are in no save.
- What a session thinks is in no save, only what it says. So say in one line what comes
  next, and write the handoff note for what the code does not show.
- The words come from the transcript that Claude Code writes, whose form is not documented.
  `scripts/progress/words.mjs` passes over lines that it does not know.
- A cloud session cannot delete a branch. A daily job in ktrader-data deletes saves that are
  30 days old and hold no bundle. One with a bundle can be the only copy of somebody's work,
  so it stays until its lane is done and a person deletes it.
- ktrader-data and ktrader-contracts have a small `scripts/progress.mjs` of their own. It
  runs the one here, from the clone next to it or from a copy of the public main branch.
