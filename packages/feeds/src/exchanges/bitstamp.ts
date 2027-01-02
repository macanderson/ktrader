/**
 * Bitstamp spot, https://www.bitstamp.net/websocket/v2/
 *
 * It has no channel with only the best prices. `order_book` repeats the best 100
 * levels several times a second, so a lost message heals itself.
 */
import { get, list, num } from "../json"
import type { Exchange } from "./exchange"

function subscribeTo(channel: string): string {
  return JSON.stringify({ event: "bts:subscribe", data: { channel } })
}

/** The best prices of one pair, named as Bitstamp names it: "ethusd". One connection each. */
export function bitstampSpot(pair: string): Exchange {
  return {
    id: "bitstamp",
    label: "Bitstamp",
    url: "wss://ws.bitstamp.net",
    subscribe: [
      subscribeTo(`order_book_${pair}`),
      subscribeTo(`live_trades_${pair}`),
    ],
    silenceMs: 5_000,

    read(message) {
      const data = get(message, "data")
      const micros = num(get(data, "microtimestamp"))
      const ts = micros === null ? null : Math.floor(micros / 1_000)
      const tsUs = Math.floor((micros ?? 0) % 1_000)
      switch (get(message, "event")) {
        case "data": {
          const best = (side: string) => num(list(list(get(data, side))[0])[0])
          const bid = best("bids")
          const ask = best("asks")
          return ts === null || bid === null || ask === null
            ? null
            : { kind: "book", ts, tsUs, bid, ask, last: null }
        }
        case "trade": {
          const price = num(get(data, "price"))
          return ts === null || price === null
            ? null
            : { kind: "trade", ts, tsUs, price }
        }
        case "bts:request_reconnect":
          return { kind: "restart", reason: "Bitstamp asked us to reconnect." }
        case "bts:error":
          return { kind: "restart", reason: "The subscription was refused." }
        default:
          return null
      }
    },
  }
}

/** Bitcoin against the dollar. */
export const bitstamp: Exchange = bitstampSpot("btcusd")
