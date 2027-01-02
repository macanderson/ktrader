/** Kraken spot, https://docs.kraken.com/api/docs/websocket-v2/ticker */
import { get, list, microsOf, num, text, time } from "../json"
import type { Exchange } from "./exchange"

/** The best prices of one pair, named as Kraken names it: "ETH/USD". One connection each. */
export function krakenSpot(symbol: string): Exchange {
  return {
    id: "kraken",
    label: "Kraken",
    url: "wss://ws.kraken.com/v2",
    subscribe: [
      JSON.stringify({
        method: "subscribe",
        params: {
          channel: "ticker",
          symbol: [symbol],
          // An update for every change of the best prices, not only for trades.
          event_trigger: "bbo",
        },
      }),
    ],
    // Kraken sends a heartbeat every second and recommends this limit.
    silenceMs: 5_000,

    read(message) {
      if (get(message, "success") === false)
        return {
          kind: "restart",
          reason:
            text(get(message, "error")) ?? "The subscription was refused.",
        }
      const data = list(get(message, "data"))[0]
      if (get(message, "channel") === "status") {
        const system = text(get(data, "system"))
        return { kind: "status", halted: system === "online" ? null : system }
      }
      if (get(message, "channel") !== "ticker") return null
      const ts = time(get(data, "timestamp"))
      const bid = num(get(data, "bid"))
      const ask = num(get(data, "ask"))
      return ts === null || bid === null || ask === null
        ? null
        : {
            kind: "book",
            ts,
            tsUs: microsOf(get(data, "timestamp")),
            bid,
            ask,
            last: num(get(data, "last")),
          }
    },
  }
}

/** Bitcoin against the dollar. */
export const kraken: Exchange = krakenSpot("BTC/USD")
