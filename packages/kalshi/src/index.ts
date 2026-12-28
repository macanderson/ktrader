/**
 * Everything specific to Kalshi's API. Import the parts by path, as in
 * `@ktrader/kalshi/tickers`.
 *
 * Server only. They need Node, and most of them hold the private key:
 * - `sign`, `check`: sign requests, and try out whether a key works
 * - `socket`, `connection`: live quotes, order books, trades and the official index
 * - `gateway`: orders
 * - `testing/mock-exchange`: a stand-in for Kalshi on this computer, for tests
 *
 * Safe in the browser:
 * - `hosts`, `tickers`, `links`
 * - `wire`, `normalize`, `orderbook`: from Kalshi's messages to our own types
 * - `budget`, `order-wire`, `order-log`: helpers of the clients
 * - `testing/markets`, `testing/memory-exchange`
 *
 * `rest`, `chart` and `portfolio` do not need Node either, but Kalshi does not
 * answer requests from web pages.
 */
export { DEMO_HOSTS, LIVE_HOSTS } from "./hosts"
export type { KalshiHosts } from "./hosts"
