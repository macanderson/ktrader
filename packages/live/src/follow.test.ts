import { fromNewYork } from "@ktrader/core"
import type { MarketSpec } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { follow, FOLLOWING_NOTHING, withBook } from "./follow"
import type { Following } from "./follow"
import { hourSpecs, windowSpec } from "./testing/specs"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Monday in winter, noon in New York. */
const NOON = Date.UTC(2026, 11, 28, 17)

/** A New York clock time, which has to exist. */
function newYorkTime(day: number, hour: number, minute = 0): number {
  const ts = fromNewYork(2026, 12, day, hour, minute)
  if (ts === null) throw new Error("no such time")
  return ts
}

const strikes = ({ markets }: Following, kind: MarketSpec["kind"]) =>
  markets
    .filter((spec) => spec.kind === kind)
    .map((spec) => spec.floorStrike ?? 0)
const tickers = ({ markets }: Following) => markets.map(({ ticker }) => ticker)

/** Calls `follow` over and over, the way the hub does, each time from the last answer. */
function follower(listed: MarketSpec[]) {
  const specs = new Map(listed.map((spec) => [spec.ticker, spec]))
  let state = FOLLOWING_NOTHING
  return {
    specs,
    at(now: number, price: number | null): Following {
      state = follow(specs.values(), price, now, state)
      return state
    },
  }
}

describe("15-minute contracts", () => {
  const windows = [0, 1, 2, 3].map((i) => windowSpec(NOON + i * 15 * MINUTE))
  const [first, second, third] = windows.map(({ ticker }) => ticker)

  it("follows the one trading and the one after it", () => {
    const hub = follower(windows)
    expect(tickers(hub.at(NOON, null))).toEqual([first, second])
    expect(tickers(hub.at(NOON + 15 * MINUTE - 1, null))).toEqual([
      first,
      second,
    ])
  })

  it("keeps a closed one until its result has been seen", () => {
    const hub = follower(windows)
    const close = NOON + 15 * MINUTE
    hub.at(close - 1, null)
    expect(tickers(hub.at(close, null))).toEqual([first, second, third])
    expect(tickers(hub.at(close + 20 * SECOND, null))).toContain(first)

    const settled = windowSpec(NOON, { result: "yes", status: "determined" })
    hub.specs.set(settled.ticker, settled)
    const shown = hub.at(close + 21 * SECOND, null)
    expect(shown.markets[0]).toBe(settled)
    expect(tickers(hub.at(close + 30 * SECOND, null))).toContain(first)
    expect(tickers(hub.at(close + 31 * SECOND, null))).toEqual([second, third])
    // It is still listed, so it must not come back.
    expect(tickers(hub.at(close + 32 * SECOND, null))).toEqual([second, third])
  })

  it("counts a value between yes and no as a result", () => {
    const hub = follower(windows)
    const closed = NOON + 15 * MINUTE
    const odd = windowSpec(NOON, { payout: 4_000, status: "determined" })
    hub.specs.set(first ?? "", odd)
    expect(tickers(hub.at(closed + 5 * SECOND, null))).toContain(first)
    expect(tickers(hub.at(closed + 15 * SECOND, null))).not.toContain(first)
  })

  it("gives up on a result after three minutes", () => {
    const hub = follower(windows)
    const close = NOON + 15 * MINUTE
    expect(tickers(hub.at(close + 3 * MINUTE - 1, null))).toContain(first)
    expect(tickers(hub.at(close + 3 * MINUTE, null))).toEqual([second, third])
  })

  it("shows a result that arrives at the last moment", () => {
    const hub = follower(windows)
    const late = NOON + 18 * MINUTE - 1
    hub.at(late - SECOND, null)
    hub.specs.set(first ?? "", windowSpec(NOON, { result: "no" }))
    expect(tickers(hub.at(late, null))).toContain(first)
    expect(tickers(hub.at(late + 9 * SECOND, null))).toContain(first)
    expect(tickers(hub.at(late + 10 * SECOND, null))).not.toContain(first)
  })

  it("ignores windows that settled before it started", () => {
    const old = windowSpec(NOON - HOUR, { result: "yes" })
    expect(tickers(follower([old, ...windows]).at(NOON, null))).toEqual([
      first,
      second,
    ])
  })

  it("keeps a paused window", () => {
    const paused = windowSpec(NOON, { status: "paused" })
    expect(tickers(follower([paused]).at(NOON + MINUTE, null))).toEqual([
      paused.ticker,
    ])
  })

  it("asks for the order book of the next one a minute before it opens", () => {
    const books = (now: number) =>
      withBook(follower(windows).at(now, null).markets, now).map(
        ({ ticker }) => ticker
      )
    const close = NOON + 15 * MINUTE
    expect(books(close - MINUTE - 1)).toEqual([first])
    expect(books(close - MINUTE)).toEqual([first, second])
    expect(books(close)).toEqual([second])
  })
})

describe("hourly contracts", () => {
  const thisHour = hourSpecs({ closeTs: NOON + HOUR })
  const nextHour = hourSpecs({ closeTs: NOON + 2 * HOUR })

  it("follows 12 on each side of the nearest", () => {
    const now = follower(thisHour).at(NOON, 50_010)
    const above = strikes(now, "above")
    expect(above).toHaveLength(25)
    expect(above[0]).toBeCloseTo(48_799.99)
    expect(above.at(-1)).toBeCloseTo(51_199.99)
    const ranges = strikes(now, "range")
    expect(ranges).toHaveLength(25)
    expect(ranges[0]).toBe(48_800)
    expect(ranges.at(-1)).toBe(51_200)
  })

  it("waits for a price", () => {
    const hub = follower(thisHour)
    expect(hub.at(NOON, null).markets).toEqual([])
    expect(hub.at(NOON, 50_000).markets).toHaveLength(50)
    // Losing the price later changes nothing.
    expect(hub.at(NOON + MINUTE, null).markets).toHaveLength(50)
  })

  it("moves only after a clear move, and then stays there", () => {
    const hub = follower(thisHour)
    const start = tickers(hub.at(NOON, 50_010))
    for (const price of [50_120, 49_890, 50_310, 49_710])
      expect(tickers(hub.at(NOON + MINUTE, price))).toEqual(start)

    const moved = hub.at(NOON + 2 * MINUTE, 50_410)
    expect(strikes(moved, "above")[0]).toBeCloseTo(49_199.99)
    // Going back and forth over the line that triggered the move does not trigger another.
    for (const price of [50_290, 50_410, 50_310, 50_420])
      expect(tickers(hub.at(NOON + 3 * MINUTE, price))).toEqual(tickers(moved))
  })

  it("adds the next hour in the last ten minutes and lets go of the old one after its results", () => {
    const hub = follower([...thisHour, ...nextHour])
    const closes = (now: number) => {
      const { markets } = hub.at(now, 50_010)
      return [...new Set(markets.map(({ closeTs }) => (closeTs - NOON) / HOUR))]
    }
    expect(closes(NOON + 50 * MINUTE - 1)).toEqual([1])
    expect(closes(NOON + 50 * MINUTE)).toEqual([1, 2])
    expect(closes(NOON + HOUR)).toEqual([1, 2])
    expect(closes(NOON + HOUR + 3 * MINUTE - 1)).toEqual([1, 2])
    expect(closes(NOON + HOUR + 3 * MINUTE)).toEqual([2])
  })

  it("does not move a closed hour, whose followed contracts are waiting for results", () => {
    const hub = follower([...thisHour, ...nextHour])
    const before = strikes(hub.at(NOON + HOUR - 1, 50_010), "above")
    const after = strikes(hub.at(NOON + HOUR + SECOND, 51_000), "above")
    expect(after.slice(0, 25)).toEqual(before.slice(0, 25))
  })

  it("stops at the ends of the ladder", () => {
    const short = hourSpecs({ closeTs: NOON + HOUR, lowest: 50_000, count: 8 })
    expect(follower(short).at(NOON, 49_000).markets).toHaveLength(16)
    expect(follower(short).at(NOON, 90_000).markets).toHaveLength(16)
    expect(strikes(follower(thisHour).at(NOON, 45_000), "above")).toHaveLength(
      13
    )
  })

  it("includes the open-ended ranges only when the price is near them", () => {
    const [range] = hourSpecs({ closeTs: NOON + HOUR, count: 1 }).slice(1)
    if (!range) throw new Error("no range")
    const below = {
      ...range,
      ticker: "KXBTC-26DEC2813-T45000",
      floorStrike: null,
      capStrike: 44_999.99,
    }
    const has = (price: number) =>
      tickers(follower([below, ...thisHour]).at(NOON, price)).includes(
        below.ticker
      )
    expect(has(50_000)).toBe(false)
    expect(has(45_100)).toBe(true)
  })

  it("follows the 5 PM event, which opened long before and has wider steps", () => {
    const five = newYorkTime(28, 17)
    const daily = hourSpecs({
      closeTs: five,
      openTs: newYorkTime(27, 16),
      spacing: 250,
      lowest: 40_000,
      count: 80,
    })
    expect(follower(daily).at(five - 2 * HOUR, 50_010).markets).toEqual([])
    const above = strikes(follower(daily).at(five - HOUR, 50_010), "above")
    expect(above).toHaveLength(25)
    expect(above[0]).toBeCloseTo(46_999.99)
    expect(above.at(-1)).toBeCloseTo(52_999.99)
  })
})

describe("the maintenance gap on Thursday, 3 to 5 AM in New York", () => {
  const three = newYorkTime(31, 3)
  const five = newYorkTime(31, 5)
  const listed = [
    windowSpec(three - 15 * MINUTE),
    windowSpec(five),
    windowSpec(five + 15 * MINUTE),
    // The last hourly event before the gap closes at 1 AM, the first one after it at 6.
    ...hourSpecs({ closeTs: newYorkTime(31, 1) }),
    ...hourSpecs({ closeTs: newYorkTime(31, 6) }),
  ]
  const [, afterGap] = listed.map(({ ticker }) => ticker)

  it("waits for the first window after the gap", () => {
    const hub = follower(listed)
    expect(tickers(hub.at(three - 1, 50_000))).toHaveLength(2)
    expect(tickers(hub.at(three + 4 * MINUTE, 50_000))).toEqual([afterGap])
    expect(tickers(hub.at(five - 11 * MINUTE, 50_000))).toEqual([afterGap])
  })

  it("picks up the first hourly event ten minutes before it opens", () => {
    const hub = follower(listed)
    expect(hub.at(five - 10 * MINUTE, 50_000).markets).toHaveLength(51)
    expect(hub.at(five, 50_000).markets).toHaveLength(52)
  })
})
