---
status: accepted
date: 2026-12-29
decided-by: the owner
supersedes: none
superseded-by: none
reservation: b2e14b86f75c300169818437cec87dd56cb06261
---

# ADR 0004: The bot trades with the Kalshi key that is already set

## Context

The bot reads live prices with the owner's Kalshi key. Real orders need a key that may
trade. A key of its own for orders would be one more to make, store and replace.

The owner said on 29 December 2026: "the kalshi key i already provided has full ability to
trade".

## Decision

The bot with real money places its orders with the key that also reads the prices,
`KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY`. Nobody asks the owner for a second one.

A second key stays possible. When `KALSHI_TRADE_API_KEY_ID` and `KALSHI_TRADE_PRIVATE_KEY`
are set for the bot, it uses that pair for orders and the first one for prices.

## Options considered

- **A second key, always.** One key would then only read. Turned down: the owner has a key
  that does both, and a second one is more to look after.
- **No way to set a second key.** Turned down: with it the owner can later separate the two
  without a change of the code.

## Consequences

- The start with real money needs no new key.
- Whether the key may trade shows only at the first start, because before that the bot
  changes nothing at Kalshi. When Kalshi refuses, the Bot page says so and the paper bot
  goes on.
- Replacing the key touches prices and orders at once.
- It stays true that only `apps/bot` places orders. The web app never does, whatever its key
  may do.
