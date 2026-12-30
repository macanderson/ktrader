import { describe, expect, it } from "vitest"
import type { MarketSpec } from "../market"
import { studentCdf } from "../math/student"
import { WHOLE_CENTS } from "../ticks"
import { deviationsAbove, fairValue, payingRange } from "./fair-value"
import type { AverageForecast } from "./settlement"
import golden from "./volatility-golden.json"

const CLOSE = Date.UTC(2026, 11, 28, 20)

const contract = (changes: Partial<MarketSpec>): MarketSpec => ({
  ticker: "TEST",
  eventTicker: "TEST",
  seriesTicker: "TEST",
  kind: "updown",
  title: "",
  label: "",
  openTs: CLOSE - 900_000,
  closeTs: CLOSE,
  floorStrike: null,
  capStrike: null,
  floorInclusive: true,
  bands: WHOLE_CENTS,
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 0,
  status: "open",
  result: null,
  settledAt: null,
  ...changes,
})
const window = contract({ floorStrike: 50_000 })
// "$50,100 or above", the way Kalshi stores it.
const above = contract({
  kind: "above",
  floorStrike: 50_099.99,
  floorInclusive: false,
})
const range = contract({
  kind: "range",
  floorStrike: 50_000,
  capStrike: 50_099.99,
})

const ending = (mean: number, sd: number): AverageForecast => ({
  ts: CLOSE - 60_000,
  closeTs: CLOSE,
  mean,
  sd,
})
const odds = (spec: MarketSpec, mean: number, sd: number): number =>
  fairValue(spec, ending(mean, sd))?.yes ?? NaN

describe("fairValue against the study", () => {
  const cases = golden.flatMap(({ name, closes, cases }) =>
    cases.map((c) => ({ ...c, name, close: closes[c.minute] ?? 0 }))
  )

  it("turns the same variance into the same odds", () => {
    for (const { close, variance, strike, odds } of cases) {
      const average = { mean: close, sd: close * Math.sqrt(variance) }
      const z = deviationsAbove(strike, average)
      expect(Math.abs(studentCdf(z, 8) / odds[8] - 1)).toBeLessThan(1e-9)
      expect(Math.abs(studentCdf(z, 5) / odds[5] - 1)).toBeLessThan(1e-9)
    }
    expect(cases.length).toBeGreaterThan(50)
  })

  it("differs only by the half cent that rounding is worth", () => {
    for (const { close, variance, strike, odds: study } of cases) {
      const sd = close * Math.sqrt(variance)
      const halfCent = 0.0051 / sd / 2
      expect(
        Math.abs(odds({ ...window, floorStrike: strike }, close, sd) - study[8])
      ).toBeLessThan(halfCent)
      expect(
        Math.abs(odds({ ...above, floorStrike: strike }, close, sd) - study[5])
      ).toBeLessThan(halfCent)
    }
  })
})

describe("the results that pay", () => {
  it("covers every kind of strike Kalshi uses", () => {
    expect(payingRange(window)).toEqual({ from: 5_000_000, to: Infinity })
    expect(payingRange(above)).toEqual({ from: 5_010_000, to: Infinity })
    expect(payingRange(range)).toEqual({ from: 5_000_000, to: 5_010_000 })
    const lowest = { ...range, floorStrike: null, capStrike: 39_199.99 }
    expect(payingRange(lowest)).toEqual({ from: -Infinity, to: 3_920_000 })
    const highest = {
      ...range,
      floorStrike: 57_799.99,
      floorInclusive: false,
      capStrike: null,
    }
    expect(payingRange(highest)).toEqual({ from: 5_780_000, to: Infinity })
  })

  it("has none without a strike, for other markets and for nonsense", () => {
    expect(payingRange(contract({}))).toBeNull()
    expect(payingRange({ ...above, kind: "other" })).toBeNull()
    expect(payingRange({ ...range, capStrike: 49_000 })).toBeNull()
    expect(payingRange({ ...above, floorStrike: NaN })).toBeNull()
  })

  it.each([
    ["the opening price itself is up", window, 50_000, 1],
    ["a cent below it is down", window, 49_999.99, 0],
    ["the average is rounded to cents first", window, 49_999.996, 1],
    ["and not always up", window, 49_999.994, 0],
    ["landing on an hourly strike is not above it", above, 50_099.99, 0],
    ["a cent more is", above, 50_100, 1],
    ["a range pays on its lower edge", range, 50_000, 1],
    ["and on its upper edge", range, 50_099.99, 1],
    ["but not a cent further", range, 50_100, 0],
    ["or a cent short", range, 49_999.99, 0],
  ] as const)("once the average is known: %s", (_, spec, average, yes) => {
    expect(odds(spec, average, 0)).toBe(yes)
  })
})

describe("fairValue", () => {
  it("is even at the strike and rises with the price", () => {
    expect(odds(window, 50_000, 40)).toBeCloseTo(0.5, 3)
    expect(odds(window, 50_040, 40)).toBeCloseTo(studentCdf(1, 8), 3)
    expect(odds(window, 49_960, 40)).toBeCloseTo(studentCdf(-1, 8), 3)
    // Fatter tails on the hourly strikes: more often close to the middle, and more often far out.
    expect(odds(above, 50_300, 40)).toBeLessThan(
      odds({ ...above, kind: "updown" }, 50_300, 40)
    )
  })

  it("gives an hourly level the odds of a 15-minute window with the same strike when it is asked for that one's tails", () => {
    // Pays from 50,100.00 on, like "$50,100 or above".
    const same = contract({ floorStrike: 50_100 })
    const { yes: level = NaN } = fairValue(above, ending(50_220, 40), "window")!
    expect(level).toBeCloseTo(odds(same, 50_220, 40), 12)
    // Three standard deviations away, that is a surer thing than with the tails of an hourly level.
    expect(level).toBeGreaterThan(odds(above, 50_220, 40))
    // A window has these tails already.
    expect(fairValue(window, ending(50_120, 40), "window")).toEqual(
      fairValue(window, ending(50_120, 40))
    )
  })

  it("gives a range what lies between its two edges", () => {
    const upper = odds(above, 50_050, 80)
    const lower = odds({ ...above, floorStrike: 49_999.99 }, 50_050, 80)
    expect(odds(range, 50_050, 80)).toBeCloseTo(lower - upper, 12)
  })

  it("gives the lowest range everything below its cap", () => {
    const lowest = contract({ kind: "range", capStrike: 50_099.99 })
    expect(odds(lowest, 50_020, 80)).toBeCloseTo(
      1 - odds(above, 50_020, 80),
      12
    )
    expect(odds(lowest, 50_020, 80)).toBeGreaterThan(0.5)
  })

  it("rounds a known average to cents, halves up", () => {
    expect(odds(window, 49_999.995, 0)).toBe(1)
    expect(odds(window, 49_999.994, 0)).toBe(0)
    // Adding up 60 prices leaves tiny errors, which must not decide a tie.
    for (let cents = 5_000_000; cents < 5_000_200; cents++) {
      const spec = { ...window, floorStrike: (cents + 1) / 100 }
      let sum = 0
      for (let i = 0; i < 60; i++) sum += (cents + (i % 2)) / 100
      expect(odds(spec, sum / 60, 0)).toBe(1)
      expect(odds(spec, (sum - 0.01) / 60, 0)).toBe(0)
    }
  })

  it("reports the average, its spread and the distance in standard deviations", () => {
    const forecast = ending(50_050, 25)
    expect(fairValue(window, forecast)).toMatchObject({
      ticker: "TEST",
      ts: CLOSE - 60_000,
      expected: 50_050,
      sd: 25,
    })
    expect(fairValue(window, forecast)?.z).toBeCloseTo(2, 2)
    expect(fairValue(above, forecast)?.z).toBeCloseTo(-2, 2)
    // Inside a range the nearer edge counts. Outside it the distance is negative.
    expect(fairValue(range, ending(50_080, 25))?.z).toBeCloseTo(0.8, 2)
    expect(fairValue(range, ending(50_150, 25))?.z).toBeCloseTo(-2, 2)
  })

  it("stays a plain number when the result is certain", () => {
    expect(fairValue(window, ending(50_001, 0))?.z).toBe(100)
    expect(fairValue(above, ending(50_001, 0))?.z).toBe(-100)
  })

  it("has no answer when the forecast is broken", () => {
    expect(fairValue(window, ending(NaN, 80))).toBeNull()
    expect(fairValue(window, ending(50_000, NaN))).toBeNull()
    expect(fairValue(window, ending(50_000, -80))).toBeNull()
    expect(fairValue(window, ending(0, 80))).toBeNull()
  })

  it("has no answer for a strike that cannot be right", () => {
    // Kalshi has sent strikes that were 10,000 times too low. YES would look certain.
    const forecast = ending(50_000, 40)
    for (const strike of [5.0123, 5_012.3, 501_230]) {
      expect(fairValue({ ...window, floorStrike: strike }, forecast)).toBeNull()
    }
    expect(fairValue({ ...range, capStrike: 5.0123 }, forecast)).toBeNull()
    // Some real strikes are half the price, others one and a half times.
    const at = (floorStrike: number) =>
      odds({ ...above, floorStrike }, 50_000, 40)
    expect(at(24_999.99)).toBeGreaterThan(0.999)
    expect(at(76_999.99)).toBeLessThan(0.001)
  })

  it("has no answer for a contract that closes at another time", () => {
    const later = { ...above, closeTs: CLOSE + 3_600_000 }
    expect(fairValue(later, ending(50_000, 40))).toBeNull()
    expect(fairValue(contract({}), ending(50_000, 40))).toBeNull()
  })
})

describe("coins that cost little", () => {
  // Kalshi rounds the average of these to hundredths of a cent.
  const cheap = contract({ floorStrike: 0.7514, decimals: 4 })
  const level = contract({
    kind: "above",
    floorStrike: 0.7499,
    floorInclusive: false,
    decimals: 4,
  })

  it("keeps every decimal that the exchange pays by", () => {
    expect(payingRange(cheap)).toEqual({ from: 7_514, to: Infinity })
    expect(payingRange(level)).toEqual({ from: 7_500, to: Infinity })
  })

  it("gives even odds at the strike and not at the next whole cent", () => {
    // A usual move in 15 minutes is a fifth of a cent.
    expect(odds(cheap, 0.7514, 0.002)).toBeCloseTo(0.5, 1)
    expect(odds(cheap, 0.7494, 0.002)).toBeLessThan(0.2)
    expect(odds(cheap, 0.7534, 0.002)).toBeGreaterThan(0.8)
  })

  it.each([
    ["the opening price itself is up", cheap, 0.7514, 1],
    ["the next lower price is down", cheap, 0.7513, 0],
    ["the average is rounded first", cheap, 0.75136, 1],
    ["and not always up", cheap, 0.75134, 0],
    ["landing on a level is not above it", level, 0.7499, 0],
    ["the next price is", level, 0.75, 1],
  ] as const)("once the average is known: %s", (_, spec, average, yes) => {
    expect(odds(spec, average, 0)).toBe(yes)
  })
})
