import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import {
  fairValue,
  HOURLY_TAILS,
  type Payoff,
  WINDOW_TAILS,
} from "./fair-value"
import type { AverageForecast } from "./settlement"
import {
  chancesOf,
  type SettlementCurve,
  settlementCurve,
} from "./settlement-curve"

const CLOSE = Date.UTC(2026, 11, 28, 20)

const ending = (mean: number, sd: number): AverageForecast => ({
  ...{ ts: CLOSE - 60_000, closeTs: CLOSE, mean, sd },
})
const contract = (over: Partial<Payoff>): Payoff => ({
  ...{ ticker: "TEST", kind: "updown", closeTs: CLOSE, decimals: 2 },
  ...{ floorStrike: null, capStrike: null, floorInclusive: true },
  ...over,
})
const curveOf = (mean: number, sd: number, tails: number): SettlementCurve => {
  const curve = settlementCurve(ending(mean, sd), tails)
  if (!curve) throw new Error("no curve")
  return curve
}
const chances = (curve: SettlementCurve, one: Payoff) => {
  const found = chancesOf(curve, one)
  if (!found) throw new Error(`no chances for ${JSON.stringify(one)}`)
  return found
}

/** What closes together: a 15-minute contract, levels of the hour, one of them on the window's own strike, and every range between them. */
function closingTogether(random: ReturnType<typeof createRandom>) {
  const decimals = 2 + Math.floor(random.uniform() * 6)
  const step = 10 ** -decimals
  // From a coin of a cent to one of a hundred thousand dollars, as far as its price has digits enough to be rounded.
  const mean = 10 ** (2 - decimals + random.uniform() * 5)
  const sd =
    random.uniform() < 0.05 ? 0 : mean * 10 ** (-5 + 4 * random.uniform())
  const curve = curveOf(mean, sd, 2.1 + 30 * random.uniform() ** 2)
  // In the smallest steps of a result, sometimes only one step apart.
  const width =
    random.uniform() < 0.2
      ? 1
      : 1 + Math.floor((random.uniform() * 2 * (sd + mean * 1e-4)) / step)
  const middle = Math.round((mean + sd * 2 * random.normal()) / step)
  const strikes = [-1, 0, 1]
    .map((at) => middle + at * width)
    .filter((at) => at * step > mean / 3 && at * step < mean * 3)
  const dollars = (steps: number): number =>
    Number((steps * step).toFixed(decimals))
  return {
    curve,
    windows: strikes.map((at) =>
      contract({ decimals, floorStrike: dollars(at) })
    ),
    // Kalshi writes "50,100 or above" as above 50,099.99.
    levels: strikes.map((at) =>
      contract({
        ...{ decimals, kind: "above", floorStrike: dollars(at - 1) },
        floorInclusive: false,
      })
    ),
    ranges: [...strikes, Infinity].map((to, at) => {
      const from = at === 0 ? undefined : strikes[at - 1]
      return contract({
        ...{ decimals, kind: "range" },
        floorStrike: from === undefined ? null : dollars(from),
        capStrike: to === Infinity ? null : dollars(to - 1),
      })
    }),
  }
}

describe("one curve for everything that closes together", () => {
  it("never contradicts itself in 100,000 drawn cases, across the 15-minute contract and the hour too", () => {
    const random = createRandom(421)
    // Counted and not expected one by one: a million calls of `expect` take half a minute.
    const wrong = {
      ...{ sides: 0, order: 0, ranges: 0, windowAndHour: 0, bounds: 0 },
    }
    let cases = 0
    while (cases < 100_000) {
      const { curve, windows, levels, ranges } = closingTogether(random)
      if (levels.length === 0) continue
      cases++
      const [ofWindows, ofLevels, ofRanges] = [windows, levels, ranges].map(
        (specs) => specs.map((one) => chances(curve, one))
      )
      if (!ofWindows || !ofLevels || !ofRanges) continue
      const all = [...ofWindows, ...ofLevels, ...ofRanges]
      if (all.some(({ yes, no }) => yes + no !== 1)) wrong.sides++
      if (all.some(({ yes, no }) => !(yes >= 0 && no >= 0))) wrong.bounds++
      if (ofLevels.some(({ yes }, at) => yes > (ofLevels[at - 1]?.yes ?? 1)))
        wrong.order++
      if (ofRanges.reduce((sum, { yes }) => sum + yes, 0) !== 1) wrong.ranges++
      // A range pays what lies between two levels.
      if (
        ofRanges.some(
          ({ yes }, at) =>
            yes !==
            (at === 0 ? 1 : (ofLevels[at - 1]?.yes ?? NaN)) -
              (ofLevels[at]?.yes ?? 0)
        )
      )
        wrong.ranges++
      if (ofWindows.some(({ yes }, at) => yes !== ofLevels[at]?.yes))
        wrong.windowAndHour++
    }
    expect(wrong).toEqual({
      ...{ sides: 0, order: 0, ranges: 0, windowAndHour: 0, bounds: 0 },
    })
  }, 60_000)

  it("mends what today's two kinds of tails do: the same question with two answers", () => {
    const window = contract({ floorStrike: 50_000 })
    const level = contract({
      ...{ kind: "above", floorStrike: 49_999.99, floorInclusive: false },
    })
    const forecast = ending(50_070, 100)
    const [asWindow, asLevel] = [window, level].map(
      (one) => fairValue(one, forecast)?.yes ?? NaN
    )
    expect(Math.abs((asWindow ?? 0) - (asLevel ?? 0))).toBeGreaterThan(0.01)
    const curve = curveOf(50_070, 100, 6)
    expect(chances(curve, window)).toEqual(chances(curve, level))
  })

  it("says what `fairValue` says when it has the tails of that kind", () => {
    const random = createRandom(7)
    for (let n = 0; n < 2_000; n++) {
      const { curve, windows, levels, ranges } = closingTogether(random)
      for (const [tails, specs] of [
        [WINDOW_TAILS, windows],
        [HOURLY_TAILS, [...levels, ...ranges]],
      ] as const)
        for (const one of specs)
          expect(
            Math.abs(
              chances({ ...curve, tails }, one).yes -
                (fairValue(one, curve)?.yes ?? NaN)
            )
          ).toBeLessThanOrEqual(2 ** -40)
    }
  })

  it("has the odds of a known average: all or nothing", () => {
    const curve = curveOf(50_000, 0, 5)
    expect(chances(curve, contract({ floorStrike: 50_000 })).yes).toBe(1)
    expect(chances(curve, contract({ floorStrike: 50_000.01 })).yes).toBe(0)
  })
})

describe("what gets no odds", () => {
  it.each([
    ["an average of nothing", ending(0, 10), 5],
    ["an average that is no number", ending(NaN, 10), 5],
    ["an average without an end", ending(Infinity, 10), 5],
    ["a width below zero", ending(50_000, -1), 5],
    ["a width that is no number", ending(50_000, NaN), 5],
    ["tails so fat that they have no width", ending(50_000, 10), 2],
  ])("is a forecast with %s", (_, forecast, tails) => {
    expect(settlementCurve(forecast, tails)).toBeNull()
  })

  it.each([
    ["without a strike", contract({})],
    ["of another kind", contract({ kind: "other", floorStrike: 50_000 })],
    ["with a strike that cannot be right", contract({ floorStrike: 5 })],
    [
      "that closes at another time",
      contract({ floorStrike: 50_000, closeTs: CLOSE + 900_000 }),
    ],
  ])("is a contract %s, as for `fairValue`", (_, one) => {
    expect(chancesOf(curveOf(50_000, 100, 5), one)).toBeNull()
    expect(fairValue(one, ending(50_000, 100))).toBeNull()
  })
})
