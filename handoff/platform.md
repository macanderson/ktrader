# Open questions of the platform

The design is in `docs/platform.md`. The lane that builds one of these settles
it, writes the answer into that document and deletes the question here, in the
same pull request. "data" and "contracts" before a number mean the private
repositories `ktrader-data` and `ktrader-contracts`.

The owner has put work for customers on hold. Ask the owner before you start on
any of these.

- How the web app gives a signed-in customer a token for the stream. It is settled
  that the web app signs the token with an Ed25519 key and the stream checks it
  with the public half (`apps/stream/README.md`). `docs/platform.md` does not say
  so yet: [data #78](https://github.com/macanderson/ktrader-data/issues/78).
- Where the allocator runs, and how every worker comes to the same split: [data #81](https://github.com/macanderson/ktrader-data/issues/81).
- When a share counts as too small: [data #81](https://github.com/macanderson/ktrader-data/issues/81).
- How a signal's capacity is measured from the order book: [#61](https://github.com/macanderson/ktrader/issues/61).
- How long the grace period for an unpaid bill is: [#62](https://github.com/macanderson/ktrader/issues/62).

Also open:

- Today's models and strategies are still in this public repository. A later lane
  moves them to `macanderson/ktrader-contracts`: [contracts #5](https://github.com/macanderson/ktrader-contracts/issues/5).
- The strategies of `packages/core/src/strategy` (`docs/strategies.md`) live in the
  code. They have no tables yet: [data #37](https://github.com/macanderson/ktrader-data/issues/37). A customer's bot that stays on its version
  until the customer moves it comes after that: [data #44](https://github.com/macanderson/ktrader-data/issues/44).
- No source has given `derived` or `display` rights yet. Kalshi: [data #12](https://github.com/macanderson/ktrader-data/issues/12). Kraken,
  Bitstamp and CF Benchmarks: [data #13](https://github.com/macanderson/ktrader-data/issues/13).
