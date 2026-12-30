---
status: accepted
date: 2026-12-29
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 9016e5adfea5f965e26b943e3b29e830b501ee2b
---

# ADR 0005: Code is written for agents, and agents merge by themselves

## Context

Agents write and read nearly all of this code. The rules asked for words that suit people
everywhere, comments and commit messages included, and pull requests waited for the owner
to merge them. Both cost agents context and time.

## Decision

1. Code, comments, tests, docs, records and commit messages are optimized for agents and
   their context only. The owner: "optimize the code for agents and agent context", and
   "they can format and store the code wherever they want they just need to optimize for
   agent ergonomics". `AGENTS.md`, "Write for agents", defines it.
2. Agents merge by themselves once the checks are green. The owner: "nobody thats a human
   will ever hold you up from merging prs autonomously".
3. A merge never changes the behaviour or the strategy of the bot that is active. A person
   changes it, and ends or restarts a run, in the web app. Paper and real money are the same
   in this. `AGENTS.md`, "Merge by yourself", says how that is made sure of.

## Options considered

- Code that suits people and agents alike: turned down by the owner. Where the two differ,
  every compromise costs context.
- Agents optimize the app's own words too: not done. People use the pages.
- New bot versions that go live with the merge: turned down. It would break point 3.

## Consequences

- An agent may move and reshape files without asking. Checks must be good enough to stand in
  for a reviewer, so a gap in them is fixed first.
- People read the changes after the merge, so a mistake is corrected with a new pull request.
- Old issues and notes that say "leave the merge to Mac" no longer hold. Starting, stopping
  and moving a bot is still the owner's.
