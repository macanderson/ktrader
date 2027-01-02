/**
 * The series of underlyings that no code here prices (`PACKAGE_SERIES`): a bot can follow
 * them, for the odds of a package, and nothing that goes over the followed series sees them.
 */
import {
  COINS,
  coinOfTicker,
  PACKAGE_SERIES,
  UPDOWN_SERIES,
} from "@ktrader/kalshi/coins"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { specFrom } from "@ktrader/kalshi/normalize"
import {
  currentWindow,
  parseMarket,
  pauseOf,
  windowsAround,
} from "@ktrader/kalshi/tickers"
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"
import { describe, expect, it } from "vitest"

import { createDesk } from "./live-desk"

const PAIRS = ["EURUSD", "USDJPY", "GBPUSD", "USDCAD", "AUDUSD"]
const NAMES = PAIRS.map((pair) => `KX${pair}15M`)

/** Tuesday 5 January 2027, 10:07 AM in New York. */
const TUESDAY = Date.parse("2027-01-05T15:07:00Z")
/** Saturday 9 January 2027, noon in New York. */
const SATURDAY = Date.parse("2027-01-09T17:00:00Z")

describe("a series whose odds only a package can give", () => {
  it("is every currency pair's, under the id of its chart", () => {
    expect(PACKAGE_SERIES.map(({ series }) => series)).toEqual(NAMES)
    for (const { series, coin } of PACKAGE_SERIES) {
      const chart = UNDERLYING_CHARTS.find(({ seconds }) => seconds === series)
      expect(coin).toMatchObject({
        id: chart?.id,
        source: chart?.source,
        tradingHours: chart?.tradingHours,
        pair: null,
      })
      expect(factsOf(series).class.id).toBe("currencies")
    }
  })

  it("has tickers that are read, and a market that names its underlying", () => {
    const ticker = "KXUSDJPY15M-27JAN051015-15"
    expect(currentWindow(TUESDAY, PACKAGE_SERIES[1])?.ticker).toBe(ticker)
    expect(parseMarket(ticker)?.strike).toEqual({ kind: "updown" })
    const spec = specFrom(
      {
        ticker,
        event_ticker: ticker.slice(0, -3),
        status: "active",
        open_time: "2027-01-05T15:00:00Z",
        close_time: "2027-01-05T15:15:00Z",
        floor_strike: 150.125,
        price_ranges: [],
      },
      { fees: { kind: "quadratic", multiplier: 1 } }
    )
    expect(spec).toMatchObject({ kind: "updown", coin: "USDJPY" })
  })

  it("lists no contract while the price is not made", () => {
    for (const of of PACKAGE_SERIES) {
      expect(windowsAround(SATURDAY, 0, 0, of)).toEqual([])
      expect(pauseOf(SATURDAY, of)?.why).toBe("closed")
    }
  })

  it("is followed by the desk of a bot, which opens nothing before a price has come", () => {
    const opened: string[] = []
    const desk = createDesk({
      openHub: (of) => {
        opened.push(of.series)
        return {
          of,
          start: () => undefined,
          stop: () => undefined,
          on: () => () => undefined,
          snapshot: () => [],
        }
      },
      inputs: {
        learned: {},
        events: [],
        settings: { bankroll: 0, risk: "standard" },
      },
    })
    expect(desk.follow(NAMES)).toEqual([])
    expect(opened.slice(1)).toEqual(NAMES)
    expect(desk.problem("KXUSDJPY15M", TUESDAY)).toContain(
      "opens nothing on US dollar in Japanese yen's contracts"
    )
  })

  it("is open to a bot from a price that is handed over until the next one is late", () => {
    const heard: unknown[] = []
    const desk = createDesk({
      openHub: (of) => ({
        of,
        start: () => undefined,
        stop: () => undefined,
        on: () => () => undefined,
        snapshot: () => [],
      }),
      inputs: {
        learned: {},
        events: [],
        settings: { bankroll: 0, risk: "standard" },
      },
      onIndex: (event) => heard.push(event),
    })
    desk.follow(NAMES)
    const tick = { ts: TUESDAY, value: 150.1, source: "official" } as const
    const price = { type: "index", coin: "USDJPY", tick } as const
    desk.hear(price)
    // Whoever hands it over has it.
    expect(heard).toEqual([])
    for (const [ms, isOpen] of [
      [0, true],
      [59_000, true],
      // The turn after the next minute tries for the last time.
      [64_000, false],
    ] as const)
      expect(desk.problem("KXUSDJPY15M", TUESDAY + ms) === null).toBe(isOpen)
    // Nobody takes it for another pair's.
    expect(desk.problem("KXEURUSD15M", TUESDAY)).toContain(
      "There is no new price of Euro."
    )
    // It is asked for an hour back, and only the newest of that says something about now.
    desk.hear({ ...price, tick: { ...tick, ts: TUESDAY - 120_000 } })
    expect(desk.problem("KXUSDJPY15M", TUESDAY)).not.toBeNull()
  })

  it("is in no list that jobs, pages and datasets go over", () => {
    const followed = [
      ...UPDOWN_SERIES.map(({ series }) => series),
      ...COINS.flatMap(({ id, chart }) => [id, chart]),
    ]
    for (const name of [...PAIRS, ...NAMES]) {
      expect(followed).not.toContain(name)
    }
    for (const name of NAMES) expect(coinOfTicker(name)).toBeNull()
  })
})
