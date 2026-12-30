/**
 * A new coin, a series of another length and a series of another asset are one row
 * each, and no code changes. Here rows are added that are not in the list: Bitcoin's
 * five-minute series, a made-up coin whose index only its own 15-minute events
 * draw, and a made-up metal with daily ranges.
 */
import { describe, expect, it, vi } from "vitest"

import { chartPlanOf, chartsFor } from "./chart"
import { coinOf, coinOfTicker, UPDOWN_SERIES, upDownOf } from "./coins"
import { isChosen, optionsAmong } from "./contract-choice"
import { factsOf } from "./contract-kinds"
import { contractUrl } from "./links"
import { specFrom } from "./normalize"
import type * as Rows from "./series-rows"
import {
  currentWindow,
  formatMarket,
  nextWindow,
  parseMarket,
  windowsAround,
} from "./tickers"

vi.mock("./series-rows", async (original) => {
  const rows = await original<typeof Rows>()
  return {
    ...rows,
    COINS: [
      ...rows.COINS,
      {
        id: "ABC",
        name: "Abc coin",
        index: "ABCUSD_RTI",
        indexDecimals: 4,
        decimals: 4,
        chart: "KXABC15M",
      },
    ],
    ASSETS: [...rows.ASSETS, { id: "TIN", name: "Tin", class: "commodities" }],
    KALSHI_SERIES: [
      ...rows.KALSHI_SERIES,
      {
        ...{ series: "KXBTC5M", asset: "BTC", kind: "updown" },
        ...{ minutes: 5, title: "BTC 5 min" },
      },
      {
        ...{ series: "KXABC15M", asset: "ABC", kind: "updown" },
        ...{ minutes: 15, title: "Abc 15min" },
      },
      {
        ...{ series: "KXTIN", asset: "TIN", kind: "range" },
        ...{ minutes: 1440, title: "Tin price range" },
      },
    ],
  }
})

const at = (iso: string): number => Date.parse(iso)
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const need = (series: string) => {
  const found = upDownOf(series)
  if (!found) throw new Error(`${series} is not in the list`)
  return found
}

describe("a row for a series of five minutes", () => {
  it("gives it a dataset of its own beside the coin's 15-minute one", () => {
    expect(need("KXBTC5M")).toMatchObject({ minutes: 5, dataset: "btc-5m" })
    expect(need("KXBTC5M").coin).toBe(need("KXBTC15M").coin)
    expect(UPDOWN_SERIES.map(({ dataset }) => dataset)).toContain("btc-15m")
  })

  it("reads and writes its tickers, which close on every fifth minute", () => {
    const market = parseMarket("KXBTC5M-27JAN051510-10")
    expect(market).toMatchObject({
      series: "KXBTC5M",
      eventTicker: "KXBTC5M-27JAN051510",
      closeTs: at("2027-01-05T20:10:00Z"),
      strike: { kind: "updown" },
    })
    expect(market && formatMarket(market)).toBe("KXBTC5M-27JAN051510-10")
    expect(parseMarket("KXBTC5M-27JAN051512-12")).toBeNull()
    expect(parseMarket("KXBTC5M-27JAN051510-15")).toBeNull()
    // The coin's 15-minute contracts keep their own steps.
    expect(parseMarket("KXBTC15M-27JAN051510-10")).toBeNull()
  })

  it("has a contract every five minutes", () => {
    const five = need("KXBTC5M")
    const change = at("2027-01-05T20:10:00Z")
    expect(currentWindow(change - 1, five)).toEqual({
      ticker: "KXBTC5M-27JAN051510-10",
      eventTicker: "KXBTC5M-27JAN051510",
      openTs: change - 5 * MINUTE,
      closeTs: change,
    })
    expect(nextWindow(change - 1, five).openTs).toBe(change)
    expect(
      windowsAround(change, 30_000, 30_000, five).map(({ ticker }) => ticker)
    ).toEqual(["KXBTC5M-27JAN051510-10", "KXBTC5M-27JAN051515-15"])
  })

  it("is an up-or-down contract to the parser, with a link made from its title", () => {
    const market = {
      ticker: "KXBTC5M-27JAN051510-10",
      event_ticker: "KXBTC5M-27JAN051510",
      open_time: "2027-01-05T20:05:00Z",
      close_time: "2027-01-05T20:10:00Z",
      status: "active",
      floor_strike: 61_234.5,
    }
    const fees = { kind: "quadratic", multiplier: 1 } as const
    expect(specFrom(market, { fees })).toMatchObject({
      kind: "updown",
      label: "Up",
    })
    expect(contractUrl({ ticker: market.ticker })).toBe(
      "https://kalshi.com/markets/kxbtc5m/btc-5-min/kxbtc5m-27jan051510?op_market_ticker=KXBTC5M-27JAN051510-10"
    )
  })
})

describe("a row for another coin", () => {
  it("is followed with its own index, decimals and title", () => {
    expect(coinOf("ABC")).toMatchObject({ index: "ABCUSD_RTI", decimals: 4 })
    // A row without a mark is a series that no rule was tested on.
    expect(need("KXABC15M")).toMatchObject({
      dataset: "abc-15m",
      tested: false,
    })
    expect(parseMarket("KXABC15M-27JAN051530-30")?.closeTs).toBe(
      at("2027-01-05T20:30:00Z")
    )
    // A title need not follow the others, so a link is made from the title and never from the symbol.
    expect(contractUrl({ ticker: "KXABC15M-27JAN051530-30" })).toContain(
      "/kxabc15m/abc-15min/kxabc15m-27jan051530?"
    )
    expect(contractUrl({ ticker: "KXZEC15M-27JAN051530-30" })).toContain(
      "/kxzec15m/zcash-15min/kxzec15m-27jan051530?"
    )
  })

  it("takes the decimals of its results from the coin's row", () => {
    const market = {
      ticker: "KXABC15M-27JAN051530-30",
      event_ticker: "KXABC15M-27JAN051530",
      open_time: "2027-01-05T20:15:00Z",
      close_time: "2027-01-05T20:30:00Z",
      status: "active",
      floor_strike: 512.3456,
      yes_sub_title: "Target Price: $512.3456",
    }
    const fees = { kind: "quadratic", multiplier: 1 } as const
    expect(specFrom(market, { fees })).toMatchObject({
      floorStrike: 512.3456,
      decimals: 4,
    })
  })

  it("finds the charts of its index on its own 15-minute events, an hour on each", () => {
    const added = coinOf("ABC")
    if (!added) throw new Error("ABC is not in the list")
    const plan = chartPlanOf(added)
    expect(plan).toEqual({ span: HOUR, step: 15 * MINUTE })
    const now = at("2027-01-05T20:20:00Z")
    const [open = 0, ...closed] = chartsFor(now, 6, plan)
    // The contract that is trading, then every full hour before it.
    expect(open).toBe(at("2027-01-05T20:30:00Z"))
    expect(closed[0]).toBe(at("2027-01-05T20:00:00Z"))
    let from = open - HOUR
    for (const closeTs of closed) {
      expect(closeTs).toBeGreaterThanOrEqual(from)
      from = closeTs - HOUR
    }
    expect(from).toBeLessThanOrEqual(now - 6 * HOUR)
    // A coin with an hourly series reads three hours from each of its events.
    const bitcoin = coinOf("BTC")
    expect(bitcoin && chartPlanOf(bitcoin)).toEqual({
      span: 3 * HOUR,
      step: HOUR,
    })
  })
})

describe("a row for a kind of contract of another asset", () => {
  it("has its class, asset and kind, and can be chosen by each", () => {
    expect(factsOf("KXTIN-27JAN0517-B31500")).toEqual({
      series: "KXTIN",
      class: { id: "commodities", name: "Commodities" },
      asset: { id: "TIN", name: "Tin" },
      kind: { id: "range-1440", name: "Daily ranges" },
    })
    const choice = { class: ["commodities"], asset: [], kind: ["range-1440"] }
    expect(isChosen(choice, "KXTIN-27JAN0517-B31500")).toBe(true)
    expect(isChosen(choice, "KXGOLD15M-27JAN051530-30")).toBe(false)
    expect(
      optionsAmong(["KXBTC15M", "KXTIN"], choice).asset.map(({ name }) => name)
    ).toEqual(["Tin"])
    expect(contractUrl({ ticker: "KXTIN-27JAN0517-B31500" })).toContain(
      "/kxtin/tin-price-range/kxtin-27jan0517?"
    )
  })

  it("is named and no more: nobody hears it, and it is no contract that a rule trades", () => {
    expect(upDownOf("KXTIN")).toBeNull()
    expect(coinOfTicker("KXTIN-27JAN0517-B31500")).toBeNull()
    expect(parseMarket("KXTIN-27JAN0517-B31500")).toBeNull()
  })
})
