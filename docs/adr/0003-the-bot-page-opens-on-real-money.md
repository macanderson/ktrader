---
status: accepted
date: 2026-12-29
decided-by: the owner
supersedes: none
superseded-by: none
reservation: a9452092de4cefa983ffe4f0b0f500070a469cf4
---

# ADR 0003: The Bot page opens on real money

## Context

One process runs two bots, one with real money and one on paper. Each has its own books,
settings and commands. There is one entry for the bot in the menu, so the page has to
open on one of them.

The first idea was to rename the page to "Paper" and to add a second one for real money.
The owner changed that on 29 December 2026: "actually don't rename the page make the real
money bot the default page you see when you click bot with a switch to change the page
over to the paper side".

## Decision

The Bot page keeps its name and its address, `/bot`. It opens on the bot with real money.
A switch beside the title changes to the one on paper, which has the address
`/bot?side=paper`. The switch keeps the tab that is open.

## Options considered

- **Two pages, "Paper" and "Real".** Turned down by the owner. It would also need two
  entries in the menu for what is one page.
- **Open on paper.** Turned down: the owner wants to see real money first.
- **Open on the side that was looked at last.** Not chosen: the same address would show
  different things on different days.

## Consequences

- A link or a bookmark to `/bot` shows real money, also before the first start. The page
  has to say then that this bot is not started.
- Each part of the page has to say which bot it is about, so that nobody reads paper
  results as real ones.
- What is built for one side is built for both, unless it makes sense for one only.
