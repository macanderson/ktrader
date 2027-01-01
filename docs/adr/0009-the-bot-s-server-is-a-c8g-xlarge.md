---
status: accepted
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 651e6397d3fc10d09acdc29b4bb267ee5ac66744
---

# ADR 0009: The bot's server is a c8g.xlarge

## Context

The bots and the recorder share one server, a `t4g.small`: two shared processors that cost extra above
a fifth of their time, and 2 GB. On live prices they nearly fill both. Every strategy version is to
have a paper bot of its own, and bots with real money run in the same process.

The owner asked on 31 December 2026 to prepare the move to a larger server, and then: "why don't we
upgrade one more notch above large".

## Decision

The server is a `c8g.xlarge`: four processors of its own and 8 GB, in both templates. The bot's
container may use 2.5 GB. The recorder stays beside the bots.

## Options considered

- **Stay on `t4g.small`.** Turned down: there is no room for more bots.
- **`c8g.large`, two processors and 4 GB, at half the price.** Turned down by the owner. A burst of
  the paper bots, the learning or the recorder would still take time from the bots with real money.
- **A server for the bots alone.** Not now: it moves keys, the journal and the alarm, and the larger
  server already gives the threads with real money room.

## Consequences

- The server costs about $116 a month.
- The change stops the recorder and every bot for some minutes, once. The owner picks the time.
- All paper bots still share one thread, and more processors do not make it faster. When it becomes
  the limit, it is split by what the bots trade and not by bot: each thread has a price stream and
  an engine of its own.
- `apps/bot/deploy/aws/memory.test.mjs` holds the size and the limits together.
