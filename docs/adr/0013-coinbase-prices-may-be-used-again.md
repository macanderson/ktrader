---
status: accepted
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: none
reservation: c63fce583d9f67089a8ec828f38ec5f4b445bd04
---

# ADR 0013: Coinbase prices may be used again

## Context

On 28 December 2026 an agent took Coinbase's prices out of the research and wrote a rule against them
into `AGENTS.md`, the docs and the recorder. Coinbase trades far more often than Kraken: thousands of
trades in a 15-minute window instead of hundreds. Without it a lead or a lag below a second cannot be
measured.

## Decision

Coinbase's prices may be used like those of Kraken and Bitstamp. The owner on 31 December 2026: "add back
coinbase data delete this rule". `research/fetch/coinbase.py` loads one-minute candles, the trades of the
studied windows and one-second bars.

## Options considered

- **Put the price model back on the mean of Coinbase and Bitstamp, as before 28 December.** Not done:
  `research/study/common.py` is frozen for the sealed-weeks test, and every result since then was made
  with Bitstamp alone. A study that wants Coinbase opens its files.
- **Add Coinbase to the live app and the recorder too.** Not part of this: neither ever had a feed of it.
- **Allow Gemini, Crypto.com and Bullish as well.** Not asked for. They stay out.

## Consequences

- The recorder no longer refuses the word "coinbase" in a setting. It still records only the exchanges in
  `VENUES` (`apps/recorder/src/sources.ts`), so Coinbase needs a feed before it is recorded.
- A rule that is triggered by Coinbase's price needs that feed in the app before a bot can trade it.
- The comment of `load_spot` in the frozen `common.py` still gives the old reason. It no longer holds.
