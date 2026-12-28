/**
 * @ktrader/kalshi: everything specific to Kalshi's API.
 *
 * Import by path. `sign`, `check` and the clients are server only: they hold the
 * private key. Everything else is safe in the browser.
 */
export const KALSHI_REST_BASE = "https://api.elections.kalshi.com/trade-api/v2"
export const KALSHI_WS_URL = "wss://external-api-ws.kalshi.com/trade-api/ws/v2"
