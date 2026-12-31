---
status: accepted
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: none
reservation: f9c84e3f6eb3e9f7cfe91813ab49095b0a81379f
---

# ADR 0007: The shepherd starts coding sessions by itself

## Context

The shepherd could change everything in ktrader but its code. What needed new code stood in its
report under "To build", and waited until somebody started a coding agent. Stella's server
(`apps/stella`) runs coding sessions, and the shepherd has the capabilities for them like every
agent. Its instructions did not mention them, and the server had no sign-in to GitHub.

On 31 December 2026 the owner made a GitHub App and said: "we need to get the ktrader shepherd
agent the ability to write github code".

## Decision

The shepherd starts coding sessions by itself with `coding_start`, reads how they go at its next
wake, and answers them. The sessions act on GitHub as the owner's app and merge by the rules of
ADR 0005. A merge changes nothing that a bot trades: what it does with new code is an act of the
shepherd in a later wake.

## Options considered

- **Tools for git and GitHub in the shepherd itself.** A wake ends after about 13 minutes, runs
  without a checkout and could not repair CI.
- **Only an issue or a line in the report.** That is what there was: nothing gets built until
  somebody reads it.

## Consequences

- A fault, a source or a rule that earned its place can be in the code by the next wake.
- Sessions spend money on models beyond `SHEPHERD_WAKE_LIMIT_USD`. `coding_list` says how much.
- The repository is public, so the instructions keep numbers of Kalshi's data, results of tests
  and the owner's money out of its tasks. New strategies go to `macanderson/ktrader-contracts`.
- Every session can use the app's sign-in, with all that the app was allowed on GitHub.
