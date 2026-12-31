import { describe, expect, it } from "vitest"

import type { Ending } from "../market"
import type { Fill } from "../orders"
import {
  openAccount,
  recordFill,
  recordResult,
  totalPnl,
} from "../risk/account"
import { createRandom } from "../testing/random"
import { CONTRACT, DOLLAR } from "../units"
import {
  mergeTallies,
  orderStats,
  tradeOf,
  tradeStats,
  type TradeTally,
} from "./bot-trades"

/** Ten contracts of YES at 50 cents with a fee of 20 cents: $4.80 when they win and -$5.20 when they lose. */
const tally = (
  ticker: string,
  ts: number,
  result: Ending | null,
  changes: Partial<TradeTally> = {}
): TradeTally => ({
  ticker,
  ts,
  result,
  yesQty: 10 * CONTRACT,
  yesValue: 5 * DOLLAR,
  noQty: 0,
  noValue: 0,
  fees: 0.2 * DOLLAR,
  ...changes,
})
const NO_ONLY = {
  yesQty: 0,
  yesValue: 0,
  noQty: 10 * CONTRACT,
  noValue: 7 * DOLLAR,
}

describe("one trade", () => {
  it("wins a dollar a contract less what it cost, or loses that", () => {
    expect(tradeOf(tally("A", 1, "yes"))).toEqual({
      ticker: "A",
      ts: 1,
      side: "yes",
      qty: 1_000,
      paid: 5 * DOLLAR,
      price: 5_000,
      fees: 200_000,
      result: "yes",
      pnl: 4_800_000,
    })
    expect(tradeOf(tally("A", 1, "no")).pnl).toBe(-5_200_000)
    expect(tradeOf(tally("A", 1, null)).pnl).toBeNull()
  })

  it("brings its part in a market that was settled at $0.40", () => {
    // Ten YES for $5.00 pay $4.00. Ten NO for $3.00 pay $6.00. The fee is 20 cents.
    expect(tradeOf(tally("A", 1, 4_000))).toMatchObject({
      result: 4_000,
      pnl: -1_200_000,
    })
    expect(tradeOf(tally("A", 1, 4_000, NO_ONLY)).pnl).toBe(2_800_000)
  })

  it("counts a sale of YES as a purchase of NO at the other price", () => {
    expect(tradeOf(tally("A", 1, "no", NO_ONLY))).toMatchObject({
      side: "no",
      paid: 3 * DOLLAR,
      price: 3_000,
      pnl: 6_800_000,
    })
  })

  it("counts what was bought, and not the sale that closed it", () => {
    // Ten YES at 40 cents, sold at a stop of 10 cents. The sale stands as NO contracts.
    const sale = { noQty: 10 * CONTRACT, noValue: 1 * DOLLAR }
    const closed = { yesQty: 0, yesValue: 0, ...sale }
    expect(
      tradeOf(
        tally("A", 1, "no", {
          ...{ yesValue: 4 * DOLLAR, fees: 0, ...sale, closed },
        })
      )
    ).toMatchObject({
      side: "yes",
      qty: 10 * CONTRACT,
      paid: 4 * DOLLAR,
      price: 4_000,
      pnl: -3 * DOLLAR,
    })
  })

  it("lets a sale stand for itself in a run that bought nothing of the market", () => {
    const sale = { noQty: 10 * CONTRACT, noValue: 1 * DOLLAR }
    const only = tradeOf(
      tally("A", 1, "no", {
        ...{ yesQty: 0, yesValue: 0, fees: 0, ...sale },
        closed: { yesQty: 0, yesValue: 0, ...sale },
      })
    )
    expect(only).toMatchObject({
      side: "no",
      qty: 10 * CONTRACT,
      paid: 9 * DOLLAR,
      pnl: 1 * DOLLAR,
    })
  })

  it("brings what the bot's own books say, whatever was bought and sold", () => {
    const random = createRandom(7)
    const below = (limit: number) => Math.floor(random.uniform() * limit)
    for (let round = 0; round < 200; round++) {
      const result: Ending =
        below(3) === 0 ? 1 + below(9_999) : below(2) === 0 ? "yes" : "no"
      const fills = Array.from({ length: 1 + below(8) }, (_, n): Fill => ({
        id: `f${n}`,
        orderId: "o",
        clientId: "c",
        ticker: "A",
        book: below(2) === 0 ? "bid" : "ask",
        price: 100 + below(9_800),
        qty: 1 + below(5_000),
        maker: false,
        fee: below(100_000),
        ts: n + 1,
      }))
      const books = recordResult(
        fills.reduce(recordFill, openAccount(0)),
        "A",
        result,
        99
      )
      const of = (book: Fill["book"]) => fills.filter((f) => f.book === book)
      const qty = (some: Fill[]) => some.reduce((sum, f) => sum + f.qty, 0)
      const value = (some: Fill[]) =>
        some.reduce((sum, f) => sum + f.price * f.qty, 0)
      const trade = tradeOf({
        ticker: "A",
        ts: 1,
        result,
        yesQty: qty(of("bid")),
        yesValue: value(of("bid")),
        noQty: qty(of("ask")),
        noValue: value(of("ask")),
        fees: fills.reduce((sum, f) => sum + f.fee, 0),
      })
      expect(trade.pnl).toBe(totalPnl(books))
    }
  })

  it("is one trade when two runs bought the same market", () => {
    const [both, ...rest] = mergeTallies([
      tally("A", 1, null),
      tally("A", 4, "yes", NO_ONLY),
    ])
    expect(rest).toEqual([])
    expect(both).toEqual({
      ticker: "A",
      ts: 4,
      result: "yes",
      yesQty: 1_000,
      yesValue: 5 * DOLLAR,
      noQty: 1_000,
      noValue: 7 * DOLLAR,
      fees: 400_000,
    })
  })
})

describe("the record", () => {
  it("is empty without a trade, and divides nothing by nothing", () => {
    expect(tradeStats([])).toMatchObject({
      settled: 0,
      winRate: null,
      lossRate: null,
      neededWinRate: null,
      returnOnPaid: null,
      averageWin: null,
      profitFactor: null,
      best: null,
      worst: null,
      largestPaid: null,
      streak: null,
    })
  })

  it("counts wins, losses and what they brought, whatever the order they come in", () => {
    const stats = tradeStats(
      [
        tally("E", 5, null),
        tally("D", 4, "yes"),
        tally("A", 1, "no"),
        tally("C", 3, "yes"),
        tally("B", 2, "no", NO_ONLY),
      ].map(tradeOf)
    )
    expect(stats).toMatchObject({
      settled: 4,
      wins: 3,
      losses: 1,
      even: 0,
      waiting: 1,
      winRate: 0.75,
      lossRate: 0.25,
      paid: 18 * DOLLAR,
      fees: 800_000,
      net: 11_200_000,
      averageWin: 5_466_667,
      averageLoss: 5_200_000,
      averagePaid: 4.5 * DOLLAR,
      largestPaid: 5 * DOLLAR,
      best: { ticker: "B" },
      worst: { ticker: "A" },
      streak: { kind: "win", count: 3 },
      longestWins: 3,
      longestLosses: 1,
      bySide: { yes: { settled: 3, wins: 2 }, no: { settled: 1, wins: 1 } },
      byPrice: { low: { settled: 1 }, middle: { settled: 3 } },
    })
    expect(stats.returnOnPaid).toBeCloseTo(11.2 / 18, 9)
    expect(stats.profitFactor).toBeCloseTo(16.4 / 5.2, 9)
    expect(stats.neededWinRate).toBeCloseTo(5.2 / (5.2 + 5.466667), 6)
  })

  it("has a profit factor from the first win on, and it survives JSON", () => {
    const factor = (...results: Ending[]) => {
      const stats = tradeStats(
        results.map((result, n) => tradeOf(tally(`T${n}`, n, result)))
      )
      const { won, profitFactor } = JSON.parse(
        JSON.stringify(stats)
      ) as typeof stats
      return { won, profitFactor }
    }
    expect(factor("yes", "yes")).toEqual({
      won: 9.6 * DOLLAR,
      profitFactor: "endless",
    })
    expect(factor("no")).toEqual({ won: 0, profitFactor: 0 })
    // Settled at 52 cents, ten contracts pay back their $5.00 and the fee: nothing won, nothing lost.
    expect(factor(5_200)).toEqual({ won: 0, profitFactor: null })
    expect(factor("yes", "no").profitFactor).toBeCloseTo(4.8 / 5.2, 9)
  })

  it("adds the orders of several runs up", () => {
    const run = {
      sent: 4,
      filled: 2,
      partly: 1,
      unfilled: 1,
      open: 0,
      qty: 400,
      filledQty: 300,
    }
    expect(orderStats([run, run])).toMatchObject({ sent: 8, fillRate: 0.75 })
    expect(orderStats([]).fillRate).toBeNull()
  })
})
