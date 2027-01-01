---
status: accepted
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 1987739e2d2f195751c38669007a4de14acf904a
---

# ADR 0012: Paper bots share threads of ten

## Context

All paper bots shared one thread, and a thread cannot use more than one core. On the `c8g.xlarge`,
15 paper bots and five series took about 80% of a core. Every strategy version is to have a paper bot
of its own, so 14 more were due.

On 31 December 2026 the owner asked about more threads for the bots, and then said to split the paper
bots across threads.

## Decision

Up to ten paper bots share a thread. The first thread of the process fills up first, then a second one
starts, and so on. A paper bot keeps its thread until the process ends. Bots with real money keep a
thread each.

## Options considered

- **Split by coin.** Turned down, although ADR 0009 (the server's size) names it in its consequences.
  Each of these bots trades four coins from one account, so it cannot be divided.
- **A thread for each paper bot.** Turned down. Every thread has a price stream and engines of its own,
  which took up to a third of a core. Thirty of them do not fit on four cores.
- **One thread that reads prices for all others.** Not now. It saves the repeated price streams, but it
  changes how every bot gets its prices, those with real money too.

## Consequences

- Thirty paper bots need about two of the four cores. That is an estimate from 15 bots.
- Each thread more has its own connections to Kalshi and the exchanges.
- The threads divide the allowance of requests, so a start with more threads reads its first prices
  more slowly.
- `apps/bot/deploy/aws/memory.test.mjs` checks that the memory is enough for five such threads.
