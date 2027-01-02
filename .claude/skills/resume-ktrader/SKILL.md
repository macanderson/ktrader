---
name: resume-ktrader
description: Collects all unfinished work on ktrader from every session, account and machine, and finishes it with workflows and subagents until nothing is free any more. Use it when the owner says "Resume delivering Ktrader autonomously", or asks to resume, continue, pick up or finish the work on ktrader.
---

# Resume delivering ktrader

The owner's sentence "Resume delivering Ktrader autonomously" asks for exactly this, with the `Workflow` tool and as many subagents as the lanes need. Do not ask back. `P` below is `node <clone of macanderson/ktrader>/scripts/progress.mjs`. `docs/progress.md` says how it works.

1. **Be able to save.** The three repositories are macanderson/ktrader, ktrader-data and ktrader-contracts. Attach the ones that this session lacks (`add_repo`, access: push). Bring the clone of ktrader to the newest `main`: `git fetch origin main`, then switch to it in a clean clone, or make a worktree of it. Run `P start`. It must say "Saved". If not, do what it says first.
2. **Read what is open.** `P list`. Tell the owner in three sentences or less: how many lanes are free, who works on the busy ones, and what you take first.
3. **Merge what is ready.** For each open pull request in a free lane that is not in conflict, is up to date with `main` and has all checks green: read its description and its open review threads, then merge it by the rules in `AGENTS.md`, "Merge by yourself".
4. **Finish the free lanes, three at a time.** Call `Workflow` with `scriptPath: <clone>/.claude/workflows/deliver-ktrader.js` and `args: { "program": "<absolute path of scripts/progress.mjs>", "lanes": [{ "id", "kind", "title" }, ...] }`, taken from the top of `P list --json`. A lane whose pull request goes into the branch of another lane comes after that one. A lane that needs one command does not need a workflow: do it yourself, with `P take` before and `P done` after.
5. **Go on.** When a workflow ends, read its result, run `P list` again, and start with step 3. When no lane is free, take issues from "Issues that are ready" the same way: bugs first, then what the bot and the money depend on, then the rest.
6. **End** when no lane is free and no issue is ready, or when only the owner can go on. Then tell the owner: what was merged, what is still busy and with whom, and the list of what only a person can do, each with its exact step. Leave out what is done by now.

Rules that hold here above all:

- Never touch a busy lane. Never work on a lane without `P take`, because two accounts can do this at the same time.
- A pull request that says "the owner merges it" or "the owner decides" is yours to decide and to merge, like every other ("First: you are in charge" in `AGENTS.md`). Read why it was held back, and settle that first.
- A lane is given back in every case: `P done <lane> "what came out"`, or `P free <lane> "what is missing"`. `done` is refused while work of the lane is not on GitHub or something in it changed. Do what its answer says. Add `--drop` only for work that you have read and that nobody needs. Then delete the folders that it names: a few checkouts of ktrader-data fill a disk. Never use `done` to try something out: it takes the lane out of everybody's list.
- Nothing starts, stops or moves a bot, places an order, or opens the sealed weeks.
- You can run out at any second. That is fine: the saver has your work, and the next account says the same sentence.
