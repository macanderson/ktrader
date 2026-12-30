import { describe, expect, it } from "vitest"

import type { MarketSpec } from "../market"
import type { RuleMarket } from "../rule"
import { CLOSE, market, OPEN } from "../sim/testing"
import {
  isLadder,
  marketKey,
  nearestStrikes,
  tailsOf,
  tradingWindow,
  windowStrike,
} from "./ladder"

const HOUR = 3_600_000
const OTHERS: RuleMarket[] = ["updown", "above", "range"]

/** "Bitcoin at `strike` or above" at the end of the hour that `CLOSE` ends. */
const rung = (
  strike: number | null,
  changes: Partial<MarketSpec> = {}
): MarketSpec =>
  market({
    ticker: `HOUR-${strike}`,
    eventTicker: "HOUR",
    kind: "above",
    openTs: CLOSE - HOUR,
    closeTs: CLOSE,
    floorStrike: strike,
    floorInclusive: false,
    ...changes,
  })

describe("one hour as one market", () => {
  it("has one name for all strikes, and only for a ladder rule", () => {
    const [low, high] = [rung(50_000), rung(50_100)]
    const ladder = { market: "ladder" } as const
    expect(marketKey(ladder, low)).toBe("HOUR")
    expect(marketKey(ladder, high)).toBe("HOUR")
    for (const one of OTHERS)
      expect(marketKey({ market: one }, high)).toBe("HOUR-50100")
  })

  it("is traded in the last quarter of the hour, and any other market while it is open", () => {
    const spec = rung(50_000)
    expect(tradingWindow({ market: "ladder" }, spec)).toEqual({
      openTs: OPEN,
      closeTs: CLOSE,
    })
    for (const one of OTHERS)
      expect(tradingWindow({ market: one }, spec)).toEqual({
        openTs: CLOSE - HOUR,
        closeTs: CLOSE,
      })
  })

  it("asks for the tails of the window, and no other rule does", () => {
    expect(tailsOf({ market: "ladder" })).toBe("window")
    for (const one of OTHERS) {
      expect(isLadder({ market: one })).toBe(false)
      expect(tailsOf({ market: one })).toBeUndefined()
    }
  })
})

describe("the strike of the 15-minute window that closes with the hour", () => {
  const hour = rung(50_000)
  const strikeIn = (...markets: MarketSpec[]) => windowStrike(hour, markets)

  it("is found among all contracts that are followed", () => {
    expect(
      strikeIn(
        hour,
        market({ openTs: OPEN - 900_000, closeTs: OPEN, floorStrike: 1 }),
        market({ floorStrike: 50_037.5 })
      )
    ).toBe(50_037.5)
  })

  it("is unknown until Kalshi has set it, and without such a window", () => {
    expect(strikeIn(market({ floorStrike: null }))).toBeNull()
    expect(strikeIn(hour)).toBeNull()
  })

  it.each<[string, Partial<MarketSpec>]>([
    ["another coin", { coin: "ETH" }],
    ["another close", { openTs: OPEN + 900_000, closeTs: CLOSE + 900_000 }],
    ["another length", { openTs: OPEN - 1 }],
    ["another kind", { kind: "above" }],
  ])("is not that of a contract with %s", (_, changes) => {
    expect(strikeIn(market(changes))).toBeNull()
  })
})

describe("the strikes that a ladder rule looks at", () => {
  const LADDER = [49_700, 49_800, 49_900, 50_000, 50_100, 50_200, 50_300]
  const near = (strike: number, strikes: (number | null)[] = LADDER) =>
    nearestStrikes(
      strikes.map((one) => ({ floorStrike: one })),
      strike
    ).map(({ floorStrike }) => floorStrike)

  it.each<[string, number, number[]]>([
    ["between two", 50_050, [49_900, 50_000, 50_100, 50_200]],
    // The three closest are 50,000, 50,100 and 49,900. A strike on one side never takes the place of one on the other.
    ["close to one", 50_010, [49_900, 50_000, 50_100, 50_200]],
    ["exactly on one, which then is at or below", 50_000, LADDER.slice(2, 6)],
    ["a hair below one", 49_999.99, [49_800, 49_900, 50_000, 50_100]],
  ])("are two on each side of a window strike %s", (_, strike, expected) => {
    expect(near(strike)).toEqual(expected)
  })

  it("do not depend on the order of the contracts, and come lowest first", () => {
    const mixed = [50_200, 49_900, 50_300, 50_000, 49_700, 50_100, 49_800]
    expect(near(50_050, mixed)).toEqual([49_900, 50_000, 50_100, 50_200])
  })

  it("are fewer near an end of the ladder", () => {
    expect(near(49_750)).toEqual([49_700, 49_800, 49_900])
    expect(near(50_250)).toEqual([50_100, 50_200, 50_300])
  })

  it("are none while the known contracts do not reach past the window's strike", () => {
    expect(near(49_600)).toEqual([])
    // The highest one lies on it, so what is above is not known.
    expect(near(50_300)).toEqual([])
    expect(near(50_000, [])).toEqual([])
  })

  it("leave out a contract without a strike", () => {
    expect(near(50_050, [null, 50_000, 50_100])).toEqual([50_000, 50_100])
  })
})
