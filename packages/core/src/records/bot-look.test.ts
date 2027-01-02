import { describe, expect, it } from "vitest"

import { createRandom } from "../math/random"
import { CENT, CONTRACT, DOLLAR } from "../units"
import { averageOf, lookAt } from "./bot-look"
import type { LookedRun } from "./bot-look"
import { pairsOf, WITHIN_PAIRS } from "./bot-pairs"
import { runOf, seriesOf, START, DAY, WEEK, WINDOW } from "./testing-runs"
import type { Bought } from "./testing-runs"

const look = (runs: readonly LookedRun[], isOpen = true) =>
  lookAt(runs, WEEK, () => isOpen, createRandom(1))

describe("lookAt", () => {
  it("adds up what the orders paid above the offer they saw, and what it was worth later", () => {
    const { all, favorites, strategies } = look([
      runOf("r", [
        { at: 0, offer: 80, paid: 81, later: 84, result: "yes" },
        { at: 1, offer: 80, paid: 80, later: 79, result: "no" },
        { at: 2, offer: 40, paid: 42, later: 42, result: "yes" },
        { at: 3, offer: 75, paid: null },
      ]),
    ])
    expect(all).toMatchObject({
      ...{ orders: 4, filled: 3, contracts: 30 * CONTRACT },
      overSeen: { count: 3, moments: 3 },
      ...{ priceAfter: { both_sides: 3, not_seen: 0 }, waiting: 0 },
      made: { trades: 3, days: 1 },
      pnl: 10 * (19 - 80 + 58) * CENT * CONTRACT,
    })
    expect(all.overSeen?.average).toBeCloseTo(1 * CENT, 9)
    expect(all.gain3m?.average).toBeCloseTo((2 / 3) * CENT, 9)
    expect(favorites).toMatchObject({ orders: 3, filled: 2 })
    expect(favorites.overSeen?.average).toBeCloseTo(0.5 * CENT, 9)
    expect(strategies).toEqual([{ hash: "one", ...all }])
  })

  it("counts a strategy that got out on the other side as its replay does, and never two strategies", () => {
    const yes = { at: 0, offer: 40, paid: 40, result: "yes" } as const
    const no = { ...yes, side: "no", offer: 50, paid: 50 } as const
    const made = (hash: string) =>
      look([
        runOf("r", [yes]),
        runOf("s", [no], { legs: [{ id: null, hash, trades: () => true }] }),
      ]).all.made
    // Each pair made 10¢: one contract that was held and sold, or two that were held.
    expect(made("one")).toMatchObject({ trades: 1, average: 10 * CENT })
    expect(made("two")).toMatchObject({ trades: 2, average: 5 * CENT })
  })

  it("reads a purchase of NO in the price of NO", () => {
    const { all, book } = look([
      runOf("r", [
        { at: 0, side: "no", offer: 80, paid: 81, later: 85, onOffer: 4 },
      ]),
    ])
    expect(all.overSeen?.average).toBeCloseTo(1 * CENT, 9)
    expect(all.gain3m?.average).toBeCloseTo(4 * CENT, 9)
    expect(book).toEqual({ taken: 10 * CONTRACT, onOffer: 4 * CONTRACT })
  })

  it("tells no price after a signal where the series waits for a test, and counts those orders", () => {
    const run = runOf("r", [{ at: 0, offer: 80, paid: 80, later: 90 }])
    expect(look([run], false).all).toMatchObject({
      ...{ gain3m: null, waiting: 1, priceAfter: { both_sides: 0 } },
      overSeen: { average: 0 },
    })
  })

  it("counts orders that bought something and have no price afterwards", () => {
    const { all, book } = look([
      runOf("r", [{ at: 0, offer: 80, paid: 79, maker: true, onOffer: 5 }]),
    ])
    expect(all).toMatchObject({ gain3m: null, priceAfter: { not_seen: 1 } })
    // An order that waited took nothing out of the book.
    expect(book).toBeNull()
  })

  it("tells a price that rests on an empty side apart from one that was quoted", () => {
    const { all } = look([
      runOf("r", [
        { at: 0, offer: 98, paid: 98, quote: [99.8, null] },
        { at: 1, offer: 98, paid: 98, later: 97 },
        { at: 2, offer: 98, paid: 98, quote: [94, null] },
      ]),
    ])
    expect(all.priceAfter).toEqual({
      ...{ both_sides: 1, empty_side_filled_in: 1, empty_side_left_out: 1 },
      ...{ market_closed: 0, not_seen: 0 },
    })
    expect(all.gain3m?.average).toBeCloseTo(0.45 * CENT, 9)
    expect(all.gain3mBothSides?.average).toBeCloseTo(-1 * CENT, 9)
  })

  it("takes the sale that waits at the target for no purchase", () => {
    const { all, days, favorites } = look([
      runOf("r", [{ at: 0, offer: 80, paid: 80, target: 84, later: 84 }]),
    ])
    expect(all).toMatchObject({
      ...{ orders: 1, filled: 1, contracts: 10 * CONTRACT },
      ...{ overSeen: { average: 0, count: 1 }, gain3m: { count: 1 } },
      pnl: 10 * 4 * CENT * CONTRACT,
    })
    expect(all.gain3m?.average).toBeCloseTo(4 * CENT, 9)
    expect(favorites.orders).toBe(1)
    expect(days).toMatchObject([{ signals: 1, orders: 1, filled: 1 }])
  })

  it("lets luck win as often as the price with its fee says", () => {
    const won = Array.from({ length: 5 }, (_, at) => ({
      ...{ at, offer: 50, paid: 50, fee: 10, result: "yes" as const },
    }))
    expect(look([runOf("r", won)]).luck).toBeCloseTo(0.6 ** 5, 2)
  })

  it("lets luck sell at the target as often as a fair price gets there", () => {
    const sold = { at: 0, offer: 4, paid: 4, target: 10 }
    expect(look([runOf("r", [sold])]).luck).toBeCloseTo(0.4, 1.5)
    const no = { ...sold, side: "no" as const }
    expect(look([runOf("r", [no])]).luck).toBeCloseTo(0.4, 1.5)
  })

  it("closes a trade whose signal is missing with what settles on the same number", () => {
    // Bought just before midnight, and the contract closes in the day after the look.
    const late = { at: 7 * 96, offer: 50, paid: 50 }
    const [whole, missing] = [
      runOf("a", [late]),
      runOf("b", [{ ...late, unlogged: true }]),
    ]
    const span = { fromTs: START, toTs: START + 7 * DAY + 600_000 }
    const openOf = (...runs: LookedRun[]) =>
      lookAt(runs, span, () => true, createRandom(1)).open
    expect(openOf(whole)).toBe(0)
    expect(openOf(whole, missing)).toBe(0)
    // With nothing beside it the last fill is all there is.
    expect(openOf(missing)).toBe(1)
  })

  it("has the growth of a day that the bot was on, and the chance of luck beside it", () => {
    const won = Array.from({ length: 5 }, (_, at) => ({
      ...{ at, offer: 50, paid: 50, result: "yes" as const },
    }))
    const { growth, luck, daysOn, open } = look([runOf("r", won)])
    expect(daysOn).toBe(2)
    expect(growth).toMatchObject({ results: 5, unknown: 0, pnl: 25 * DOLLAR })
    expect(growth.log).toBeCloseTo((5 * Math.log(1.005)) / 2, 12)
    expect(growth.timesAWeek).toBeCloseTo(1.005 ** (5 * 3.5), 9)
    expect(luck).toBeCloseTo(1 / 32, 2)
    expect(open).toBe(0)
  })

  it("takes a bot that ran for some minutes for one of a whole day", () => {
    const run = runOf("r", [{ at: 0, offer: 50, paid: 50, result: "yes" }], {
      toTs: START + WINDOW,
    })
    expect(look([run]).growth.log).toBeCloseTo(Math.log(1.005), 12)
  })

  it("leaves out what closes outside the days, and counts each day by the close", () => {
    const { days, all, open } = look([
      runOf("r", [
        { at: -1, offer: 50, paid: 50, result: "yes" },
        { at: 0, offer: 50, paid: 50 },
        { at: 1, offer: 50, paid: null, refused: true },
        { at: 95, offer: 50, paid: null },
        { at: 7 * 96, offer: 50, paid: 50 },
      ]),
    ])
    // The window before the first has closed at the very start of the first day, and that is in it.
    expect(all.filled).toBe(2)
    expect(open).toBe(1)
    expect(days).toEqual([
      {
        ...{ day: "2026-01-05", signals: 3, orders: 2, filled: 2, refused: 1 },
      },
      {
        ...{ day: "2026-01-06", signals: 1, orders: 1, filled: 0, refused: 0 },
      },
    ])
  })

  it("says nothing where nothing was traded", () => {
    expect(look([])).toMatchObject({
      ...{ luck: null, open: 0, book: null, days: [], strategies: [] },
      all: { orders: 0, overSeen: null, gain3m: null, made: null, pnl: 0 },
    })
  })
})

describe("averageOf", () => {
  const at = (day: number, value: number, qty = 1) => ({
    ...{ closeTs: START + day * DAY, value, qty },
  })

  it("takes what closes on the same New York day for one observation", () => {
    const apart = averageOf([at(1, 0), at(2, 0), at(3, 4), at(4, 4)])
    const together = averageOf([at(1, 0), at(1.1, 0), at(2, 4), at(2.1, 4)])
    expect(apart).toMatchObject({ average: 2, count: 4, moments: 4, days: 4 })
    expect(together).toMatchObject({ average: 2, moments: 4, days: 2 })
    expect(together?.margin).toBeGreaterThan(5 * (apart?.margin ?? Infinity))
    expect(averageOf([at(1, 3), at(1.1, 5)])).toMatchObject({
      ...{ average: 4, moments: 2, days: 1, margin: null },
    })
    expect(averageOf([])).toBeNull()
  })

  it("has no margin where one day holds next to all of the contracts", () => {
    expect(averageOf([at(1, 0, 100), at(2, 4), at(3, 4)])).toMatchObject({
      ...{ days: 3, margin: null },
    })
  })
})

describe("pairsOf", () => {
  /** So many on each of six days. What the real one pays above 80¢ is `dearer`, by the number of the pair. */
  const pairs = (
    dearer: (n: number) => number,
    {
      count = 120,
      days = 6,
      more = {},
    }: { count?: number; days?: number; more?: Partial<Bought> } = {}
  ) => {
    const many = (paid: (n: number) => number, own = {}): Bought[] =>
      Array.from({ length: count }, (_, n) => ({
        at: 24 + (n % days) * 96 + Math.floor(n / days),
        ...{ offer: 80, paid: paid(n), ...own },
      }))
    const paper = runOf(
      "r",
      many(() => 80)
    )
    return pairsOf(
      [
        runOf(
          "m",
          many((n) => 80 + dearer(n), more)
        ),
      ],
      [paper],
      WEEK,
      seriesOf
    )
  }
  const near = (n: number): number => (n % 11 === 0 ? 0.2 : 0)

  it("says what real orders paid above paper, and when that is within the gate", () => {
    const found = pairs((n) => 0.1 + near(n))
    expect(found).toMatchObject({
      ...{ over: { count: 120, moments: 120, days: 6 }, isWithin: true },
      ...{ onlyFirst: { trades: 0 }, onlyOther: { trades: 0 } },
    })
    expect(found.over?.average).toBeCloseTo((0.1 + (0.2 * 11) / 120) * CENT, 6)
    expect(pairs((n) => 1 + near(n)).isWithin).toBe(false)
    // Above it, thirty pairs are enough. Five are not.
    expect(pairs((n) => 1 + near(n), { count: 30 }).isWithin).toBe(false)
    expect(pairs((n) => 1 + near(n), { count: 5, days: 5 }).isWithin).toBeNull()
  })

  it("calls nothing within the gate before a rare dear pair would have shown", () => {
    expect(WITHIN_PAIRS).toBe(100)
    expect(pairs(near, { count: 99 }).isWithin).toBeNull()
    expect(pairs(near, { count: 102 }).isWithin).toBe(true)
    expect(pairs(near, { days: 4 }).isWithin).toBeNull()
    // All at the same price: nothing varied, so there is no margin to go by.
    expect(pairs(() => 0).isWithin).toBeNull()
    expect(pairs(() => 0.1).isWithin).toBeNull()
  })

  it("wants the pairs at thirty moments, not only thirty pairs", () => {
    const legs = Array.from({ length: 10 }, (_, n) => ({
      ...{ id: `${n}`, hash: `h${n}`, trades: () => true },
    }))
    // Ten strategies that buy the same contract are ten pairs at one moment.
    const split = (run: LookedRun): LookedRun[] =>
      legs.map((leg) => ({ ...run, legs: [{ ...leg, id: null }] }))
    const twelve = (paid: (n: number) => number): LookedRun =>
      runOf(
        "r",
        Array.from({ length: 12 }, (_, n) => ({
          ...{ at: 24 + (n % 6) * 96 + Math.floor(n / 6) },
          ...{ offer: 80, paid: paid(n) },
        }))
      )
    const found = pairsOf(
      split(twelve((n) => 80 + near(n))),
      split(twelve(() => 80)),
      WEEK,
      seriesOf
    )
    expect(found).toMatchObject({
      ...{ over: { count: 120, moments: 12, days: 6 }, isWithin: null },
    })
  })

  it("shows the fee and the way of buying, which the price alone hides", () => {
    const waited = (n: number) => pairs(near, { count: n, more: { fee: 0.6 } })
    const took = waited(12)
    expect(took.over?.average).toBeCloseTo((0.2 * 2 * CENT) / 12, 6)
    expect(took.overWithFee?.average).toBeCloseTo((0.6 + 0.4 / 12) * CENT, 6)
    expect(took).toMatchObject({
      kinds: { bothTook: { count: 12 }, bothWaited: null, other: null },
      waited: { first: 0, other: 0 },
    })
    expect(pairs(near, { count: 12, more: { maker: true } })).toMatchObject({
      kinds: { bothTook: null, bothWaited: null, other: { count: 12 } },
      waited: { first: 1, other: 0 },
    })
    const both = runOf("r", [{ at: 0, offer: 80, paid: 80, maker: true }])
    expect(pairsOf([both], [both], WEEK, seriesOf).kinds).toMatchObject({
      ...{ bothTook: null, bothWaited: { count: 1 }, other: null },
    })
  })

  it("gives the pairs of each day, which several weeks add up from", () => {
    const { days, over } = pairs(near, { count: 12 })
    expect(days).toHaveLength(6)
    expect(days[0]).toMatchObject({ pairs: 2, moments: 2 })
    const sum = days.reduce((total, one) => total + one.sum, 0)
    expect(sum / 12).toBeCloseTo(over?.average ?? NaN, 9)
  })

  it("counts a trade as made by one alone only while the other traded that strategy there, and says what it made", () => {
    const own = runOf("m", [
      { at: 0, offer: 80, paid: 80, result: "yes" },
      { at: 1, offer: 80, paid: 80, result: "no" },
      { at: 2, offer: 80, paid: 80 },
    ])
    const alone = (more: Partial<LookedRun>) =>
      pairsOf([own], [runOf("r", [], more)], WEEK, seriesOf).onlyFirst
    expect(alone({})).toEqual({
      ...{ trades: 3, contracts: 30 * CONTRACT, open: 1 },
      pnl: 10 * (20 - 80) * CENT * CONTRACT,
    })
    expect(alone({ toTs: START + WINDOW }).trades).toBe(1)
    expect(alone({ legs: [] }).trades).toBe(0)
  })
})
