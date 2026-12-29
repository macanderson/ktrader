# Open questions of the platform

The design is in `docs/platform.md`. The lane that builds one of these settles
it, writes the answer into that document and deletes the question here, in the
same pull request.

- How the stream recognises a customer who signed in on the web app.
- Where the allocator runs, and how every worker comes to the same split.
- How a signal's capacity is measured from the order book.
- How long the grace period for an unpaid bill is, and when a share counts as too
  small.

Also open:

- Today's models and strategies are still in this public repository. A later lane
  moves them to `macanderson/ktrader-contracts`.
- Nothing uses `packages/core/src/strategy` (`docs/strategies.md`) yet.
- As of 28 December 2026 no source has given `derived` or `display` rights.
