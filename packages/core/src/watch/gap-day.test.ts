/**
 * The tests of gap-day.ts, and of `learningGaps`, which it reads a market with.
 * Every market is made up.
 *
 *  1. the gaps of one market: every look that learning reads, cut off, and what is left out
 *  2. one day: its spread by hand, its move, what it measures when little is there, and
 *     whose odds it reads
 *  3. a day as a sign takes it: its kind, and the days that cannot be read
 *  4. the cut points: thirds of the days that can be read
 *  5. several days: which market belongs to which day, and days without markets
 *  6. with the day sign, as a job uses it: a market that closes the gap rings, one that
 *     keeps it does not, and the same days give the same levels twice
 */
import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { logit, sigmoid } from "../learning/odds"
import { learningGaps } from "../learning/trust"
import { marketsWith } from "../pricing/nightly"
import type { Numbers } from "../pricing/nightly"
import { barsFrom } from "../sim/testing"
import type { Row } from "../sim/testing"
import { createRandom } from "../testing/random"
import { addSignDay, daySignRunLength, startDaySign } from "./day-sign"
import type { DaySign, DaySignRule } from "./day-sign"
import {
  gapDayCuts,
  gapDayKind,
  gapDayOf,
  gapDayPlace,
  gapDayReading,
  gapDayRuleProblem,
  gapDaysOf,
  gapSignDays,
  hasGapDayReading,
  isGapDayPlace,
} from "./gap-day"
import type { GapDay, GapDayCuts, GapDayRule } from "./gap-day"

const MINUTE = 60_000
const DAY = 86_400_000
/** Midnight UTC of the first made-up day, and its place. */
const FIRST = Date.UTC(2031, 0, 6)
const PLACE = FIRST / DAY

const RULE: GapDayRule = { leastGaps: 20, cuts: [0.001, 0.002] }
/** The odds of the coin's fixed numbers: what `MarketBars.odds` holds as it is loaded. */
const FIXED: Numbers = undefined

/**
 * A 15-minute window in which Kalshi bids half a cent below `mid` and asks half a
 * cent above, and we say `ours` percent in every minute.
 */
const still = (
  openTs: number,
  ours: number,
  changes: Partial<MarketBars> = {},
  mid = 50
): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, (): Row => [mid - 0.5, mid + 0.5]),
    {
      ticker: `MADE-UP-${openTs}`,
      openTs,
      odds: new Uint16Array(15).fill(Math.round(ours * 100)),
      expectedMove: 0.0015,
      ...changes,
    }
  )

/** A day that measured this, from a hundred gaps of two markets if not said otherwise. */
const measured = (changes: Partial<GapDay> = {}): GapDay => ({
  markets: 2,
  gaps: 100,
  spread: 0.3,
  move: 0.0015,
  ...changes,
})

describe("the gaps of one market", () => {
  it("gives the gap of every look that learning reads, first look first", () => {
    const odds = Uint16Array.from({ length: 15 }, (_, bar) => 5000 + 100 * bar)
    const gaps = learningGaps(still(FIRST, 50, { odds }))
    // Looks 1 to 13 are the first thirteen minutes. Kalshi says 50%, which is 0 in log-odds.
    expect(gaps).toHaveLength(13)
    gaps.forEach((gap, bar) =>
      expect(gap).toBeCloseTo(logit((5000 + 100 * bar) / 10_000), 12)
    )
  })

  it("cuts a gap off at 2 in log-odds, on both sides", () => {
    expect(learningGaps(still(FIRST, 99))).toEqual(Array(13).fill(2))
    expect(learningGaps(still(FIRST, 1))).toEqual(Array(13).fill(-2))
  })

  it("reads a market of shorter bars at the same thirteen moments", () => {
    const odds = Uint16Array.from({ length: 30 }, (_, bar) => 5000 + 10 * bar)
    const market = barsFrom(
      Array.from({ length: 30 }, (): Row => [49.5, 50.5]),
      { openTs: FIRST, stepMs: MINUTE / 2, odds }
    )
    // The look after the first minute is the second bar of thirty seconds.
    const gaps = learningGaps(market)
    expect(gaps).toHaveLength(13)
    gaps.forEach((gap, look) =>
      expect(sigmoid(gap)).toBeCloseTo((5010 + 20 * look) / 10_000, 12)
    )
  })

  it("leaves out a look without a price to learn from, or without odds of our own", () => {
    const rows = Array.from({ length: 15 }, (): Row => [49.5, 50.5])
    rows[0] = [1.5, 2.5] // closer than 2¢ to nothing
    rows[1] = [97.5, 98.5] // closer than 2¢ to a dollar
    rows[2] = [40, 51] // further apart than 10¢: no middle
    rows[3] = [0, 50.5] // nobody bids
    const odds = new Uint16Array(15).fill(6000)
    odds[4] = 0 // no odds of our own
    const gaps = learningGaps(barsFrom(rows, { openTs: FIRST, odds }))
    expect(gaps).toHaveLength(13 - 5)
    gaps.forEach((gap) => expect(gap).toBeCloseTo(logit(0.6), 12))
  })

  it("gives nothing for a market that was settled between yes and no", () => {
    expect(learningGaps(still(FIRST, 60, { result: 0.4 }))).toEqual([])
  })
})

describe("one day", () => {
  /** Our odds at 73.11% against a price of 50% are a gap of 1 in log-odds, to four digits. */
  const ONE = logit(0.7311)
  const SECOND = FIRST + 15 * MINUTE

  it("is the standard deviation of the day's gaps: thirteen of 0 and thirteen of 1", () => {
    const day = gapDayOf([still(FIRST, 50), still(SECOND, 73.11)], FIXED)
    expect(day).toMatchObject({ markets: 2, gaps: 26 })
    // Mean a half. Twenty-six squares of a half, over twenty-five.
    expect(day.spread).toBeCloseTo(ONE * Math.sqrt(26 / 100), 12)
  })

  it("says how far its markets were expected to move, as the mean of those that say it", () => {
    const moveOf = (...moves: (number | null)[]): number | null =>
      gapDayOf(
        moves.map((expectedMove, i) =>
          still(FIRST + i * 15 * MINUTE, 60, { expectedMove })
        ),
        FIXED
      ).move
    expect(moveOf(0.0004, 0.003)).toBeCloseTo(0.0017, 15)
    expect(moveOf(0.0004, null)).toBeCloseTo(0.0004, 15)
    expect(moveOf(0.0004, Number.NaN)).toBeCloseTo(0.0004, 15)
    expect(moveOf(null, null)).toBeNull()
  })

  it("measures what is there when that is little", () => {
    // Thirteen equal gaps do not spread.
    const one = gapDayOf([still(FIRST, 60)], FIXED)
    expect(one).toMatchObject({ markets: 1, gaps: 13 })
    expect(one.spread).toBeCloseTo(0, 12)

    // One gap is no spread.
    const odds = new Uint16Array(15)
    odds[0] = 6000
    expect(gapDayOf([still(FIRST, 0, { odds })], FIXED)).toMatchObject({
      markets: 1,
      gaps: 1,
      spread: null,
    })

    expect(gapDayOf([], FIXED)).toEqual({
      markets: 0,
      gaps: 0,
      spread: null,
      move: null,
    })
  })

  it("reads the odds of the numbers that it is asked for, and no others", () => {
    // By the fixed numbers we say 50% in both markets. By the nightly ones 73.11% in the first.
    const night = (ours: number): Pick<MarketBars, "nightly"> => ({
      nightly: {
        odds: new Uint16Array(15).fill(Math.round(ours * 100)),
        expectedMove: 0.003,
        lastWindowSd: null,
      },
    })
    const both = [still(FIRST, 50, night(73.11)), still(SECOND, 50, night(50))]

    const fixed = gapDayOf(both, FIXED)
    expect(fixed).toMatchObject({ markets: 2, gaps: 26 })
    expect(fixed.spread).toBeCloseTo(0, 12)
    expect(fixed.move).toBeCloseTo(0.0015, 12)

    const nightly = gapDayOf(both, "nightly")
    expect(nightly).toMatchObject({ markets: 2, gaps: 26 })
    expect(nightly.spread).toBeCloseTo(ONE * Math.sqrt(26 / 100), 12)
    expect(nightly.move).toBeCloseTo(0.003, 12)
    // Putting them in place first changes nothing.
    expect(gapDayOf(marketsWith("nightly", both), "nightly")).toEqual(nightly)

    // A market that lacks the odds asked for gives no gap: it is never read with the others.
    const none = { markets: 0, gaps: 0, spread: null, move: null }
    expect(gapDayOf([still(FIRST, 60)], "nightly")).toEqual(none)
    expect(gapDayOf(marketsWith("nightly", both), FIXED)).toEqual(none)
    expect(
      gapDaysOf(both, "nightly", PLACE, PLACE).map(({ day }) => day)
    ).toEqual([nightly])
  })

  it("does not count a market that gave no gap", () => {
    const markets = [
      still(FIRST, 50),
      still(SECOND, 60),
      still(SECOND + 15 * MINUTE, 70, { result: 0.4 }),
    ]
    expect(gapDayOf(markets, FIXED)).toMatchObject({ markets: 2, gaps: 26 })
  })

  it("reads the same markets in any order to the last digit", () => {
    const random = createRandom(7)
    const markets = Array.from({ length: 40 }, (_, i) =>
      still(FIRST + i * 15 * MINUTE, 20 + 60 * random.uniform(), {
        expectedMove: 0.0005 + 0.002 * random.uniform(),
      })
    )
    const turned = [...markets].reverse()
    const mixed = [...markets].sort((a, b) => (a.ticker < b.ticker ? -1 : 1))
    const day = gapDayOf(markets, FIXED)
    expect(day.gaps).toBe(40 * 13)
    for (const other of [turned, mixed]) {
      const again = gapDayOf(other, FIXED)
      expect(Object.is(again.spread, day.spread)).toBe(true)
      expect(Object.is(again.move, day.move)).toBe(true)
    }
  })
})

describe("a day as a sign takes it", () => {
  it("is the day's spread, and its kind by how far the coin was expected to move", () => {
    const readingOf = (move: number) => gapDayReading(measured({ move }), RULE)
    expect(readingOf(0.0004)).toEqual({ value: 0.3, kind: "quiet" })
    expect(readingOf(0.0015)).toEqual({ value: 0.3, kind: "middle" })
    expect(readingOf(0.003)).toEqual({ value: 0.3, kind: "wild" })
  })

  it("puts a day on a cut point into the kind above it", () => {
    expect(gapDayKind(0.000_999, RULE.cuts)).toBe("quiet")
    expect(gapDayKind(0.001, RULE.cuts)).toBe("middle")
    expect(gapDayKind(0.001_999, RULE.cuts)).toBe("middle")
    expect(gapDayKind(0.002, RULE.cuts)).toBe("wild")
    // Two equal cut points leave no middle.
    expect(gapDayKind(0.000_999, [0.001, 0.001])).toBe("quiet")
    expect(gapDayKind(0.001, [0.001, 0.001])).toBe("wild")
  })

  it("has no reading for a day with fewer gaps than the rule asks for", () => {
    expect(gapDayReading(measured({ gaps: 19 }), RULE)).toBeNull()
    expect(gapDayReading(measured({ gaps: 20 }), RULE)).not.toBeNull()
  })

  it("has no reading for a day without a spread, or without a move to tell its kind by", () => {
    expect(gapDayReading(measured({ spread: null }), RULE)).toBeNull()
    expect(gapDayReading(measured({ move: null }), RULE)).toBeNull()
    // A day on which nothing was expected to move is a quiet day.
    expect(gapDayReading(measured({ move: 0 }), RULE)).toEqual({
      value: 0.3,
      kind: "quiet",
    })
  })

  /** Days with a number that no day can measure, as a broken source could give them. */
  const BROKEN = [
    measured({ spread: Number.NaN }),
    measured({ spread: -0.1 }),
    measured({ spread: Number.POSITIVE_INFINITY }),
    measured({ move: Number.NaN }),
    measured({ move: -0.001 }),
    measured({ move: Number.POSITIVE_INFINITY }),
  ]

  it("has no reading for a day with a number that no day can measure", () => {
    for (const day of BROKEN) expect(gapDayReading(day, RULE)).toBeNull()
  })

  it("says whether a day can be read without asking for cut points", () => {
    const days = [
      measured({}),
      measured({ gaps: 20 }),
      measured({ gaps: 19 }),
      measured({ spread: null }),
      measured({ move: null }),
      measured({ move: 0 }),
      ...BROKEN,
    ]
    expect(days.map((day) => hasGapDayReading(day, RULE.leastGaps))).toEqual(
      days.map((day) => gapDayReading(day, RULE) !== null)
    )
    expect(hasGapDayReading(measured({}), 1)).toBe(false)
  })

  it("says what is wrong with a rule, and reads no day with it", () => {
    const bad: [GapDayRule, RegExp][] = [
      [{ ...RULE, leastGaps: 1 }, /leastGaps/],
      [{ ...RULE, leastGaps: 20.5 }, /leastGaps/],
      [{ ...RULE, cuts: [-0.001, 0.001] }, /zero or more/],
      [{ ...RULE, cuts: [Number.NaN, 0.001] }, /zero or more/],
      [{ ...RULE, cuts: [0.001, Number.POSITIVE_INFINITY] }, /zero or more/],
      [{ ...RULE, cuts: [0.002, 0.001] }, /above the second/],
    ]
    expect(gapDayRuleProblem(RULE)).toBeNull()
    expect(gapDayReading(measured(), RULE)).not.toBeNull()
    for (const [rule, why] of bad) {
      expect(gapDayRuleProblem(rule)).toMatch(why)
      expect(gapDayReading(measured(), rule)).toBeNull()
    }
  })
})

describe("the cut points", () => {
  /** Fifty-six days whose moves are 1 to 56 hundred-thousandths, out of order. */
  const days = Array.from({ length: 56 }, (_, i) =>
    measured({ move: (((i * 23) % 56) + 1) / 100_000 })
  )

  it("part the days into thirds by how far the coin was expected to move", () => {
    const cuts = gapDayCuts(days, 20)
    // In order, the nineteenth move and the thirty-eighth.
    expect(cuts).toEqual([19 / 100_000, 38 / 100_000])
    const kinds = days.map(({ move }) => gapDayKind(move ?? 0, cuts ?? [0, 0]))
    const count = (kind: string): number =>
      kinds.filter((one) => one === kind).length
    expect([count("quiet"), count("middle"), count("wild")]).toEqual([
      18, 19, 19,
    ])
  })

  it("give a rule that can be used, also when every day moved the same", () => {
    const same = gapDayCuts(
      days.map((day) => ({ ...day, move: 0.0015 })),
      20
    )
    expect(same).toEqual([0.0015, 0.0015])
    expect(
      gapDayRuleProblem({ leastGaps: 20, cuts: same ?? [1, 0] })
    ).toBeNull()
    // Every day is then of one kind.
    expect(gapDayKind(0.0015, same ?? [1, 0])).toBe("wild")
  })

  it("do not count a day that cannot be read", () => {
    const others = [
      measured({ move: 9, gaps: 19 }),
      measured({ move: 9, spread: null }),
      measured({ move: null }),
    ]
    expect(gapDayCuts([...others, ...days, ...others], 20)).toEqual(
      gapDayCuts(days, 20)
    )
  })

  it("do not count a day with a number that no day can measure, so the rule can always be used", () => {
    const broken = [
      measured({ move: -1 }),
      measured({ move: Number.NaN }),
      measured({ move: Number.POSITIVE_INFINITY }),
      measured({ move: 9, spread: -1 }),
    ]
    const cuts = gapDayCuts([...broken, ...days, ...broken], 20)
    expect(cuts).toEqual(gapDayCuts(days, 20))
    // Three days of which one is broken are two, and two have no thirds.
    expect(
      gapDayCuts(
        [measured({ move: -1 }), measured({ move: 1 }), measured({ move: 2 })],
        20
      )
    ).toBeNull()
    if (cuts === null) throw new Error("Fifty-six days gave no cuts.")
    expect(gapDayRuleProblem({ leastGaps: 20, cuts })).toBeNull()
  })

  it("are the same for the same days in another order", () => {
    expect(gapDayCuts([...days].reverse(), 20)).toEqual(gapDayCuts(days, 20))
  })

  it("are none with fewer than three days that can be read, or with a leastGaps that cannot be used", () => {
    expect(gapDayCuts(days.slice(0, 2), 20)).toBeNull()
    expect(gapDayCuts([], 20)).toBeNull()
    expect(gapDayCuts(days.slice(0, 3), 20)).not.toBeNull()
    expect(gapDayCuts(days, 1)).toBeNull()
    expect(gapDayCuts(days, 101)).toBeNull()
  })
})

describe("several days", () => {
  const dayOf = (place: number, ours: number): MarketBars[] => [
    still(place * DAY, 50),
    still(place * DAY + DAY - 15 * MINUTE, ours),
  ]
  const markets = [
    ...dayOf(PLACE + 2, 80),
    ...dayOf(PLACE - 1, 60),
    ...dayOf(PLACE, 60),
    ...dayOf(PLACE + 3, 60),
  ]

  it("gives nothing when a time is passed for a place, or more days than a call measures", () => {
    // Two midnights a day apart, in milliseconds and in seconds: no days.
    expect(gapDaysOf(markets, FIXED, FIRST, FIRST + DAY)).toEqual([])
    expect(
      gapDaysOf(markets, FIXED, FIRST / 1000, (FIRST + DAY) / 1000)
    ).toEqual([])
    expect(gapSignDays(markets, FIXED, RULE, FIRST, FIRST + DAY)).toEqual([])
    // A million days are the most.
    expect(gapDaysOf([], FIXED, 0, 999_999)).toHaveLength(1_000_000)
    expect(gapDaysOf([], FIXED, 0, 1_000_000)).toEqual([])
    expect(gapDaysOf([], FIXED, -100_000_001, -100_000_000)).toEqual([])
  })

  it("tells a day from a time", () => {
    expect([PLACE, 0, -1, 100_000_000].map(isGapDayPlace)).toEqual([
      true,
      true,
      true,
      true,
    ])
    expect(
      [FIRST, FIRST / 1000, PLACE + 0.5, Number.NaN, 100_000_001].map(
        isGapDayPlace
      )
    ).toEqual([false, false, false, false, false])
  })

  it("takes a market to the UTC day that it opened on", () => {
    expect(gapDayPlace({ openTs: FIRST })).toBe(PLACE)
    expect(gapDayPlace({ openTs: FIRST + DAY - 15 * MINUTE })).toBe(PLACE)
    expect(gapDayPlace({ openTs: FIRST + DAY })).toBe(PLACE + 1)
  })

  it("measures one day for each place asked for, oldest first, and none of the others", () => {
    const days = gapDaysOf(markets, FIXED, PLACE, PLACE + 2)
    expect(days.map(({ place }) => place)).toEqual([
      PLACE,
      PLACE + 1,
      PLACE + 2,
    ])
    expect(days[0]?.day).toEqual(gapDayOf(dayOf(PLACE, 60), FIXED))
    // No market opened on the second day.
    expect(days[1]?.day).toEqual(gapDayOf([], FIXED))
    expect(days[2]?.day).toEqual(gapDayOf(dayOf(PLACE + 2, 80), FIXED))
    expect(days[2]?.day.spread).toBeGreaterThan(days[0]?.day.spread ?? 0)
  })

  it("gives each of those days as a sign takes it, without a reading where it cannot be read", () => {
    const days = gapSignDays(markets, FIXED, RULE, PLACE, PLACE + 2)
    expect(days).toEqual(
      gapDaysOf(markets, FIXED, PLACE, PLACE + 2).map(({ place, day }) => ({
        place,
        reading: gapDayReading(day, RULE),
      }))
    )
    expect(days.map(({ reading }) => reading?.kind)).toEqual([
      "middle",
      undefined,
      "middle",
    ])
  })

  it("gives nothing for a range that is none", () => {
    expect(gapDaysOf(markets, FIXED, PLACE + 1, PLACE)).toEqual([])
    expect(gapDaysOf(markets, FIXED, PLACE + 0.5, PLACE + 2)).toEqual([])
    expect(gapDaysOf(markets, FIXED, PLACE, Number.POSITIVE_INFINITY)).toEqual(
      []
    )
    expect(gapSignDays(markets, FIXED, RULE, PLACE + 1, PLACE)).toEqual([])
  })
})

describe("with the day sign, as a job uses it", () => {
  /** Eight weeks of window and of filling, and one false alarm in six years. */
  const SIGN: DaySignRule = {
    windowDays: 56,
    gapDays: 0,
    leastSame: 10,
    fillDays: 56,
    step: 0.001,
    side: "down",
    runLength: daySignRunLength(6, 1),
    seed: 1,
  }
  const LEAST_GAPS = 20
  const MARKETS_A_DAY = 8
  const DAYS = 206
  /** The day from which the market has taken in half of what our odds know. */
  const TURN = 106

  /**
   * Made-up days. Each day has its own weather, and on a wilder day our odds stand
   * further from the price. From `turn` on, the gaps are `left` times as wide as before.
   */
  function daysOf(seed: number, turn: number, left: number): MarketBars[] {
    const random = createRandom(seed)
    const markets: MarketBars[] = []
    for (let day = 0; day < DAYS; day++) {
      const move = 0.0005 + 0.0025 * random.uniform()
      const wide = (0.15 + 150 * move) * (day >= turn ? left : 1)
      for (let i = 0; i < MARKETS_A_DAY; i++) {
        const mid = 30 + Math.round(40 * random.uniform())
        const odds = Uint16Array.from({ length: 15 }, () =>
          Math.round(
            10_000 * sigmoid(logit(mid / 100) + wide * random.normal())
          )
        )
        markets.push(
          still(
            FIRST + day * DAY + i * 15 * MINUTE,
            50,
            { odds, expectedMove: move },
            mid
          )
        )
      }
    }
    return markets
  }

  /** The kinds of day, fixed once from the days that only fill the sign's past. */
  function cutsOf(markets: readonly MarketBars[]): GapDayCuts {
    const fill = gapDaysOf(markets, FIXED, PLACE, PLACE + SIGN.fillDays - 1)
    const cuts = gapDayCuts(
      fill.map(({ day }) => day),
      LEAST_GAPS
    )
    if (cuts === null) throw new Error("The made-up fill days gave no cuts.")
    return cuts
  }

  /** Feeds the days from `first` to `last` and returns the level after each, and the days of the alarms. */
  function watch(
    markets: readonly MarketBars[],
    from: DaySign = startDaySign(),
    first = 0,
    last = DAYS - 1
  ): { levels: number[]; alarms: number[]; sign: DaySign } {
    const rule = { leastGaps: LEAST_GAPS, cuts: cutsOf(markets) }
    let sign = from
    const levels: number[] = []
    const alarms: number[] = []
    for (const day of gapSignDays(
      markets,
      FIXED,
      rule,
      PLACE + first,
      PLACE + last
    )) {
      const step = addSignDay(SIGN, sign, day)
      sign = step.sign
      levels.push(step.level)
      if (step.alarm) alarms.push(day.place - PLACE)
    }
    return { levels, alarms, sign }
  }

  const SEEDS = Array.from({ length: 20 }, (_, i) => 100 + i)

  it("fixes three kinds of day of about the same number from the days that fill", () => {
    const markets = daysOf(100, DAYS, 1)
    const cuts = cutsOf(markets)
    const kinds = gapSignDays(
      markets,
      FIXED,
      { leastGaps: LEAST_GAPS, cuts },
      PLACE,
      PLACE + SIGN.fillDays - 1
    ).map(({ reading }) => reading?.kind)
    const count = (kind: string): number =>
      kinds.filter((one) => one === kind).length
    expect([count("quiet"), count("middle"), count("wild")]).toEqual([
      18, 19, 19,
    ])
  })

  it("does not ring while the gaps stay as wide as they were", () => {
    const rings = SEEDS.map(
      (seed) => watch(daysOf(seed, DAYS, 1)).alarms.length
    )
    expect(rings).toEqual(SEEDS.map(() => 0))
  })

  it("rings within weeks of the day the gaps fall to half", () => {
    const first = SEEDS.map((seed) => watch(daysOf(seed, TURN, 0.5)).alarms[0])
    const rang = first.flatMap((day) => (day === undefined ? [] : [day]))
    // A count on made-up days, as in day-sign.test.ts: no proof. Not every series rings:
    // without a gap the days after the turn enter the window at once, so a sign that has
    // not rung after some weeks no longer will (the header of day-sign.ts).
    expect(rang.every((day) => day >= TURN)).toBe(true)
    expect(rang.length).toBeGreaterThanOrEqual(16)
    const inOrder = [...rang].sort((a, b) => a - b)
    expect(inOrder[Math.floor(inOrder.length / 2)]).toBeLessThan(TURN + 21)
  })

  it("gives the same levels twice, also from a sign that was stored in between", () => {
    const markets = daysOf(100, TURN, 0.5)
    const once = watch(markets)
    expect(watch(markets).levels).toEqual(once.levels)

    const half = DAYS / 2
    const before = watch(markets, startDaySign(), 0, half - 1)
    const stored = JSON.parse(JSON.stringify(before.sign)) as DaySign
    const after = watch(markets, stored, half)
    expect([...before.levels, ...after.levels]).toEqual(once.levels)
    expect(after.sign).toEqual(once.sign)
    // A day that went in is not counted a second time.
    expect(watch(markets, after.sign, half).sign).toEqual(once.sign)
  })
})
