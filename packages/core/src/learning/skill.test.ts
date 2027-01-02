import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import { errorsForTries } from "../tries"
import { errorsFor95 } from "./margins"
import { logLoss } from "./odds"
import {
  EVERYTHING,
  skillBoard,
  skillDay,
  skillDayOf,
  type SkillDaySums,
  type SkillRow,
  SLICES,
} from "./skill"

const DAY = 86_400_000
const MINUTE = 60_000
const FIRST = Date.UTC(2026, 9, 1)

const row = (over: Partial<SkillRow> = {}): SkillRow => ({
  ...{ event: "A", coin: "BTC", closeTs: FIRST + DAY / 2 },
  ts: FIRST + DAY / 2 - 3 * MINUTE,
  ...{ ours: 0.7, kalshi: 0.6, liveliness: 1, won: 1 },
  ...over,
})
const slicesOf = (one: SkillRow): string[] =>
  Object.keys(skillDay([one])).filter((id) => id !== EVERYTHING)
const lineOf = (
  days: readonly { day: string; sums: SkillDaySums }[],
  id: string
) => {
  const line = skillBoard(days).find((one) => one.id === id)
  if (!line) throw new Error(`no ${id}`)
  return line
}

describe("the slices", () => {
  it("are the 21 that were fixed, six by price, five by time, seven coins and three by how the market moves", () => {
    expect(SLICES).toHaveLength(21)
    expect(new Set(SLICES.map(({ id }) => id)).size).toBe(21)
    const sizes = ["price", "time", "coin", "market"].map(
      (group) => SLICES.filter((one) => one.group === group).length
    )
    expect(sizes).toEqual([6, 5, 7, 3])
  })

  it("hold each row once in every group, also right on an edge", () => {
    for (const kalshi of [0.5, 0.6, 0.75, 0.9, 0.97, 0.99, 0.995, 0.1, 0.01])
      for (const seconds of [1, 60, 61, 120, 300, 900, 3_000])
        for (const liveliness of [0.1, 2 / 3, 1, 1.5, 4])
          expect(
            slicesOf(
              row({ kalshi, liveliness, ts: row().closeTs - seconds * 1_000 })
            )
          ).toHaveLength(4)
  })

  it("go by the likelier side, by the time that is left and by the coin", () => {
    expect(slicesOf(row({ kalshi: 0.9 }))).toEqual([
      ...["price_90_97", "time_2_5", "coin_BTC", "market_ordinary"],
    ])
    expect(slicesOf(row({ kalshi: 0.1 }))[0]).toBe("price_90_97")
    // Nobody knows how the market moved, or what it is about.
    expect(slicesOf(row({ liveliness: null, coin: null }))).toEqual([
      ...["price_60_75", "time_2_5"],
    ])
  })
})

describe("a day", () => {
  it("counts an event once, however many rows it has", () => {
    const many = Array.from({ length: 9 }, (_, n) =>
      row({ ts: row().ts + n, ours: 0.9 })
    )
    const sums = skillDay([...many, row({ event: "B", won: 0 })])
    const all = sums[EVERYTHING]
    expect(all).toMatchObject({ events: 2, rows: 10 })
    expect(all?.ours.logLoss).toBeCloseTo(logLoss(0.9, 1) + logLoss(0.7, 0), 12)
    expect(all?.kalshi.brier).toBeCloseTo(0.4 ** 2 + 0.6 ** 2, 12)
  })

  it("is the UTC day of the close, and midnight belongs to the day before", () => {
    expect(skillDayOf(FIRST)).toBe("2026-09-30")
    expect(skillDayOf(FIRST + 1)).toBe("2026-10-01")
  })

  it("takes no row from the close on", () => {
    expect(skillDay([row({ ts: row().closeTs })])).toEqual({})
  })

  it("comes back from the store as it was", () => {
    const sums = skillDay([row(), row({ event: "B", won: 0 })])
    expect(JSON.parse(JSON.stringify(sums))).toEqual(sums)
  })
})

/** Days of made-up events whose true odds are known. `ours` and `kalshi` say what each source gives for them. */
function madeUp(
  count: number,
  ours: (truth: number, kalshi: number) => number,
  { seed = 7, coin = "BTC" } = {}
) {
  const random = createRandom(seed)
  return Array.from({ length: count }, (_, n) => {
    const closeTs = FIRST + n * DAY + DAY / 2
    const rows = Array.from({ length: 200 }, (_, event): SkillRow => {
      const truth = 0.05 + 0.9 * random.uniform()
      const kalshi = Math.min(
        0.98,
        Math.max(0.02, truth + 0.3 * (random.uniform() - 0.5))
      )
      return {
        ...{ event: `${n}-${event}`, coin, closeTs, ts: closeTs - 3 * MINUTE },
        ...{ ours: ours(truth, kalshi), kalshi, liveliness: 1 },
        won: random.uniform() < truth ? 1 : 0,
      }
    })
    return { day: skillDayOf(closeTs), sums: skillDay(rows) }
  })
}

describe("the board", () => {
  it("has everything first and then all 21, also those without a result", () => {
    const board = skillBoard([])
    expect(board.map(({ id }) => id)).toEqual([
      EVERYTHING,
      ...SLICES.map(({ id }) => id),
    ])
    for (const line of board)
      expect(line).toMatchObject({
        ...{ verdict: "no_results", skill: null, margin: null, days: 0 },
      })
  })

  it("calls odds better that know more than the price, and worse that know less", () => {
    const better = lineOf(
      madeUp(40, (truth) => truth),
      "coin_BTC"
    )
    expect(better).toMatchObject({ verdict: "better", days: 40, events: 8_000 })
    expect(better.skill).toBeGreaterThan(better.bar ?? Infinity)
    expect(better.ours?.sharpness).toBeGreaterThan(
      better.kalshi?.sharpness ?? 1
    )
    const worse = lineOf(
      madeUp(40, () => 0.5),
      "coin_BTC"
    )
    expect(worse.verdict).toBe("worse")
    expect(worse.ours?.sharpness).toBeCloseTo(0, 12)
  })

  it("gives the same skill, 0, for the same odds", () => {
    const line = lineOf(
      madeUp(10, (_, kalshi) => kalshi),
      EVERYTHING
    )
    expect(line).toMatchObject({ skill: 0, margin: 0, verdict: "unclear" })
  })

  it("asks more of a slice than of the whole, because 21 are looked at", () => {
    const days = madeUp(400, (truth) => truth)
    const line = lineOf(days, "coin_BTC")
    expect((line.bar ?? 0) / (line.margin ?? 1)).toBeCloseTo(
      errorsForTries(21) / errorsForTries(1),
      12
    )
    // With many days that is the 3.04 standard errors of 21 tries.
    const error = (line.margin ?? 0) / errorsFor95(400)
    expect((line.bar ?? 0) / error).toBeCloseTo(3.04, 1)
    expect(lineOf(days, EVERYTHING).bar).toBeNull()
  })

  it("has no margin and no verdict after a single day", () => {
    expect(
      lineOf(
        madeUp(1, (truth) => truth),
        "coin_BTC"
      )
    ).toMatchObject({
      ...{ margin: null, bar: null, verdict: "unclear", days: 1 },
    })
  })

  it("splits the Brier score: what is not true often enough, and what tells the likely from the unlikely", () => {
    const { ours } = lineOf(
      madeUp(40, (truth) => truth),
      EVERYTHING
    )
    // Odds that are the truth come true as often as they say.
    expect(ours?.calibration).toBeLessThan(0.001)
    const sure = lineOf(
      madeUp(40, (truth) => (truth > 0.5 ? 0.995 : 0.005)),
      EVERYTHING
    )
    expect(sure.ours?.calibration).toBeGreaterThan(0.03)
  })

  it("moves a slice with little behind it to the average of all, and leaves one that is sure nearly where it is", () => {
    const bitcoin = madeUp(60, (truth) => truth)
    const ether = madeUp(60, (_, kalshi) => 1 - kalshi, {
      ...{ seed: 11, coin: "ETH" },
    })
    const few = madeUp(1, () => 0.5, { seed: 5, coin: "SOL" })
    const days = [...bitcoin, ...ether, ...few].map((one, n) => ({
      ...one,
      day: String(n),
    }))
    const board = skillBoard(days)
    const of = (id: string) => board.find((line) => line.id === id)
    const whole = of(EVERYTHING)?.skill ?? NaN
    const sure = of("coin_BTC")
    expect(Math.abs((sure?.pulled ?? 0) - (sure?.skill ?? 0))).toBeLessThan(
      0.01
    )
    // One day says nothing about how much days differ.
    expect(of("coin_SOL")?.pulled).toBe(whole)
    expect(of("coin_SOL")?.skill).not.toBeCloseTo(whole, 2)
  })
})
