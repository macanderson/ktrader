import { describe, expect, it } from "vitest"

import { SIGNAL_GENESIS } from "../bot"
import type { SignalEntry } from "../bot"
import { planFor } from "../bot"
import type { Ending } from "../market"
import { runLedger } from "../records/run-ledger"
import type { LedgerFill } from "../records/run-ledger"
import { LEARNED_ODDS } from "../rules/learned-odds"
import { CENT, CONTRACT, DOLLAR } from "../units"
import { eventOf, GROWTH_GOAL, growthOf, timesAWeekOf } from "./growth"

const RUN = "mrun1"
const START = Date.UTC(2026, 0, 5)
const WINDOW = 15 * 60_000

/** One result of the day: YES at 50 cents without a fee, for `stake` dollars out of an account that is worth `worth` dollars. */
interface Bought {
  stake: number
  worth: number | undefined
  result: Ending
  leg?: string
  /** The number of the window. Two of one number are of one result. */
  at: number
}

const tickerOf = (at: number): string => `KXMADEUP-W${at}-00`

function growthFrom(bought: readonly Bought[]) {
  const fills: LedgerFill[] = []
  const signals: SignalEntry[] = []
  const results = new Map<string, Ending>()
  bought.forEach(({ stake, worth, result, leg, at }, n) => {
    const ticker = tickerOf(at)
    const ts = START + at * WINDOW + n
    const clientId = `${RUN}-${leg ? `${leg}-` : ""}${ticker}-${n}`
    const [price, qty] = [50 * CENT, stake * 2 * CONTRACT]
    results.set(ticker, result)
    fills.push({
      ...{ runId: RUN, clientId, ticker, book: "bid", price, qty, fee: 0, ts },
      isSale: false,
    })
    signals.push({
      ...{ seq: n + 1, prev: SIGNAL_GENESIS, hash: SIGNAL_GENESIS },
      line: {
        ...{ kind: "signal", ts, runId: RUN, ticker, side: "yes" },
        ...(leg && { leg }),
        closeTs: START + (at + 1) * WINDOW,
        reason: "Cheap.",
        quote: { ts, bid: 49 * CENT, bidQty: qty, ask: price, askQty: qty },
        ...{ book: null, model: 0.6, blended: 0.6, index: null },
        ...(worth !== undefined && { worth: worth * DOLLAR }),
        order: { clientId, book: "bid", price, qty, expiresTs: ts + 2_000 },
        refused: null,
      },
    })
  })
  const legs = [...new Set(bought.flatMap(({ leg }) => leg ?? []))]
  const plan =
    legs.length === 0
      ? planFor(LEARNED_ODDS)
      : {
          kind: "set" as const,
          legs: legs.map((id) => ({ id, rule: LEARNED_ODDS, markets: [] })),
        }
  const trades = runLedger({
    ...{ runId: RUN, fills, signals, results },
    plans: new Map([[RUN, plan]]),
  })
  return growthOf([{ trades, signals, legName: (leg) => leg ?? "one" }])
}

describe("growthOf", () => {
  it("adds up the logs of what each result made of the account", () => {
    const growth = growthFrom([
      { at: 0, stake: 10, worth: 100, result: "yes" },
      { at: 1, stake: 11, worth: 110, result: "no" },
      { at: 2, stake: 10, worth: 99, result: "yes" },
    ])
    const log = Math.log(110 / 100) + Math.log(99 / 110) + Math.log(109 / 99)
    expect(growth.log).toBeCloseTo(log, 12)
    // $100 became $109.
    expect(growth.share).toBeCloseTo(0.09, 12)
    expect(growth.timesAWeek).toBeCloseTo(1.09 ** 7, 10)
    expect(growth).toMatchObject({ results: 3, unknown: 0, pnl: 9 * DOLLAR })
  })

  it("is the same for a day with a withdrawal in its middle", () => {
    const day = (worthAfter: (worth: number) => number) =>
      growthFrom([
        { at: 0, stake: 10, worth: 100, result: "yes" },
        { at: 1, stake: 11, worth: 110, result: "no" },
        // The money goes out here. The stake stays a tenth of the account.
        ...(["yes", "yes", "no"] as const).map((result, n) => {
          const worth = worthAfter([100, 110, 121][n] ?? 0)
          return { at: 2 + n, stake: worth / 10, worth, result }
        }),
      ])
    const [kept, taken, paidIn] = [
      day((worth) => worth),
      day((worth) => worth / 2),
      day((worth) => worth * 3),
    ]
    expect(taken.pnl).not.toBe(kept.pnl)
    for (const other of [taken, paidIn]) {
      expect(other.log).toBeCloseTo(kept.log ?? NaN, 12)
      expect(other.share).toBeCloseTo(kept.share ?? NaN, 12)
      expect(other.legs[0]?.log).toBeCloseTo(kept.log ?? NaN, 12)
    }
  })

  it("takes all orders on one result together, by leg and in all", () => {
    const growth = growthFrom([
      { at: 0, stake: 10, worth: 100, result: "yes", leg: "a" },
      { at: 0, stake: 5, worth: 100, result: "yes", leg: "b" },
      { at: 0, stake: 5, worth: 100, result: "yes", leg: "a" },
      { at: 1, stake: 12, worth: 120, result: "no", leg: "b" },
    ])
    expect(growth.log).toBeCloseTo(Math.log(1.2) + Math.log(0.9), 12)
    expect(growth.results).toBe(2)
    expect(growth.legs).toMatchObject([
      { leg: "a", results: 1, pnl: 15 * DOLLAR },
      { leg: "b", results: 2, pnl: -7 * DOLLAR },
    ])
    expect(growth.legs[0]?.log).toBeCloseTo(Math.log(1.15), 12)
    expect(growth.legs[1]?.log).toBeCloseTo(Math.log(1.05) + Math.log(0.9), 12)
  })

  it("counts a result without a known worth and guesses nothing", () => {
    const old = { at: 0, stake: 10, worth: undefined, result: "yes" } as const
    expect(growthFrom([old])).toMatchObject({
      ...{ log: null, share: null, timesAWeek: null, results: 0, unknown: 1 },
      pnl: 10 * DOLLAR,
    })
    const both = growthFrom([
      old,
      { at: 1, stake: 10, worth: 100, result: "yes" },
    ])
    expect(both).toMatchObject({ results: 1, unknown: 1, pnl: 20 * DOLLAR })
    expect(both.log).toBeCloseTo(Math.log(1.1), 12)
  })

  it("says that a day without a result neither grew nor shrank, and that a lost account is gone", () => {
    expect(growthFrom([])).toMatchObject({ log: 0, share: 0, timesAWeek: 1 })
    const all = growthFrom([{ at: 0, stake: 100, worth: 100, result: "no" }])
    expect(all).toMatchObject({ log: -Infinity, share: -1, timesAWeek: 0 })
  })

  it("holds the goal that makes $1 thirty in a week", () => {
    expect(Math.exp(7 * GROWTH_GOAL)).toBeCloseTo(30, 0)
  })
})

it("names what settles on one number by the ticker without its strike", () => {
  expect(eventOf("KXBTC15M-26DEC281430-30")).toBe("KXBTC15M-26DEC281430")
  expect(eventOf("KXBTCD-26DEC2814-T98999.99")).toBe("KXBTCD-26DEC2814")
  expect(eventOf("PLAIN")).toBe("PLAIN")
})

it("says what a growth a day makes of a dollar in a week", () => {
  expect(timesAWeekOf(0.1)).toBeCloseTo(1.9487, 4)
  expect(timesAWeekOf(0)).toBe(1)
  expect(timesAWeekOf(-1)).toBe(0)
  const week = growthFrom([{ stake: 5, worth: 50, result: "yes", at: 0 }])
  expect(timesAWeekOf(week.share ?? 0)).toBeCloseTo(week.timesAWeek ?? 0, 10)
})
