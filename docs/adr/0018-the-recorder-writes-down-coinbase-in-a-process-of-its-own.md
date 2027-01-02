---
status: accepted
date: 2027-01-02
decided-by: Stella, session c2d87b01. The owner decides by merging
supersedes: none
superseded-by: none
reservation: 68579da920dbf42bb8a1c51ad6c26c5ed8dda857
---

# ADR 0018: The recorder writes down Coinbase in a process of its own

## Context

The experiment which-feed-moves-before-kalshi needs Bitcoin prices from more sources than Kraken and
Bitstamp. The recorder that writes down Kalshi runs on a server beside bots, and its files cannot be
made again. A new source can flood, hang or send what nobody expected.

## Decision

The recorder starts a child process for the new feeds (`apps/recorder/src/fast/`). It has no Kalshi key,
and has its own lock, files, manifests and limits. Its files lie in `recordings/fast/`, stream `FAST`. When
it reaches a limit it hangs up and marks a gap. Its trouble is a note in health and never makes the recorder
unhealthy. It records Coinbase Exchange's BTC-USD and the future BIP-20DEC30-CDE of Coinbase Derivatives.
No bot, strategy or order path reads them.

## Options considered

- **Two more exchanges in `SPOT`, in the recorder's own process.** One flood would delay Kalshi's messages.
- **A service or a server of its own.** Safer still, but it needs its own release, alarms and cost.
- **Lowest processor priority for the child.** Tried on a busy machine: messages waited for up to minutes,
  so their time of arrival was wrong. It runs at a slightly lower priority, and drops a connection whose
  messages are read more than five seconds late.
- **Kraken Futures, OKX, Bybit and Binance.** Left out. The pull request has the reason for each.

## Consequences

- The two processes still share the processor, the disk and the container's memory limit. When memory runs
  out, the kernel ends the child first.
- The nightly check does not cover the stream `FAST`.
- A source is added in `VENUES` and `fastExchanges`, once its terms were read.
