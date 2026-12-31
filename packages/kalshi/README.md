# `@ktrader/kalshi`

Everything specific to Kalshi's API. There is no index file. Import each part by its path, as in `@ktrader/kalshi/tickers`.

## Only on a server

These need Node, and most of them hold the private key.

| Part                    | What it does                                            |
| ----------------------- | ------------------------------------------------------- |
| `sign`, `check`         | Sign requests, and try out whether a key works          |
| `socket`, `connection`  | Live quotes, order books, trades and the official index |
| `gateway`               | Orders                                                  |
| `index-list`            | Which official indexes a key gets                       |
| `testing/mock-exchange` | A stand-in for Kalshi on this computer, for tests       |
| `testing/storm`         | Runs the socket through made-up faults, for its test    |

`package.json` closes them to a browser: their entry under `exports` is `null` for the `browser` condition, so a bundle for
the browser cannot resolve them. They do not import `server-only`, because the bot and the recorder load them outside
React, and `server-only` throws there. `src/server-modules.test.ts` fails when a module that needs Node has no such entry.

## Safe in the browser

- `hosts`, `tickers`, `links`
- `series-rows`, `coins`, `contract-kinds`, `contract-choice`: which series there are, and choosing among them
- `plan-series`, `setup-parts`: the series that a bot trades by its plan, and by the setup it was started with
- `wire`, `normalize`, `orderbook`: from Kalshi's messages to our own types
- `budget`, `order-wire`, `order-log`: helpers of the clients
- everything in `testing` but the two parts above

`rest`, `chart` and `portfolio` do not need Node either, but Kalshi does not answer requests from web pages.
