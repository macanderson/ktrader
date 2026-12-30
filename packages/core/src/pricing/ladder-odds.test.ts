import { describe, expect, it } from "vitest"
import type { MarketSpec, Quote } from "../market"
import { WHOLE_CENTS } from "../ticks"
import { ladderOdds, ladderOf, levelsAround, readLadder } from "./ladder-odds"
import type { LadderLevel } from "./ladder-odds"

const NOW = Date.UTC(2026, 11, 28, 19, 50)
/** The hour ends, and with it the 15-minute window that opened at a quarter to. */
const CLOSE = Date.UTC(2026, 11, 28, 20)

/** A level with its best prices in cents. */
const level = (strike: number, bid: number, ask: number): LadderLevel => ({
  strike,
  bid: Math.round(bid * 100),
  ask: Math.round(ask * 100),
})

/** Odds of 60% at 50,000 and of 40% at 50,100. Their log-odds are as far above zero as below. */
const LOWER = level(50_000, 58, 62)
const UPPER = level(50_100, 38, 42)

describe("the odds that a ladder gives a strike", () => {
  it("lie halfway between two levels for a strike halfway between them", () => {
    expect(ladderOdds(50_050, [LOWER, UPPER])).toBeCloseTo(0.5, 12)
  })

  it("lean towards the level that is nearer, on the scale of log-odds", () => {
    // A quarter of the way up: three parts of ln(1.5) and one part of -ln(1.5) leave half of ln(1.5).
    const root = Math.sqrt(1.5)
    expect(ladderOdds(50_025, [LOWER, UPPER])).toBeCloseTo(
      root / (root + 1),
      12
    )
    expect(ladderOdds(50_075, [LOWER, UPPER])).toBeCloseTo(1 / (root + 1), 12)
  })

  it("are those of a level when the strike lies on it", () => {
    expect(ladderOdds(50_100, [LOWER, UPPER])).toBeCloseTo(0.4, 12)
  })

  it("take the level below from strictly below, so a strike on a level never reads that level twice", () => {
    const next = level(50_200, 18, 22)
    expect(levelsAround(50_100, [LOWER, UPPER, next])).toEqual({
      below: LOWER,
      above: UPPER,
    })
  })

  it("go by the two levels around the strike and by no other", () => {
    const far = [level(49_900, 78, 82), level(50_200, 18, 22)]
    expect(ladderOdds(50_050, [...far, UPPER, LOWER])).toBeCloseTo(0.5, 12)
    expect(levelsAround(50_050, [...far, UPPER, LOWER])).toEqual({
      below: LOWER,
      above: UPPER,
    })
  })

  it("fall as the strike rises through a ladder whose odds fall", () => {
    const strikes = [50_001, 50_020, 50_050, 50_080, 50_100]
    const odds = strikes.map((strike) => ladderOdds(strike, [LOWER, UPPER]))
    for (const [index, one] of odds.entries()) {
      expect(one).not.toBeNull()
      expect(one).toBeLessThan(0.6)
      expect(one).toBeGreaterThanOrEqual(0.4 - 1e-12)
      if (index > 0) expect(one).toBeLessThan(odds[index - 1] ?? NaN)
    }
  })

  it("are unknown without a level on each side", () => {
    expect(ladderOdds(49_950, [LOWER, UPPER])).toBeNull()
    expect(ladderOdds(50_150, [LOWER, UPPER])).toBeNull()
    expect(ladderOdds(50_050, [])).toBeNull()
  })

  it("are unknown for a strike that is no number", () => {
    expect(ladderOdds(NaN, [LOWER, UPPER])).toBeNull()
    expect(levelsAround(NaN, [LOWER, UPPER])).toBeNull()
  })

  it("are unknown when one of the two levels has no bid or no ask", () => {
    const noBid = { ...UPPER, bid: null }
    const noAsk = { ...LOWER, ask: null }
    const zeroBid = { ...UPPER, bid: 0 }
    const zeroAsk = { ...LOWER, ask: 0 }
    for (const levels of [
      [LOWER, noBid],
      [noAsk, UPPER],
      [LOWER, zeroBid],
      [zeroAsk, UPPER],
    ])
      expect(ladderOdds(50_050, levels)).toBeNull()
  })

  it("use a level whose prices are less than 6¢ apart, and no wider one", () => {
    expect(ladderOdds(50_050, [level(50_000, 57.5, 62.5), UPPER])).toBeCloseTo(
      0.5,
      12
    )
    expect(ladderOdds(50_050, [level(50_000, 57, 63), UPPER])).toBeNull()
    expect(ladderOdds(50_050, [LOWER, level(50_100, 37, 43.1)])).toBeNull()
  })

  it("do not let a level further away stand in for one that cannot be used", () => {
    const wide = level(50_100, 30, 50)
    const further = level(50_200, 18, 22)
    expect(ladderOdds(50_050, [LOWER, wide, further])).toBeNull()
  })

  it("read a level at the very edge as 0.3% or 99.7%", () => {
    const sure = [level(50_000, 99.8, 99.9), level(50_100, 99.7, 99.9)]
    expect(ladderOdds(50_050, sure)).toBeCloseTo(0.997, 12)
    const never = [level(50_000, 0.1, 0.3), level(50_100, 0.1, 0.2)]
    expect(ladderOdds(50_050, never)).toBeCloseTo(0.003, 12)
  })

  it("stay between 0 and 1, whatever the two levels say", () => {
    const steep = [level(50_000, 99.8, 99.9), level(50_100, 0.1, 0.2)]
    for (const strike of [50_000.01, 50_010, 50_050, 50_090, 50_100]) {
      const odds = ladderOdds(strike, steep) ?? NaN
      expect(odds).toBeGreaterThanOrEqual(0.003 - 1e-12)
      expect(odds).toBeLessThanOrEqual(0.997 + 1e-12)
    }
  })

  it("are the same in whatever order the levels come", () => {
    const levels = [level(49_900, 78, 82), LOWER, UPPER, level(50_200, 18, 22)]
    const first = ladderOdds(50_030, levels)
    expect(ladderOdds(50_030, [...levels].reverse())).toBe(first)
  })
})

function contract(changes: Partial<MarketSpec>): MarketSpec {
  return {
    ticker: "",
    eventTicker: "EVENT",
    seriesTicker: "SERIES",
    kind: "above",
    title: "",
    label: "",
    openTs: CLOSE - 3_600_000,
    closeTs: CLOSE,
    floorStrike: null,
    capStrike: null,
    floorInclusive: false,
    bands: WHOLE_CENTS,
    fees: { kind: "quadratic", multiplier: 1 },
    shard: 0,
    status: "open",
    result: null,
    settledAt: null,
    ...changes,
  }
}

/** "$50,100 or above", which Kalshi stores as above 50,099.99. */
const rung = (strike: number, changes: Partial<MarketSpec> = {}): MarketSpec =>
  contract({
    ticker: `above-${strike}`,
    floorStrike: strike - 0.01,
    ...changes,
  })

/** The 15-minute contract that pays when the hour ends at or above `strike`. */
const lastWindow = (strike: number | null, closeTs = CLOSE): MarketSpec =>
  contract({
    ticker: "window",
    kind: "updown",
    openTs: closeTs - 900_000,
    closeTs,
    floorStrike: strike,
    floorInclusive: true,
  })

const quote = (
  ticker: string,
  bid: number | null,
  ask: number | null,
  ageMs = 0,
  changes: Partial<Quote> = {}
): Quote => ({
  ticker,
  ts: NOW - ageMs,
  bid: bid === null ? null : bid * 100,
  bidQty: 0,
  ask: ask === null ? null : ask * 100,
  askQty: 0,
  last: null,
  ...changes,
})

const quotesOf =
  (quotes: readonly Quote[]) =>
  (ticker: string): Quote | undefined =>
    quotes.find((one) => one.ticker === ticker)

const LADDER = [rung(49_900), rung(50_000), rung(50_100), rung(50_200)]
const QUOTES = [
  quote("above-49900", 78, 82, 100),
  quote("above-50000", 58, 62, 400),
  quote("above-50100", 38, 42, 1_500),
  quote("above-50200", 18, 22, 9_000),
]

describe("the ladder of a 15-minute contract", () => {
  it("is made of the price levels that close with it", () => {
    const nextHour = rung(50_000, {
      ticker: "next-hour",
      closeTs: CLOSE + 3_600_000,
    })
    const bucket = contract({
      ticker: "bucket",
      kind: "range",
      floorStrike: 50_000,
      capStrike: 50_099.99,
      floorInclusive: true,
    })
    const other = lastWindow(50_010)
    expect(
      ladderOf(lastWindow(50_050), [nextHour, ...LADDER, bucket, other])
    ).toEqual(LADDER)
  })

  it("is empty for a window that does not end with the hour", () => {
    expect(ladderOf(lastWindow(50_050, CLOSE - 900_000), LADDER)).toEqual([])
  })

  it("is empty for a contract that is a price level itself", () => {
    expect(ladderOf(rung(50_100), LADDER)).toEqual([])
  })

  it("leaves out a level without a strike, with a cap, or that pays at its strike", () => {
    const odd = [
      rung(50_000, { ticker: "no-strike", floorStrike: null }),
      rung(50_000, { ticker: "capped", capStrike: 50_500 }),
      rung(50_000, { ticker: "at-or-above", floorInclusive: true }),
    ]
    expect(ladderOf(lastWindow(50_050), odd)).toEqual([])
  })
})

describe("what the ladder says about a 15-minute contract right now", () => {
  it("reads the two levels around the strike, as Kalshi stores them", () => {
    // Stored as above 49,999.99 and above 50,099.99, so 50,049.99 lies halfway.
    const reading = readLadder(
      lastWindow(50_049.99),
      LADDER,
      quotesOf(QUOTES),
      NOW
    )
    expect(reading?.odds).toBeCloseTo(0.5, 9)
    expect(reading?.odds).toBeCloseTo(
      ladderOdds(50_049.99, [
        level(49_999.99, 58, 62),
        level(50_099.99, 38, 42),
      ]) ?? NaN,
      12
    )
  })

  it("is as old as the older of the two prices it rests on", () => {
    const reading = readLadder(
      lastWindow(50_050),
      LADDER,
      quotesOf(QUOTES),
      NOW
    )
    expect(reading?.ageMs).toBe(1_500)
  })

  it("counts a price that nothing proves as endlessly old", () => {
    const unproven = QUOTES.map((one) =>
      one.ticker === "above-50000" ? { ...one, provenTs: 0 } : one
    )
    expect(
      readLadder(lastWindow(50_050), LADDER, quotesOf(unproven), NOW)?.ageMs
    ).toBe(Infinity)
  })

  it("takes the level that the strike lies on as the upper one", () => {
    // A window that opened at exactly 50,099.99 would pay from the same price as the level above 50,099.99 does.
    const reading = readLadder(
      lastWindow(50_099.99),
      LADDER,
      quotesOf(QUOTES),
      NOW
    )
    expect(reading?.odds).toBeCloseTo(0.4, 12)
  })

  it("says nothing while the strike is not known", () => {
    expect(
      readLadder(lastWindow(null), LADDER, quotesOf(QUOTES), NOW)
    ).toBeNull()
  })

  it("says nothing for a window that does not end with the hour", () => {
    const earlier = lastWindow(50_050, CLOSE - 900_000)
    expect(readLadder(earlier, LADDER, quotesOf(QUOTES), NOW)).toBeNull()
  })

  it("says nothing when the strike lies outside the ladder", () => {
    expect(
      readLadder(lastWindow(49_800), LADDER, quotesOf(QUOTES), NOW)
    ).toBeNull()
    expect(
      readLadder(lastWindow(50_300), LADDER, quotesOf(QUOTES), NOW)
    ).toBeNull()
  })

  it("says nothing when one of the two levels has no price yet", () => {
    const missing = QUOTES.filter(({ ticker }) => ticker !== "above-50100")
    expect(
      readLadder(lastWindow(50_050), LADDER, quotesOf(missing), NOW)
    ).toBeNull()
  })

  it("says nothing when one of the two levels cannot be used, whatever the others show", () => {
    const empty = QUOTES.map((one) =>
      one.ticker === "above-50100" ? quote(one.ticker, null, 42) : one
    )
    expect(
      readLadder(lastWindow(50_050), LADDER, quotesOf(empty), NOW)
    ).toBeNull()
  })
})
