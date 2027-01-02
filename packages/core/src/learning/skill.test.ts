import { describe, expect, it } from "vitest"

import { MODELLED_COINS } from "../pricing/volatility-coins"
import { neededT } from "../sim/stats"
import { createRandom } from "../testing/random"
import { errorsForTries } from "../tries"
import { errorsFor95 } from "./margins"
import { logLoss } from "./odds"
import {
  EVERYTHING,
  FEWEST_DAYS,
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
  { seed = 7, coin = "BTC", events = 200 } = {}
) {
  const random = createRandom(seed)
  return Array.from({ length: count }, (_, n) => {
    const closeTs = FIRST + n * DAY + DAY / 2
    const rows = Array.from({ length: events }, (_, event): SkillRow => {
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

/** How much log loss odds cost on average above the truth. */
const costOf = (truth: number, odds: number): number =>
  truth * Math.log(truth / odds) +
  (1 - truth) * Math.log((1 - truth) / (1 - odds))

/** The odds on the other side of the truth that cost as much as these. */
function twinOf(truth: number, odds: number): number {
  const cost = costOf(truth, odds)
  let [near, far] = [truth, odds < truth ? 1 : 0]
  for (let step = 0; step < 25; step++) {
    const middle = (near + far) / 2
    if (costOf(truth, middle) > cost) far = middle
    else near = middle
  }
  return near
}

/** Days on which our odds and Kalshi's are as good as each other in every slice, though never the same. */
function asWrong(
  seed: number,
  about: { days: number; isUneven: boolean; isBolder: boolean }
) {
  const random = createRandom(1_000 + seed)
  return Array.from({ length: about.days }, (_, n) => {
    const closeTs = FIRST + n * DAY + DAY / 2
    const count = !about.isUneven ? 168 : n % 4 === 0 ? 336 : 21
    const rows = Array.from({ length: count }, (_, event): SkillRow => {
      const likelier =
        random.uniform() < 0.5
          ? 0.5 + 0.49 * random.uniform()
          : 0.998 - 0.1 * random.uniform() ** 2
      const isAbove = about.isBolder || random.uniform() < 0.5
      const off = (1 - likelier) * (0.05 + 0.4 * random.uniform())
      const truth = likelier + (isAbove ? off : -off)
      const isTurned = random.uniform() < 0.5
      const of = (odds: number): number => (isTurned ? 1 - odds : odds)
      return {
        ...{ event: `${n}-${event}`, closeTs },
        coin: MODELLED_COINS[Math.floor(random.uniform() * 7)] ?? null,
        ts: closeTs - 1 - 20 * MINUTE * random.uniform(),
        ...{ ours: of(twinOf(truth, likelier)), kalshi: of(likelier) },
        liveliness: 0.3 + 1.7 * random.uniform(),
        won: random.uniform() < truth !== isTurned ? 1 : 0,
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

  it("asks more of a slice than of the whole, because 21 are looked at, and far more with few days", () => {
    for (const count of [FEWEST_DAYS, 7, 28, 400]) {
      const days = madeUp(count, (truth) => truth)
      const { bar, margin } = lineOf(days, "coin_BTC")
      // Every day has as many events, so each is worth a day.
      const error = (margin ?? 0) / errorsFor95(count)
      expect((bar ?? 0) / error).toBeCloseTo(
        Math.max(errorsForTries(21), neededT(21, count)),
        8
      )
      expect(lineOf(days, EVERYTHING).bar).toBeNull()
    }
  })

  it("asks more of each look when several sources of odds are put beside the price on the same days", () => {
    const days = madeUp(40, (truth) => truth)
    const [alone, ofThree] = [1, 3].map((rivals) => skillBoard(days, rivals))
    const barOf = (board: typeof alone, id: string) =>
      board?.find((line) => line.id === id)
    const error = (barOf(alone, EVERYTHING)?.margin ?? 0) / errorsFor95(40)
    expect((barOf(ofThree, EVERYTHING)?.bar ?? 0) / error).toBeCloseTo(
      Math.max(errorsForTries(3), neededT(3, 40)),
      8
    )
    expect((barOf(ofThree, "coin_BTC")?.bar ?? 0) / error).toBeCloseTo(
      Math.max(errorsForTries(63), neededT(63, 40)),
      8
    )
    // Only the bars and what follows from them.
    expect(barOf(ofThree, EVERYTHING)).toMatchObject({
      ...{ skill: barOf(alone, EVERYTHING)?.skill, verdict: "better" },
      margin: barOf(alone, EVERYTHING)?.margin,
    })
  })

  it("says nothing of a slice with too few days, also when one day has nearly all of its events", () => {
    const few = madeUp(FEWEST_DAYS - 1, (truth) => truth)
    expect(lineOf(few, "coin_BTC")).toMatchObject({
      ...{ bar: null, verdict: "unclear", days: FEWEST_DAYS - 1 },
    })
    const uneven = [
      ...madeUp(1, (truth) => truth, { events: 2_000 }),
      ...madeUp(20, (truth) => truth, { events: 4 }).slice(1),
    ]
    expect(lineOf(uneven, "coin_BTC")).toMatchObject({
      ...{ margin: null, bar: null, verdict: "unclear", days: 20 },
    })
  })

  it("does not call bolder odds better while nearly nothing ended against the likelier side", () => {
    const days = (upsets: number) =>
      Array.from({ length: 20 }, (_, n) => {
        const closeTs = FIRST + n * DAY + DAY / 2
        const rows = Array.from({ length: 100 }, (_, event) =>
          row({
            ...{ event: `${n}-${event}`, closeTs, ts: closeTs - MINUTE },
            ...{ kalshi: 0.992, ours: 0.995 - 0.0001 * (n % 3) },
            won: event === 0 && n < upsets ? 0 : 1,
          })
        )
        return { day: skillDayOf(closeTs), sums: skillDay(rows) }
      })
    const none = lineOf(days(0), "price_99_100")
    // By the days alone nobody could be surer.
    expect(none.skill).toBeGreaterThan(20 * (none.margin ?? Infinity))
    expect(none).toMatchObject({ bar: null, verdict: "unclear" })
    expect(lineOf(days(9), "price_99_100").bar).toBeNull()
    expect(lineOf(days(10), "price_99_100").bar).not.toBeNull()
  })

  // Counted in runs and not in slices: whoever reads the table sees all 21 at once.
  it.each([
    ["few days", { days: 5, isUneven: false, isBolder: false }],
    [
      "few days, each time the bolder odds",
      { days: 7, isUneven: false, isBolder: true },
    ],
    [
      "a few large days among small ones",
      { days: 10, isUneven: true, isBolder: false },
    ],
    ["four weeks of both", { days: 28, isUneven: true, isBolder: true }],
  ])(
    "finds nothing in odds that are as wrong as the price: %s",
    (_, about) => {
      const runs = 40
      const wrong = Array.from({ length: runs }, (_, seed) =>
        skillBoard(asWrong(seed, about)).some(
          ({ id, verdict }) =>
            id !== EVERYTHING && (verdict === "better" || verdict === "worse")
        )
      ).filter(Boolean).length
      expect(wrong / runs).toBeLessThanOrEqual(0.05)
    },
    // A busy machine takes many times as long.
    30_000
  )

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
