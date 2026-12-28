/** Where Kalshi's API lives. Safe in the browser. */

export interface KalshiHosts {
  /** Every GET goes here, private ones included. */
  readonly read: string
  /** Everything that changes something goes here. */
  readonly write: string
  readonly socket: string
}

// Frozen, because the lock on real money goes by these addresses.
export const LIVE_HOSTS: KalshiHosts = Object.freeze({
  read: "https://external-api-read.kalshi.com/trade-api/v2",
  write: "https://external-api.kalshi.com/trade-api/v2",
  socket: "wss://external-api-ws.kalshi.com/trade-api/ws/v2",
})

/** The practice exchange: a separate copy with play money, its own markets and its own keys. */
export const DEMO_HOSTS: KalshiHosts = Object.freeze({
  read: "https://external-api-read.demo.kalshi.co/trade-api/v2",
  write: "https://external-api.demo.kalshi.co/trade-api/v2",
  socket: "wss://external-api-ws.demo.kalshi.co/trade-api/ws/v2",
})

/** Whether an address is on this computer, where only a stand-in for Kalshi can be listening. */
export const isLocal = (url: string | URL): boolean =>
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)

/** Whether nothing sent there can cost real money. Kalshi has more addresses than those above, so everything unknown counts as real. */
export const isPlayMoney = (url: URL): boolean =>
  isLocal(url) || url.origin === new URL(DEMO_HOSTS.write).origin
