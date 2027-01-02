---
status: accepted
date: 2027-01-01
decided-by: the owner (built for agents, both ways to start) and the agent of the Lab's commands (the form)
supersedes: none
superseded-by: none
reservation: 3765224c4519ac2a0fcea4ac693b4e8fbd782a00
---

# ADR 0016: Agents do research with few commands that name the next call

## Context

ADR 0014 gave experiments readings, steps and a plan, and strategies versions. Nothing could write them. The owner
decided on 1 January 2027 to optimize the Lab for agents, and that both a study run and a coding session can start the
work on an experiment. An agent sees only the texts of the commands, loses answers and sends calls again. Some results
may not reach an agent at all.

## Decision

- Few commands, each of which finishes one job. What fits into an existing command is a field of it.
- A change answers with `done` and `next`, the call that comes next, and never with what was sent.
- The same call sent twice changes nothing and says so. What starts work starts nothing within 10 minutes of the same call, or beside it, and says how to start it once more.
- A study starts only for an experiment that its PLAN.md names, at a commit that is fixed before the start. The answer has
  the call that adds its reading, so that it counts as one of the lab.
- Why a version was withdrawn is read from the log of changes, which keeps every call. The table has only the day.
- A change is tried in a transaction that is taken back before it is written down (`databaseChange` in `rehearsal.ts`). So a
  refusal has its own reason and the call that works, and the log of changes holds only what was carried out.
- `RESEARCH_LOG` in `research-log.ts` is the one list of what the log may show an agent of each command.
- Publishing a version changes no bot.

## Options considered

- A command for each function of the store, about fourteen. An agent reads every text before it can choose.
- A check in front of each change that repeats the rules of the store. Two places then say what is allowed.
- An id for each call, sent by the agent, to find repeats. An agent that lost the answer has often lost the id too.

## Consequences

An agent that knows nothing of the repository can go from a plan to a result and on to new days. Each change runs its
work in the database twice, which costs milliseconds. Whoever adds a command that starts with `experiment_` or
`strategy_` gives it a line in `RESEARCH_LOG`: it does not compile without one. A test asks for a line, or for a reason
why not, for every other change. The token for GitHub needs to read the private repository, and not only to start its workflow.
