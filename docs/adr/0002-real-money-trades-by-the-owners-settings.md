---
status: accepted
date: 2026-12-29
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 96c2764d3311c418d07c3646101fe2f5feef7f84
---

# ADR 0002: Real money trades by the owner's settings, with no limit of the code's own

## Context

Until 29 December 2026 the code stood between the owner and real money. It needed a
switch in the bot's environment, a loss budget, a rehearsal and a permission that ran
out after some days. It also had highest sizes that no setting could change.

The account and the risk are the owner's. The owner asked for all of that to go: "please
remove all guards in place that prevent me from trading with real money". Asked what the
bot with real money still enforces, the owner chose "Only my settings, prefilled".

## Decision

- The owner's bot trades exactly what the owner's settings and the assigned strategy say,
  with real money and on paper. No limit, ceiling, switch, waiting time or gate of the
  code's own stands in between.
- Every limit is a setting of the owner, and each one can be switched off. The first start
  with real money fills in 10 contracts an order and a daily stop of $60. Both are
  suggestions, and the owner can change them.
- Only the owner starts the bot. A start lasts until the owner presses Stop.
- Two things stay, because they keep the bot correct and do not judge the owner's choice.
  It compares its books with Kalshi, and it never sends an order twice.
- ktrader says plainly what a strategy made in its tests and how sure that is. It does not
  argue against real money.

This holds for the owner's own bot. The rules for customers' bots in `AGENTS.md` stay as
they are.

## Options considered

- **A set time on paper before real money.** Turned down: whether to take the risk is the
  owner's choice.
- **A loss budget and a start that runs out after some days.** This was the plan until
  29 December 2026. Turned down with the other guards.
- **Limits in the code, above the owner's settings.** Turned down: the owner could not
  change them without a new version.
- **No values filled in at the first start.** Turned down: the owner chose "prefilled".

## Consequences

- What the owner sets is what is traded. A wrong setting costs money, and nothing in the
  code catches it. So the page has to show the size and the limits plainly before a start.
- A change that adds a gate or a limit of the code's own to the owner's bot goes against
  this record.
- The result of a test or of a paper run stops no bot. It is shown, and the owner decides.
