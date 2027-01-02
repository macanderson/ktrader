import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { barsFrom, OPEN } from "../sim/testing"
import type { Row } from "../sim/testing"
import { createRandom } from "../testing/random"
import {
  BASELINES,
  type Baseline,
  type BaselineRow,
  type BaselineScores,
  corrected,
  correctionFor,
  GAP_DAYS,
  rowsOfBars,
  scoreBaselines,
  TRAINING_DAYS,
} from "./baselines"
import { logit, sigmoid } from "./odds"
import { EVERYTHING } from "./skill"
import { learnFrom, trustOn } from "./trust"

const DAY = 86_400_000
const MINUTE = 60_000
/** A UTC midnight, and its number. */
const FIRST = Date.UTC(2026, 5, 1)
const FIRST_DAY = FIRST / DAY

interface World {
  days: number
  seed?: number
  aDay?: number
  /** Kalshi's log-odds as a multiple of the true ones: 1 is right, below 1 is too near to the middle. */
  steepness?: number
  /** What our odds and the shared ones say, from the truth, the price and a random number. */
  own?: (truth: number, kalshi: number, luck: number) => number
  shared?: (truth: number, kalshi: number, luck: number) => number
}

/** Events whose true odds are known, two rows each. */
function madeUp({
  days,
  seed = 3,
  aDay = 96,
  steepness = 1,
  own = (_, kalshi) => kalshi,
  shared = (_, kalshi) => kalshi,
}: World): BaselineRow[] {
  const random = createRandom(seed)
  return Array.from({ length: days * aDay }, (_, n) => {
    const closeTs =
      FIRST + Math.floor(n / aDay) * DAY + ((n % aDay) + 1) * (DAY / aDay)
    const truth = sigmoid(1.5 * random.normal())
    const kalshi = sigmoid(
      steepness * logit(truth) + (steepness === 1 ? 0.3 * random.normal() : 0)
    )
    const luck = random.normal()
    const won = random.uniform() < truth ? 1 : 0
    return [9, 4].map((left): BaselineRow => ({
      ...{ event: `E${n}`, coin: "BTC", closeTs, ts: closeTs - left * MINUTE },
      ...{ own: own(truth, kalshi, luck), kalshi, won },
      shared: shared(truth, kalshi, luck),
      ...{ liveliness: 1, settledTs: closeTs + 5_000 },
    }))
  }).flat()
}

const wholeOf = ({ scores }: BaselineScores, baseline: Baseline) => {
  const line = scores
    .find((one) => one.baseline === baseline)
    ?.lines.find(({ id }) => id === EVERYTHING)
  if (!line) throw new Error(`no ${baseline}`)
  return line
}

describe("the four baselines", () => {
  const scored = TRAINING_DAYS + GAP_DAYS + 30

  it("are scored on the same days, events and rows, and the price has no skill against itself", () => {
    const result = scoreBaselines(madeUp({ days: scored }))
    expect(result.scores.map(({ baseline }) => baseline)).toEqual(BASELINES)
    expect(result.days).toHaveLength(30)
    for (const baseline of BASELINES)
      expect(wholeOf(result, baseline)).toMatchObject({
        ...{ days: 30, events: 30 * 96, rows: 60 * 96 },
        kalshi: wholeOf(result, "kalshi").ours,
      })
    expect(wholeOf(result, "kalshi")).toMatchObject({
      ...{ skill: 0, margin: 0, verdict: "unclear" },
    })
  })

  it("lets odds win that know more than the price", () => {
    const result = scoreBaselines(
      madeUp({
        days: scored,
        own: (truth) => truth,
        shared: (truth, kalshi) => sigmoid((logit(truth) + logit(kalshi)) / 2),
      })
    )
    expect(wholeOf(result, "own").verdict).toBe("better")
    expect(wholeOf(result, "shared").verdict).toBe("better")
    expect(wholeOf(result, "own").skill).toBeGreaterThan(
      wholeOf(result, "shared").skill ?? NaN
    )
  })

  it("lets the regression win where the price is wrong in the same way every day, and where nothing else finds it", () => {
    const result = scoreBaselines(madeUp({ days: scored, steepness: 0.6 }))
    expect(wholeOf(result, "logit").verdict).toBe("better")
    expect(wholeOf(result, "own").verdict).toBe("unclear")
  })

  it("lets worthless odds lose, and a regression that has nothing to find stay at the price", () => {
    const result = scoreBaselines(
      madeUp({
        days: scored,
        own: (_, kalshi, luck) => sigmoid(logit(kalshi) + luck),
        shared: (_, kalshi, luck) => sigmoid(logit(kalshi) + 0.3 * luck),
      })
    )
    expect(wholeOf(result, "own").verdict).toBe("worse")
    expect(wholeOf(result, "shared").verdict).toBe("worse")
    expect(wholeOf(result, "logit").verdict).toBe("unclear")
  })

  it("seldom calls a worthless one better, counted over all that were tried", () => {
    const runs = 30
    const fooled = Array.from({ length: runs }, (_, seed) => {
      const result = scoreBaselines(
        madeUp({
          ...{ days: TRAINING_DAYS + GAP_DAYS + 10, seed: 100 + seed },
          aDay: 24,
          // As far from the truth as the price is, by other mistakes.
          own: (truth, _, luck) => sigmoid(logit(truth) + 0.3 * luck),
          shared: (truth, _, luck) => sigmoid(logit(truth) - 0.3 * luck),
        })
      )
      return BASELINES.some(
        (baseline) => wholeOf(result, baseline).verdict === "better"
      )
    }).filter(Boolean).length
    expect(fooled / runs).toBeLessThanOrEqual(0.05)
  }, 60_000)

  it("asks for the bar of three tries, because the price cannot win against itself", () => {
    const line = wholeOf(scoreBaselines(madeUp({ days: scored })), "own")
    expect(line.bar).not.toBeNull()
    expect(line.bar).toBeGreaterThanOrEqual(line.margin ?? Infinity)
  })
})

describe("what the regression may learn from", () => {
  const rows = madeUp({ days: TRAINING_DAYS + 5, steepness: 0.6 })
  /** The first day that can be scored. */
  const day = FIRST_DAY + TRAINING_DAYS + GAP_DAYS
  const turned = (when: (row: BaselineRow) => boolean): BaselineRow[] =>
    rows.map((row) => (when(row) ? { ...row, won: row.won ? 0 : 1 } : row))
  const midnight = (number: number): number => number * DAY

  it("takes the days up to the one before the gap, and no later one", () => {
    const known = correctionFor(day, rows)
    expect(known?.[1]).toBeGreaterThan(0.2)
    // The whole day that is scored, the day of the gap, and all that comes after.
    expect(
      correctionFor(
        day,
        turned(({ closeTs }) => closeTs > midnight(day - GAP_DAYS))
      )
    ).toEqual(known)
    // The last contract before the gap closes at midnight sharp, and it does count.
    const last = ({ closeTs }: BaselineRow): boolean =>
      closeTs === midnight(day - GAP_DAYS)
    expect(rows.filter(last)).toHaveLength(2)
    expect(correctionFor(day, turned(last))).not.toEqual(known)
  })

  it("waits for a result that came late, however early the contract closed", () => {
    const late = ({ closeTs }: BaselineRow): boolean =>
      closeTs === midnight(FIRST_DAY + 1) - DAY / 2
    const from = (settledTs: number, won: 0 | 1): BaselineRow[] =>
      rows.map((row) => (late(row) ? { ...row, settledTs, won } : row))
    const begins = midnight(day)
    expect(correctionFor(day, from(begins + 1, 0))).toEqual(
      correctionFor(day, from(begins + 1, 1))
    )
    expect(correctionFor(day, from(begins, 0))).not.toEqual(
      correctionFor(day, from(begins, 1))
    )
  })

  describe("for a contract that is open for a week", () => {
    const week = madeUp({ days: TRAINING_DAYS + 9, steepness: 0.6 })
    /** Nine in the evening of the first day but one that can be scored. It closes seven days later. */
    const ts = midnight(day + 1) + 21 * 60 * MINUTE
    const closeTs = midnight(day + 8) - 4 * 60 * MINUTE
    const long: BaselineRow = {
      ...{ event: "WEEK", coin: "BTC", closeTs, ts, won: 1 },
      ...{ own: 0.6, kalshi: 0.6, shared: 0.6 },
      ...{ liveliness: 1, settledTs: closeTs + 5_000 },
    }
    const turnedFrom = (from: number): BaselineRow[] =>
      week.map((row) =>
        row.closeTs > from ? { ...row, won: row.won ? 0 : 1 } : row
      )
    /** What the regression says of the long one: the sums of its day, less those of the day without it. */
    const lossOfLong = (rows: readonly BaselineRow[]): number => {
      const sumOf = (result: BaselineScores): number => {
        const { ours, events } = wholeOf(result, "logit")
        return (ours?.logLoss ?? NaN) * events
      }
      return (
        sumOf(scoreBaselines([...rows, long])) - sumOf(scoreBaselines(rows))
      )
    }
    const lossWith = (day: number, rows: readonly BaselineRow[]): number =>
      -Math.log(corrected(correctionFor(day, rows) ?? [NaN, NaN], 0.6))

    it("knows at each row what was known when the row was made, and nothing from the week after", () => {
      const before = lossOfLong(week)
      expect(before).toBeCloseTo(lossWith(day + 1, week), 8)
      // All that closed after the gap before the row, so also every day until the contract closes.
      const later = turnedFrom(midnight(day + 1 - GAP_DAYS))
      expect(lossOfLong(later)).toBeCloseTo(before, 8)
      // By the day of its close it would have been another one.
      expect(
        Math.abs(lossWith(day + 7, later) - lossWith(day + 7, week))
      ).toBeGreaterThan(0.005)
      // One day earlier is before the gap, and that does count.
      expect(
        Math.abs(lossOfLong(turnedFrom(midnight(day - GAP_DAYS))) - before)
      ).toBeGreaterThan(1e-4)
    })

    it("is scored for nobody where its row was made before there were enough days", () => {
      const early = { ...long, ts: midnight(day) - 1 }
      const result = scoreBaselines([...week, early])
      expect(result).toEqual(scoreBaselines(week))
      for (const baseline of BASELINES)
        expect(
          wholeOf(
            scoreBaselines([...week, { ...long, ts: midnight(day) }]),
            baseline
          ).rows
        ).toBe(wholeOf(result, baseline).rows + 1)
    })
  })

  it("says nothing before it has enough whole days", () => {
    expect(correctionFor(day - 1, rows)).toBeNull()
    expect(correctionFor(day, rows)).not.toBeNull()
  })

  it("gives the same wherever the search begins, and no row from the close on counts", () => {
    const [a, b] = [correctionFor(day, rows), correctionFor(day, rows, [1, 1])]
    expect(a?.[0]).toBeCloseTo(b?.[0] ?? NaN, 10)
    expect(a?.[1]).toBeCloseTo(b?.[1] ?? NaN, 10)
    const after = rows.map((row) => ({
      ...row,
      ts: row.closeTs,
      won: 1 as const,
    }))
    expect(correctionFor(day, [...rows, ...after])).toEqual(a)
  })

  it("counts an event once, however many rows it has", () => {
    const single = rows.filter(({ closeTs, ts }) => closeTs - ts === 9 * MINUTE)
    const [twice, once] = [correctionFor(day, rows), correctionFor(day, single)]
    // Both rows of an event say the same here.
    expect(twice?.[0]).toBeCloseTo(once?.[0] ?? NaN, 10)
    expect(twice?.[1]).toBeCloseTo(once?.[1] ?? NaN, 10)
  })

  it("holds both weights near 0 while results are few or say nothing", () => {
    const right = correctionFor(day, madeUp({ days: TRAINING_DAYS, aDay: 1 }))
    for (const weight of right ?? [NaN])
      expect(Math.abs(weight)).toBeLessThan(0.1)
  })

  it("leaves Kalshi's price as it is, to the last digit, without a correction", () => {
    for (const price of [0.0001, 0.13, 0.5, 0.987])
      expect(corrected([0, 0], price)).toBe(price)
    expect(corrected([0, 0.5], 0.8)).toBeCloseTo(sigmoid(1.5 * logit(0.8)), 12)
  })
})

describe("rows from saved markets", () => {
  const MIDNIGHT = OPEN - (OPEN % DAY)
  const window = (
    openTs: number,
    result: MarketBars["result"] = "yes",
    prices: readonly Row[] = Array.from({ length: 15 }, (): Row => [60, 61])
  ): MarketBars =>
    barsFrom([...prices], {
      ...{ openTs, stepMs: MINUTE, result },
      odds: new Uint16Array(prices.length).fill(7_500).with(-1, 0),
    })

  it("has one for the end of every bar that has both odds, and none at the close", () => {
    const quotes = Array.from({ length: 15 }, (_, n): Row =>
      n === 2 ? [0, 0] : [60, 61]
    )
    const rows = rowsOfBars([window(MIDNIGHT, "no", quotes)])
    expect(rows).toHaveLength(13)
    expect(rows[0]).toEqual({
      ...{ event: `BTC-${MIDNIGHT + 15 * MINUTE}`, coin: "BTC" },
      ...{ closeTs: MIDNIGHT + 15 * MINUTE, ts: MIDNIGHT + MINUTE },
      ...{ own: 0.75, kalshi: 0.605, shared: 0.605, won: 0 },
      ...{ liveliness: null, settledTs: null },
    })
    expect(rows.map(({ ts }) => ts)).not.toContain(MIDNIGHT + 3 * MINUTE)
  })

  it("leaves out a market that was settled between yes and no", () => {
    expect(rowsOfBars([window(MIDNIGHT, 4_000)])).toEqual([])
  })

  it("moves the price by the share that was trusted on that very day, from the days before it", () => {
    const markets = Array.from({ length: 40 * 24 }, (_, n) =>
      window(MIDNIGHT + n * (DAY / 24))
    )
    const ofDay = (rows: readonly BaselineRow[], day: number) =>
      rows.filter(({ ts }) => Math.floor(ts / DAY) === MIDNIGHT / DAY + day)
    const day = 30
    const rows = ofDay(rowsOfBars(markets), day)
    const [{ share } = { share: 0 }] = trustOn(
      learnFrom(null, markets).nights,
      MIDNIGHT + day * DAY
    )
    expect(share).toBeGreaterThan(0)
    expect(rows[0]?.shared).toBeCloseTo(
      sigmoid(logit(0.605) + share * (logit(0.75) - logit(0.605))),
      12
    )
    // What happens on the day itself, or later, changes nothing about it. The day before does.
    const without = (from: number) =>
      ofDay(
        rowsOfBars(
          markets.map((one) =>
            one.openTs >= MIDNIGHT + from * DAY
              ? { ...one, result: "no" as const }
              : one
          )
        ),
        day
      ).map(({ shared }) => shared)
    expect(without(day)).toEqual(rows.map(({ shared }) => shared))
    expect(without(day - 1)).not.toEqual(rows.map(({ shared }) => shared))
  })
})
