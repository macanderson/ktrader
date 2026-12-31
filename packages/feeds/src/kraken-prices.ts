/** What coins cost right now on Kraken, for a page that shows several of them at once. No key is needed. */
import { type Fetch, getText } from "./http"
import { get, list, num, parseJson } from "./json"

/** Kraken's own symbols where they differ from everybody else's. */
const symbolOf = (coin: string): string => (coin === "BTC" ? "XBT" : coin)

/** Between the best bid and the best offer, in dollars, by coin. One that Kraken does not name is left out. */
export function parseKrakenPrices(
  answer: unknown,
  coins: readonly string[]
): Map<string, number> {
  const result = get(answer, "result")
  // It answers "ETHUSD" with "XETHZUSD" and "SOLUSD" with "SOLUSD".
  const names = Object.keys(result && typeof result === "object" ? result : {})
  return new Map(
    coins.flatMap((coin) => {
      const symbol = symbolOf(coin)
      const name = names.find((one) =>
        new RegExp(`^X?${symbol}Z?USD$`).test(one)
      )
      if (name === undefined) return []
      const pair = get(result, name)
      const [ask, bid] = ["a", "b"].map((side) => num(list(get(pair, side))[0]))
      return ask && bid ? [[coin, (ask + bid) / 2] as const] : []
    })
  )
}

export const loadKrakenPrices = async (
  coins: readonly string[],
  fetch?: Fetch
): Promise<Map<string, number>> =>
  parseKrakenPrices(
    parseJson(
      (
        await getText(
          `https://api.kraken.com/0/public/Ticker?pair=${coins.map((coin) => `${symbolOf(coin)}USD`).join(",")}`,
          { fetch }
        )
      ).body
    ),
    coins
  )
