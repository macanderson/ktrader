import { describe, expect, it } from "vitest"

import {
  BITCOIN_HOURLY,
  PACKAGE_SERIES,
  TESTED_SERIES,
  UPDOWN_SERIES,
} from "./coins"
import { factsOf, placeOf, SERIES_FACTS } from "./contract-kinds"
import { specFrom } from "./normalize"
import { ASSETS, COINS, KALSHI_SERIES } from "./series-rows"
import { SERIES } from "./tickers"

const kindInApi = (series: string): string =>
  specFrom(
    {
      ticker: `${series}-27JAN051530-30`,
      event_ticker: `${series}-27JAN051530`,
      open_time: "2027-01-05T20:15:00Z",
      close_time: "2027-01-05T20:30:00Z",
      status: "active",
    },
    { fees: { kind: "quadratic", multiplier: 1 } }
  ).kind

describe("what the contracts of a series are", () => {
  it.each([
    ["KXBTC15M-27JAN051530-30", "Crypto", "Bitcoin", "15-minute up or down"],
    ["KXETH15M", "Crypto", "Ethereum", "15-minute up or down"],
    ["KXBTCD-27JAN0515-T50199.99", "Crypto", "Bitcoin", "Hourly levels"],
    ["KXBTC-27JAN0515-B50150", "Crypto", "Bitcoin", "Hourly ranges"],
    ["KXETHD-27JAN0515-T2999.99", "Crypto", "Ethereum", "Hourly levels"],
    ["KXEURUSD15M", "Currencies", "Euro", "15-minute up or down"],
    ["KXEURUSDAH", "Currencies", "Euro", "Hourly levels"],
    ["KXINX15M", "Stock indexes", "S&P 500", "15-minute up or down"],
    ["KXINXU", "Stock indexes", "S&P 500", "Hourly levels"],
    ["KXNDQ15M", "Stock indexes", "Nasdaq-100", "15-minute up or down"],
    ["KXGOLD15M", "Commodities", "Gold", "15-minute up or down"],
    ["KXWTI15M", "Commodities", "US oil", "15-minute up or down"],
    [
      "KX10YRRATE15M",
      "Interest rates",
      "10-year Treasury",
      "15-minute up or down",
    ],
  ])("says it for %s", (ticker, of, asset, kind) => {
    const facts = factsOf(ticker)
    expect([facts.class.name, facts.asset.name, facts.kind.name]).toEqual([
      of,
      asset,
      kind,
    ])
  })

  it("keeps the ticker of a series that is not in the list, in a class of its own", () => {
    expect(factsOf("KXHIGHNY-27JAN05-B53.5")).toEqual({
      series: "KXHIGHNY",
      class: { id: "other", name: "Other" },
      asset: { id: "KXHIGHNY", name: "KXHIGHNY" },
      kind: { id: "other", name: "Other" },
    })
    expect(placeOf("KXHIGHNY")).toBe(SERIES_FACTS.length)
    expect(placeOf("KXBTC15M-27JAN051530-30")).toBe(0)
  })
})

describe("the list", () => {
  it("names every series and every asset once", () => {
    const series = KALSHI_SERIES.map((one) => one.series)
    expect(new Set(series).size).toBe(series.length)
    // Every row of COINS, also one that is not followed yet, which `COINS` of `coins.ts` leaves
    // out: an asset with two rows would have two names and two classes.
    const assets = [...COINS, ...ASSETS].map(({ id }) => id)
    expect(new Set(assets).size).toBe(assets.length)
  })

  it("has every series that is followed, with the kind that the parser gives it", () => {
    for (const series of SERIES) {
      const row = KALSHI_SERIES.find((one) => one.series === series)
      expect(row?.kind, series).toBe(kindInApi(series))
    }
  })

  // What a bot hears, learns from and may be given to trade. A row of another asset must not reach it.
  it("reads the tickers of the coins' contracts and of those for a package, and no others", () => {
    expect(UPDOWN_SERIES.map(({ series }) => series)).toEqual([
      "KXBTC15M",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
      "KXDOGE15M",
      "KXHYPE15M",
      "KXBNB15M",
      "KXZEC15M",
      "KXNEAR15M",
    ])
    expect(TESTED_SERIES.map(({ series }) => series)).toEqual([
      "KXBTC15M",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
    ])
    const followed = new Set<string>([
      ...[...UPDOWN_SERIES, ...PACKAGE_SERIES].map(({ series }) => series),
      ...BITCOIN_HOURLY,
    ])
    expect(new Set(SERIES)).toEqual(followed)
    for (const { series } of KALSHI_SERIES)
      if (!followed.has(series)) expect(kindInApi(series), series).toBe("other")
  })
})
