import { describe, expect, it } from "vitest"

import { contractUrl, eventUrl, seriesUrl, slugify } from "./links"

describe("contractUrl", () => {
  it.each([
    [
      "KXBTC15M-27JAN051530-30",
      "https://kalshi.com/markets/kxbtc15m/btc-15-min/kxbtc15m-27jan051530?op_market_ticker=KXBTC15M-27JAN051530-30",
    ],
    [
      "KXETH15M-27JAN051530-30",
      "https://kalshi.com/markets/kxeth15m/eth-15-min/kxeth15m-27jan051530?op_market_ticker=KXETH15M-27JAN051530-30",
    ],
    [
      "KXSOL15M-27JAN051530-30",
      "https://kalshi.com/markets/kxsol15m/sol-15-min/kxsol15m-27jan051530?op_market_ticker=KXSOL15M-27JAN051530-30",
    ],
    [
      "KXXRP15M-27JAN051530-30",
      "https://kalshi.com/markets/kxxrp15m/xrp-15-min/kxxrp15m-27jan051530?op_market_ticker=KXXRP15M-27JAN051530-30",
    ],
    [
      "KXBTCD-27JAN0515-T50199.99",
      "https://kalshi.com/markets/kxbtcd/bitcoin-price-abovebelow/kxbtcd-27jan0515?op_market_ticker=KXBTCD-27JAN0515-T50199.99",
    ],
    [
      "KXBTC-27JAN0515-B50150",
      "https://kalshi.com/markets/kxbtc/bitcoin-range/kxbtc-27jan0515?op_market_ticker=KXBTC-27JAN0515-B50150",
    ],
  ])("points at the exact contract of %s", (ticker, url) => {
    expect(contractUrl({ ticker })).toBe(url)
  })

  it("follows Kalshi when a series is renamed", () => {
    expect(
      contractUrl({ ticker: "KXBTC15M-27JAN051530-30" }, "Bitcoin: up/down?")
    ).toContain("/kxbtc15m/bitcoin-updown/kxbtc15m-27jan051530?")
  })

  it("prefers the API's own event and series over reading the ticker", () => {
    const target = {
      ticker: "ODD-TICKER-X-1",
      eventTicker: "ODD-TICKER",
      seriesTicker: "KXODD",
    }
    expect(contractUrl(target, "Odd one")).toBe(
      "https://kalshi.com/markets/kxodd/odd-one/odd-ticker?op_market_ticker=ODD-TICKER-X-1"
    )
  })

  it("goes through Kalshi's ticker lookup when the series title is unknown", () => {
    expect(contractUrl({ ticker: "KXHIGHNY-27JAN05-B53.5" })).toBe(
      "https://kalshi.com/markets_by_ticker/kxhighny-27jan05-b53.5"
    )
  })

  it("keeps a strange ticker inside its own part of the address", () => {
    const url = new URL(contractUrl({ ticker: "A/../B?x=1#y-1" }))
    expect(url.origin).toBe("https://kalshi.com")
    expect(url.pathname).toMatch(/^\/markets_by_ticker\/[^/]+$/)
    expect(url.search).toBe("")

    const picked = new URL(contractUrl({ ticker: "A&b=1#c" }, "Odd one"))
    expect(picked.pathname).toBe("/markets/a%26b%3D1%23c/odd-one/a%26b%3D1%23c")
    expect([...picked.searchParams]).toEqual([["op_market_ticker", "A&b=1#c"]])
    expect(picked.hash).toBe("")
  })
})

describe("the pages around a contract", () => {
  it("links to the event and the series", () => {
    expect(eventUrl({ ticker: "KXBTC-27JAN0515-B50150" })).toBe(
      "https://kalshi.com/markets/kxbtc/bitcoin-range/kxbtc-27jan0515"
    )
    expect(eventUrl({ ticker: "KXHIGHNY-27JAN05-B53.5" })).toBeNull()
    expect(seriesUrl("KXBTCD")).toBe("https://kalshi.com/markets/kxbtcd")
  })

  it("drops punctuation instead of turning it into a hyphen", () => {
    expect(slugify("Bitcoin price Above/below")).toBe(
      "bitcoin-price-abovebelow"
    )
    expect(slugify("  How low will Bitcoin fall this year? ")).toBe(
      "how-low-will-bitcoin-fall-this-year"
    )
  })
})
