import { describe, expect, it } from "vitest"

import { CONTRACT, DOLLAR } from "../units"
import { STATEMENT_DEFAULT, statementOf } from "./statement"
import type { AccountLedger, LedgerFill } from "./statement-cash"

/** Noon in New York on a day of December 2026. */
const noon = (day: number, minutes = 0): number =>
  Date.UTC(2026, 11, day, 17, minutes)

let next = 0
const fill = (more: Partial<LedgerFill>): LedgerFill => ({
  ...{ id: `f${(next += 1)}`, orderId: `o${next}`, ticker: "KXBTC15M-A" },
  ...{ book: "bid", price: 4_000, qty: 10 * CONTRACT, fee: 0, maker: false },
  ...{ ts: noon(30), subaccount: null, by: "bot" },
  ...more,
})

/**
 * A deposit of $100 on the 20th. The bot wins $6 on the 29th (A), loses $4 on the 30th (B)
 * and sells C on the 30th for $1.50 more than it paid. The owner wins $7 by hand on the
 * 30th (D). Today's cash is what all of that leaves.
 */
const LEDGER: AccountLedger = {
  transfers: [
    {
      ...{ id: "d1", kind: "deposit", ts: noon(20), amount: 100 * DOLLAR },
      ...{ fee: 0, method: "ach", state: "done" },
    },
  ],
  fills: [
    fill({ ticker: "KXBTC15M-A", ts: noon(29) }),
    fill({ ticker: "KXBTC15M-B", ts: noon(30) }),
    fill({ ticker: "KXBTCD-C", ts: noon(30, 1), fee: 0.1 * DOLLAR }),
    fill({ ticker: "KXBTCD-C", ts: noon(30, 5), book: "ask", price: 5_600 }),
    fill({
      ...{ ticker: "KXETH15M-D", ts: noon(30, 2), by: "manual" },
      ...{ book: "ask", price: 7_000 },
    }),
  ],
  settlements: [
    {
      ...{ ticker: "KXBTC15M-A", ts: noon(29, 15), result: "yes" },
      paid: 10 * DOLLAR,
    },
    {
      ...{ ticker: "KXBTC15M-B", ts: noon(30, 15), result: "no" },
      paid: 0,
    },
  ],
  ends: { "KXETH15M-D": { result: "no", ts: noon(30, 15) } },
  cash: (100 + 6 - 4 + 1.5 + 7) * DOLLAR,
}

const DAY = { from: "2026-12-30", to: "2026-12-30" }

describe("the statement of a period", () => {
  it("leaves out by default what was placed by hand, and every amount of cash", () => {
    const made = statementOf(LEDGER, { ...DAY, ...STATEMENT_DEFAULT })
    expect(made.trades.map(({ ticker, pnl, by }) => [ticker, pnl, by])).toEqual(
      [
        ["KXBTC15M-B", -4 * DOLLAR, "bot"],
        ["KXBTCD-C", 1.5 * DOLLAR, "bot"],
      ]
    )
    expect(made.confirms.map(({ ticker, action }) => [ticker, action])).toEqual(
      [
        ["KXBTC15M-B", "buy"],
        ["KXBTCD-C", "buy"],
        ["KXBTCD-C", "sell"],
      ]
    )
    expect(made.leftOut).toEqual({ confirms: 1, trades: 1 })
    expect(made.tellsManual).toBe(true)
    expect(made.cash).toBeNull()
    expect(made.ledger).toBeNull()
    expect(made.confirms.every(({ balance }) => balance === null)).toBe(true)
    expect(JSON.stringify(made)).not.toContain(String(110.5 * DOLLAR))
  })

  it("counts a market that was sold again as one trade of what was bought", () => {
    const made = statementOf(LEDGER, { ...DAY, ...STATEMENT_DEFAULT })
    expect(made.trades[1]).toMatchObject({
      ...{ side: "yes", qty: 10 * CONTRACT, price: 4_000, paid: 4 * DOLLAR },
      ...{ fees: 0.1 * DOLLAR, result: null },
    })
    expect(made.stats).toMatchObject({
      ...{ settled: 2, wins: 1, losses: 1, net: -2.5 * DOLLAR },
      fees: 0.1 * DOLLAR,
    })
    expect(made.days).toMatchObject([{ day: "2026-12-30", net: -2.5 * DOLLAR }])
    expect(made.fall?.amount).toBe(4 * DOLLAR)
  })

  it("holds the period against the one before it", () => {
    const made = statementOf(LEDGER, { ...DAY, ...STATEMENT_DEFAULT })
    expect(made.pulse.before).toEqual({ from: "2026-12-29", to: "2026-12-29" })
    expect(made.pulse.metrics.profit).toMatchObject({
      ...{ value: -2.5 * DOLLAR, before: 6 * DOLLAR, verdict: "worse" },
    })
  })

  it("counts the trades by hand when asked, each kind of contract by itself", () => {
    const made = statementOf(LEDGER, { ...DAY, manual: true, balances: false })
    expect(made.trades.map(({ ticker, by }) => [ticker, by])).toContainEqual([
      "KXETH15M-D",
      "manual",
    ])
    expect(made.leftOut).toEqual({ confirms: 0, trades: 0 })
    expect(made.stats.net).toBe(4.5 * DOLLAR)
    expect(made.series).toEqual([
      {
        ...{ series: "KXETH15M", trades: 1, wins: 1, losses: 0 },
        ...{ paid: 3 * DOLLAR, fees: 0, net: 7 * DOLLAR },
      },
      {
        ...{ series: "KXBTCD", trades: 1, wins: 1, losses: 0 },
        ...{ paid: 4 * DOLLAR, fees: 0.1 * DOLLAR, net: 1.5 * DOLLAR },
      },
      {
        ...{ series: "KXBTC15M", trades: 1, wins: 0, losses: 1 },
        ...{ paid: 4 * DOLLAR, fees: 0, net: -4 * DOLLAR },
      },
    ])
  })

  it("shows the cash of the period with every line, those by hand too", () => {
    const made = statementOf(LEDGER, { ...DAY, manual: false, balances: true })
    expect(made.cash).toEqual({
      ...{ opening: 106 * DOLLAR, closing: 110.5 * DOLLAR },
      ...{ deposits: 0, depositFees: 0, withdrawals: 0, credits: 0 },
      ...{ trading: 4.5 * DOLLAR, fees: 0.1 * DOLLAR, unexplained: 0 },
      ...{ interest: 0, moves: 0, started: 0, unexplainedBefore: 0 },
    })
    expect(made.ledger?.map(({ kind }) => kind)).toEqual([
      ...["trade", "trade", "trade", "trade"],
      ...["settlement", "settlement"],
    ])
    expect(made.ledger?.at(-1)?.balance).toBe(110.5 * DOLLAR)
    // The trades and confirmations still leave out what was placed by hand.
    expect(made.confirms).toHaveLength(3)
    expect(made.confirms[0]?.balance).toBe(102 * DOLLAR)
  })

  it("begins with the first line of the account when no day is named", () => {
    const made = statementOf(LEDGER, {
      ...{ from: null, to: "2026-12-31", manual: true, balances: true },
    })
    expect(made.period).toEqual({ from: "2026-12-20", to: "2026-12-31" })
    expect(made.cash).toMatchObject({
      ...{ opening: 0, closing: 110.5 * DOLLAR, deposits: 100 * DOLLAR },
      trading: 10.5 * DOLLAR,
    })
    expect(made.pulse.before).toBeNull()
    expect(made.stats.net).toBe(10.5 * DOLLAR)
  })

  it("names what a deposit lost on its way in, so that the cash adds up", () => {
    const made = statementOf(
      {
        ...LEDGER,
        transfers: LEDGER.transfers.map((one) => ({ ...one, fee: 2 * DOLLAR })),
        cash: (LEDGER.cash ?? 0) - 2 * DOLLAR,
      },
      { from: null, to: "2026-12-31", manual: true, balances: true }
    )
    expect(made.cash).toMatchObject({
      ...{ opening: 0, deposits: 100 * DOLLAR, depositFees: 2 * DOLLAR },
      ...{ trading: 10.5 * DOLLAR, closing: 108.5 * DOLLAR, unexplained: 0 },
    })
    expect(made.ledger?.[0]).toMatchObject({
      ...{ kind: "deposit", amount: 100 * DOLLAR, fee: 2 * DOLLAR },
      ...{ cash: 98 * DOLLAR, balance: 98 * DOLLAR },
    })
  })

  it("leaves nothing out when the exchange cannot say who placed an order", () => {
    const made = statementOf(
      { ...LEDGER, fills: LEDGER.fills.map((one) => ({ ...one, by: null })) },
      { ...DAY, ...STATEMENT_DEFAULT }
    )
    expect(made.tellsManual).toBe(false)
    expect(made.trades).toHaveLength(3)
    expect(made.leftOut).toEqual({ confirms: 0, trades: 0 })
  })

  it("is empty for a period without a line", () => {
    const made = statementOf(LEDGER, {
      ...{ from: "2026-11-01", to: "2026-11-30", manual: true, balances: true },
    })
    expect(made.trades).toEqual([])
    expect(made.confirms).toEqual([])
    expect(made.stats.settled).toBe(0)
    expect(made.cash).toMatchObject({ opening: 0, closing: 0, trading: 0 })
  })
})
