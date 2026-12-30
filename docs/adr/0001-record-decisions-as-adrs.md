---
status: accepted
date: 2026-12-29
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 9ef8fb602c934cb93c6f83965b2bfce63f827189
---

# ADR 0001: Record decisions as ADRs, with numbers reserved on GitHub

## Context

Agents write most of ktrader. Many of them work at the same time, on several
accounts and computers, and each one begins without knowing what the others know.

Until now a decision was kept in a chat, a pull request, an issue or a handoff note.
Those are hard to find later, and some are deleted. So an agent can undo a decision
without knowing that it was one, or ask the owner the same question again.

An ADR (architecture decision record) is one short file for one decision: what was
decided, why, and what was turned down. They usually carry a running number. When
agents pick that number themselves, two open pull requests take the same one. One of
them then has to change its number and every link to it. A hand-kept index makes it
worse, because every pull request changes the same lines.

The owner asked for this on 29 December 2026: "We need to start recording ADRs and we
need to make that part of our agentic SDLC right now", with "scripts and infra so
agents dont have to guess the correct adr number".

## Decision

**Where.** One file for each decision in `docs/adr/`, in the pull request that carries
the decision out. A decision without code gets a pull request of its own. The
repository is public. A decision that may not be public, by the rule "Public files" in
`AGENTS.md`, goes to `macanderson/ktrader-data` and gets no ADR here.

**When.** Write one before the work is merged when any of these is true:

- The owner decides how ktrader behaves, what it may do, or what is not built.
- It changes how parts talk to each other, where data is kept, or the form of stored data.
- It adds, replaces or removes a service, a framework or a paid product.
- It sets or changes a rule for orders, money, risk, access, keys or privacy.
- It changes how agents or people work: checks, releases, branches, records.
- It is costly to undo, or a later reader would ask why it was not done the obvious way.
- It goes against an ADR that is in force. Then supersede that one.

Write none for a bug fix that restores what was meant, a name, a layout detail, an
update of a package, or a choice that one later pull request can undo at no cost.
When in doubt, write one. A short one is enough.

**Who.** An agent writes it down. The owner decides, and `decided-by` says so. An agent
that decides something itself names itself there, and never the owner. An ADR is a
proposal while its pull request is open and can be changed freely. The merge accepts it.

**Numbers.** Only `node scripts/adr.mjs new "Title"` gives out a number. It creates the
ref `refs/adr/0007` on GitHub with a push that GitHub refuses when the ref exists. The
agent that loses a race gets the next number. Without an answer from GitHub the script
stops and writes nothing. The record keeps the commit of its ref in `reservation`, so
CI can tell a reserved number from a guessed one. A number that is not used stays
unused. A gap means nothing. There is no index file: `node scripts/adr.mjs list` makes
the list when it is asked for.

**Never deleted, never rewritten.** After the merge an ADR stays as it is. It is not
deleted, renamed or edited, also when the decision turned out wrong. The code still
carries traces of old decisions, and other records, commits and issues link to them.
Without the old record, nobody can tell a reason that no longer holds from one that was
forgotten, and the same mistake is made again. An ADR that can be edited afterwards
also proves nothing about what was known at the time.

**Superseding.** To change or end a decision, run
`node scripts/adr.mjs supersede 7 "Title"`. It makes a new ADR and changes two lines in
the old one: its status and the number of the new one. The new ADR says what has changed
since, and repeats whatever part of the old one still holds, because the old one is no
longer in force as a whole. When nothing takes its place, the new ADR says that the
decision has ended. One ADR may supersede several.

**In force.** An ADR with the status "accepted" binds every agent. Read the list before
you design something. When an ADR and the code differ, one of them is a bug: say so
and do not pick one silently.

**The check.** The job `Lint, type-check, test, build` fails for a pull request in which an
ADR has a number that was not reserved for it, has an empty part, was changed or deleted
after its merge, or is superseded in one direction only. A red check only stops a merge
when the settings of the repository require it. Until then, nobody merges an ADR on red.

## Options considered

- **The next free number in the folder.** The usual way. Two open pull requests get the
  same number, and nobody sees it before the second one is merged.
- **A number at the merge.** No clash, but until then the ADR has no name that code, other
  records and issues can use. It also needs a job that may write to `main`.
- **A date or random letters instead of a number.** No clash and no script. But people
  cannot say "ADR 7", and the order is lost.
- **The number of the pull request or of an issue.** Unique, but it exists only after the
  file is written, or needs an issue for every ADR.
- **A file with the next number, or an index in the folder.** Every pull request would
  change the same line. That is the conflict this is meant to avoid.
- **ADRs in the private repository only.** The code and its reasons would drift apart,
  and a pull request could not carry both.

## Consequences

- GitHub gives each number to one reservation only, and pull requests with ADRs do not
  conflict. The exception is two that supersede the same ADR. That is a real
  disagreement, and it should show.
- Numbers belong to the repository that `origin` names. In a fork they count for the fork
  only.
- When one record reaches `main` under two file names, one of the two files is deleted.
  That is the only deletion the check allows, because the record itself stays.
- Taking a number needs a connection to GitHub and the right to push there. An agent
  without it asks one that has it.
- CI cannot see that an ADR is missing. The agent that writes the code and the one that
  reviews it have to ask.
- The refs under `refs/adr/` must stay. They are not branches, so cleaning up branches
  does not touch them.
- A mistake in a merged ADR, also a small one, is corrected with a new ADR or left alone.
