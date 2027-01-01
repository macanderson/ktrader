import { describe, expect, it } from "vitest"

import { planFor, SIGNAL_GENESIS } from "../bot"
import type { SignalEntry, SignalLine } from "../bot"
import type { Ending, Side } from "../market"
import { createRandom } from "../math/random"
import { LEARNED_ODDS } from "../rules/learned-odds"
import { CENT, CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import { averageOf, lookAt } from "./bot-look"
import type { LookedRun } from "./bot-look"
import { pairsOf } from "./bot-pairs"
import { runLedger } from "./run-ledger"
import type { LedgerFill } from "./run-ledger"

const START = Date.UTC(2026, 0, 5)
const DAY = 86_400_000
const WINDOW = 900_000
const WEEK = { fromTs: START, toTs: START + 7 * DAY }
const SERIES = "KXMADEUP"
const seriesOf = (ticker: string): string => ticker.split("-")[0] ?? ""

interface Bought {
  /** The number of the window. */
  at: number
  side?: Side
  /** What the side costs in cents: the best offer at the signal, and the price paid. Null when nothing filled. */
  offer: number
  paid: number | null
  /** The price of the side in the middle, three minutes later. */
  later?: number
  result?: Ending
  maker?: boolean
  /** What the book had on offer there, in contracts. */
  onOffer?: number
  refused?: boolean
}

/** Ten contracts an order, no fees, out of an account of $1,000. */
function runOf(
  id: string,
  bought: readonly Bought[],
  more: Partial<LookedRun> = {}
): LookedRun {
  const lines: SignalLine[] = []
  const fills: LedgerFill[] = []
  const results = new Map<string, Ending>()
  for (const one of bought) {
    const { at, side = "yes", offer, paid, later, result, maker = false } = one
    const closeTs = START + (at + 1) * WINDOW
    const ts = closeTs - 600_000
    const ticker = `${SERIES}-W${at}-00`
    const clientId = `${id}-${ticker}-1`
    const qty = 10 * CONTRACT
    const yes = (cents: number): number =>
      side === "yes" ? cents * CENT : PRICE_ONE - cents * CENT
    const book = side === "yes" ? "bid" : "ask"
    const signal = lines.length + 1
    const sizes = [[yes(offer), (one.onOffer ?? 0) * CONTRACT]] as [
      number,
      number,
    ][]
    lines.push({
      ...{ kind: "signal", ts, runId: id, ticker, closeTs, side },
      reason: "Cheap.",
      quote: {
        ...{ ts, bidQty: 1, askQty: 1 },
        bid: side === "yes" ? yes(offer) - 2 * CENT : yes(offer),
        ask: side === "yes" ? yes(offer) : yes(offer) + 2 * CENT,
      },
      book:
        one.onOffer === undefined
          ? null
          : {
              ts,
              bids: side === "yes" ? [] : sizes,
              asks: side === "yes" ? sizes : [],
            },
      ...{ model: 0.9, blended: 0.9, index: null, worth: 1_000 * DOLLAR },
      order: one.refused
        ? null
        : { clientId, book, price: yes(offer), qty, expiresTs: null },
      refused: one.refused ? "Too late." : null,
    })
    if (result !== undefined) results.set(ticker, result)
    if (paid !== null) {
      const price = yes(paid)
      lines.push({
        ...{ kind: "fill", ts: ts + 1, signal, clientId, price, qty },
        ...{ fee: 0, maker, fillTs: ts + 1 },
      })
      fills.push({
        ...{ runId: id, clientId, ticker, book, price, qty, fee: 0 },
        ...{ ts: ts + 1, isSale: false },
      })
    }
    if (later !== undefined)
      lines.push({
        ...{ kind: "quote", ts: ts + 180_000, signal, ticker, why: null },
        afterMs: 180_000,
        quote: {
          ...{ ts, bid: yes(later), bidQty: 1, ask: yes(later), askQty: 1 },
        },
      })
  }
  const signals = lines.map((line, n): SignalEntry => ({
    ...{ seq: n + 1, prev: SIGNAL_GENESIS, hash: SIGNAL_GENESIS, line },
  }))
  return {
    ...{ fromTs: START, toTs: START + 2 * DAY, signals },
    legs: [{ id: null, hash: "one", trades: (series) => series === SERIES }],
    trades: runLedger({
      ...{ runId: id, fills, signals, results },
      plans: new Map([[id, planFor(LEARNED_ODDS)]]),
    }),
    ...more,
  }
}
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
      ...{ withoutPriceAfter: 0, waiting: 0 },
      made: { trades: 3, days: 1 },
      pnl: 10 * (19 - 80 + 58) * CENT * CONTRACT,
    })
    expect(all.overSeen?.average).toBeCloseTo(1 * CENT, 9)
    expect(all.gain3m?.average).toBeCloseTo((2 / 3) * CENT, 9)
    expect(favorites).toMatchObject({ orders: 3, filled: 2 })
    expect(favorites.overSeen?.average).toBeCloseTo(0.5 * CENT, 9)
    expect(strategies).toEqual([{ hash: "one", ...all }])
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
      ...{ gain3m: null, waiting: 1, withoutPriceAfter: 0 },
      overSeen: { average: 0 },
    })
  })

  it("counts orders that bought something and have no price afterwards", () => {
    const { all, book } = look([
      runOf("r", [{ at: 0, offer: 80, paid: 79, maker: true, onOffer: 5 }]),
    ])
    expect(all).toMatchObject({ gain3m: null, withoutPriceAfter: 1 })
    // An order that waited took nothing out of the book.
    expect(book).toBeNull()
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
  it("takes what closes at the same moment for one observation", () => {
    const at = (closeTs: number, value: number) => ({ closeTs, value, qty: 1 })
    const apart = averageOf([at(1, 0), at(2, 0), at(3, 4), at(4, 4)])
    const together = averageOf([at(1, 0), at(1, 0), at(2, 4), at(2, 4)])
    expect(apart).toMatchObject({ average: 2, count: 4, moments: 4 })
    expect(together).toMatchObject({ average: 2, count: 4, moments: 2 })
    expect(together?.margin).toBeGreaterThan(5 * (apart?.margin ?? Infinity))
    expect(averageOf([at(1, 3)])).toMatchObject({ average: 3, margin: null })
    expect(averageOf([])).toBeNull()
  })
})

describe("pairsOf", () => {
  const many = (paid: number, count = 40): Bought[] =>
    Array.from({ length: count }, (_, at) => ({
      ...{ at, offer: 80, paid: paid + (at % 2) / 10 },
    }))

  it("says what real orders paid above paper, and whether that is within the gate", () => {
    const pairs = (real: number, count?: number) =>
      pairsOf(
        [runOf("m", many(real, count))],
        [runOf("r", many(80))],
        WEEK,
        seriesOf
      )
    const near = pairs(80.1)
    expect(near.over).toMatchObject({ count: 40, moments: 40 })
    expect(near.over?.average).toBeCloseTo(0.1 * CENT, 6)
    expect(near).toMatchObject({ isWithin: true, onlyFirst: 0, onlyOther: 0 })
    expect(pairs(81)).toMatchObject({ isWithin: false })
    // Prices that differ by the same each time have no margin. A few of them still prove nothing.
    expect(pairs(80.1, 5)).toMatchObject({ isWithin: null, onlyOther: 35 })
  })

  it("counts a trade as made by one alone only while the other traded that strategy there", () => {
    const first = [runOf("m", many(80, 3))]
    const none = (more: Partial<LookedRun>) =>
      pairsOf(first, [runOf("r", [], more)], WEEK, seriesOf).onlyFirst
    expect(none({})).toBe(3)
    expect(none({ toTs: START + WINDOW })).toBe(1)
    expect(none({ legs: [] })).toBe(0)
  })
})
