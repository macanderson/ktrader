/** The nightly numbers of a price that closes for nights and weekends: they are learned from its trading minutes alone. */
import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import { CLOSES_AT_NIGHT } from "../testing/trading-hours"
import { isTradingMinute } from "../trading-hours"
import {
  DAYS_BEHIND_A_NIGHT,
  learnNights,
  modelOn,
  type MinuteMoves,
} from "./nightly"
import { createVolatility, returnVariance } from "./volatility"
import { BITCOIN_MODEL } from "./volatility-coins"

const MINUTE = 60_000
const DAY = 1_440 * MINUTE
/** A Saturday. The clocks in New York go forward on the day after it. */
const FIRST = Date.UTC(2027, 2, 13)
/** The Tuesday after that, 00:00 UTC: Monday's trading is over. */
const LAST = FIRST + 3 * DAY
const START = FIRST - DAYS_BEHIND_A_NIGHT * DAY
/** The usual squared move of a trading minute. In the first hour of a winter day it is four times as large. */
const USUAL = 4e-8

/** What a minute that does not count holds: `closed` in a closed one, `opening` in the first of a morning. */
function moves(closed: number, opening: number): MinuteMoves {
  const random = createRandom(11)
  const moved = Array.from({ length: (LAST - START) / MINUTE }, (_, i) => {
    const ts = START + (i + 1) * MINUTE
    const size = USUAL * (0.5 + random.uniform())
    if (!isTradingMinute(CLOSES_AT_NIGHT, ts)) return closed
    if (!isTradingMinute(CLOSES_AT_NIGHT, ts - MINUTE)) return opening
    return new Date(ts - MINUTE).getUTCHours() === 14 ? 4 * size : size
  })
  return { from: START + MINUTE, moved }
}
const learn = (from: MinuteMoves) =>
  learnNights(BITCOIN_MODEL, from, FIRST, LAST, CLOSES_AT_NIGHT)

const nights = learn(moves(0, 0))

describe("the nights of a price that closes", () => {
  it("are learned every day, also at a weekend, and not at all by the clock of a coin", () => {
    expect(nights.map(({ ts }) => (ts - FIRST) / DAY)).toEqual([0, 1, 2, 3])
    // A coin whose weekends stand still has nothing to learn from.
    expect(learnNights(BITCOIN_MODEL, moves(0, 0), FIRST, LAST)).toEqual([])
  })

  it("know nothing of a closed minute, nor of the jump in the first one of a morning", () => {
    expect(learn(moves(1e-3, 0))).toEqual(nights)
    expect(learn(moves(0, 1e-3))).toEqual(nights)
  })

  it("give every trading hour its own size, and one that never traded the usual one", () => {
    const [friday] = nights
    const hours = friday?.hours ?? []
    expect(hours).toHaveLength(48)
    // From 9:30 AM to 4 PM in New York it is 14:30 to 21:00 UTC. The first hour moves twice as far.
    for (const hour of [15, 16, 17, 18, 19, 20])
      expect((hours[14] ?? 0) / (hours[hour] ?? 0)).toBeCloseTo(2, 1)
    hours.forEach((size, hour) => {
      if (hour < 14 || hour > 20) expect(size).toBe(1)
    })
  })

  it("take up the hour in which it opens once the clocks have changed", () => {
    const at13 = nights.map(({ hours }) => hours[13])
    expect(at13.slice(0, 3)).toEqual([1, 1, 1])
    // Monday opened at 13:30 UTC, and that half hour was like any other but the liveliest.
    expect(at13[3]).not.toBe(1)
    expect((at13[3] ?? 0) / (nights[3]?.hours[16] ?? 0)).toBeCloseTo(1, 1)
  })

  it("forecast moves of the size that the price has", () => {
    const night = nights[0]
    if (!night) throw new Error("There is no night.")
    const { from, moved } = moves(0, 0)
    const minutes = moved.flatMap((move, i) => {
      const ts = from + i * MINUTE
      return isTradingMinute(CLOSES_AT_NIGHT, ts) && ts <= FIRST
        ? [{ ts, close: 5_000, moved: move }]
        : []
    })
    const volatility = createVolatility(
      minutes,
      modelOn(BITCOIN_MODEL, night),
      CLOSES_AT_NIGHT
    )
    if (!volatility) throw new Error("There is no forecast.")
    // Friday from 12 to 12:15 in New York.
    const noon = Date.UTC(2027, 2, 12, 17)
    const expected = returnVariance(volatility, noon, noon + 15 * MINUTE)
    expect(expected / (15 * USUAL)).toBeGreaterThan(0.85)
    expect(expected / (15 * USUAL)).toBeLessThan(1.15)
  })
})
