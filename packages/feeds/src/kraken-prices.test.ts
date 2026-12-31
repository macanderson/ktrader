import { describe, expect, it } from "vitest"

import { loadKrakenPrices, parseKrakenPrices } from "./kraken-prices"

const pair = (ask: string, bid: string) => ({
  a: [ask, "1", "1.000"],
  b: [bid, "1", "1.000"],
})

describe("prices from Kraken", () => {
  it("finds each coin under Kraken's own name for it", async () => {
    const asked: string[] = []
    const prices = await loadKrakenPrices(["BTC", "ETH", "SOL"], (url) => {
      asked.push(url)
      return Promise.resolve(
        Response.json({
          error: [],
          result: {
            XXBTZUSD: pair("50001", "49999"),
            XETHZUSD: pair("1500.2", "1500"),
            SOLUSD: pair("61.01", "61"),
          },
        })
      )
    })
    expect(asked).toEqual([
      "https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD",
    ])
    expect(prices.get("BTC")).toBe(50_000)
    expect(prices.get("ETH")).toBeCloseTo(1500.1)
    expect(prices.get("SOL")).toBeCloseTo(61.005)
  })

  it("leaves out what is missing or no price", () => {
    expect(parseKrakenPrices({ error: ["EService"] }, ["BTC"]).size).toBe(0)
    const answer = { result: { SOLUSD: { a: [], b: ["x"] } } }
    expect(parseKrakenPrices(answer, ["SOL", "XRP"]).size).toBe(0)
  })
})
