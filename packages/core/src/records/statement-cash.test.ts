import { describe, expect, it } from "vitest"

import { CONTRACT, DOLLAR } from "../units"
import { cashLinesOf } from "./statement-cash"
import type {
  AccountLedger,
  LedgerFill,
  LedgerTransfer,
} from "./statement-cash"

/** Noon in New York on 30 December 2026, and minutes after it. */
const NOON = Date.UTC(2026, 11, 30, 17)
const at = (minutes: number): number => NOON + minutes * 60_000

let next = 0
const fill = (more: Partial<LedgerFill>): LedgerFill => ({
  ...{ id: `f${(next += 1)}`, orderId: `o${next}`, ticker: "KXBTC15M-A" },
  ...{ book: "bid", price: 4_000, qty: 10 * CONTRACT, fee: 0, maker: false },
  ...{ ts: at(0), subaccount: null, by: "bot" },
  ...more,
})

const transfer = (more: Partial<LedgerTransfer>): LedgerTransfer => ({
  ...{ id: "t", kind: "deposit", ts: at(-60), amount: 100 * DOLLAR, fee: 0 },
  ...{ method: "ach", state: "done" },
  ...more,
})

const ledgerOf = (more: Partial<AccountLedger>): AccountLedger => ({
  ...{ fills: [], settlements: [], ends: {}, transfers: [], cash: null },
  ...more,
})

describe("the cash of an account, line by line", () => {
  it("follows a deposit, a purchase and the market that paid, and ends at today's cash", () => {
    const { lines, unexplained } = cashLinesOf(
      ledgerOf({
        transfers: [transfer({})],
        fills: [fill({ fee: 70_000 })],
        settlements: [
          {
            ...{ ticker: "KXBTC15M-A", ts: at(15), result: "yes" },
            paid: 10 * DOLLAR,
          },
        ],
        cash: 105_930_000,
      })
    )
    expect(
      lines.map(({ kind, cash, balance }) => [kind, cash, balance])
    ).toEqual([
      ["deposit", 100 * DOLLAR, 100 * DOLLAR],
      ["trade", -4_070_000, 95_930_000],
      ["settlement", 10 * DOLLAR, 105_930_000],
    ])
    expect(lines[1]).toMatchObject({
      ...{ action: "buy", side: "yes", price: 4_000, qty: 10 * CONTRACT },
      fee: 70_000,
    })
    expect(lines[2]).toMatchObject({ held: 10 * CONTRACT, result: "yes" })
    expect(unexplained).toBe(0)
  })

  it("calls the other side of what is held a sale, and pays it at once", () => {
    const { lines } = cashLinesOf(
      ledgerOf({
        fills: [
          fill({}),
          fill({ book: "ask", price: 5_500, ts: at(5), fee: 0.1 * DOLLAR }),
        ],
        ends: { "KXBTC15M-A": { result: "no", ts: at(15) } },
      })
    )
    // Nothing is held at the end, so the market pays nothing and gets no line.
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatchObject({
      ...{ action: "sell", side: "yes", price: 5_500, qty: 10 * CONTRACT },
      cash: 5.4 * DOLLAR,
    })
  })

  it("buys NO at a dollar less the YES price when nothing is held", () => {
    const { lines } = cashLinesOf(
      ledgerOf({ fills: [fill({ book: "ask", price: 7_000 })] })
    )
    expect(lines[0]).toMatchObject({
      ...{ action: "buy", side: "no", price: 3_000, cash: -3 * DOLLAR },
      balance: null,
    })
  })

  it("splits a fill that closes some and opens the rest", () => {
    const { lines } = cashLinesOf(
      ledgerOf({
        fills: [
          fill({ qty: 4 * CONTRACT }),
          fill({ book: "ask", price: 5_000, ts: at(1) }),
        ],
      })
    )
    // 4 of YES sold at 50 cents, and 6 of NO bought at 50 cents.
    expect(lines[1]?.cash).toBe(2 * DOLLAR - 3 * DOLLAR)
  })

  it("works out what a market paid when the list of settlements no longer has it", () => {
    const { lines } = cashLinesOf(
      ledgerOf({
        fills: [fill({ book: "ask", price: 7_000 })],
        ends: { "KXBTC15M-A": { result: "no", ts: at(15) } },
      })
    )
    expect(lines[1]).toMatchObject({
      ...{ kind: "settlement", ts: at(15), result: "no" },
      ...{ held: -10 * CONTRACT, cash: 10 * DOLLAR },
    })
  })

  it("does not set off one subaccount against another", () => {
    const { lines } = cashLinesOf(
      ledgerOf({
        fills: [
          fill({ subaccount: 1 }),
          fill({ subaccount: 2, book: "ask", price: 4_000, ts: at(1) }),
        ],
        ends: { "KXBTC15M-A": { result: "yes", ts: at(15) } },
      })
    )
    expect(lines[1]).toMatchObject({ action: "buy", side: "no" })
    // One of the two subaccounts is paid, whichever side wins.
    expect(lines[2]).toMatchObject({ held: 0, cash: 10 * DOLLAR })
  })

  it("moves no money for a payment that waits or failed, and names what nothing explains", () => {
    const { lines, unexplained } = cashLinesOf(
      ledgerOf({
        transfers: [
          transfer({ id: "a", fee: 2 * DOLLAR }),
          transfer({ id: "b", ts: at(-50), state: "waiting" }),
          transfer({
            ...{ id: "c", kind: "withdrawal", ts: at(-40) },
            ...{ amount: 30 * DOLLAR, fee: 2 * DOLLAR },
          }),
          transfer({
            id: "d",
            kind: "withdrawal",
            ts: at(-30),
            state: "failed",
          }),
          transfer({
            id: "e",
            kind: "credit",
            ts: at(-20),
            amount: 5 * DOLLAR,
          }),
        ],
        cash: 74 * DOLLAR,
      })
    )
    expect(lines.map(({ id, cash }) => [id, cash])).toEqual([
      // A deposit arrives less its fee. A withdrawal's fee is not taken off the cash.
      ["a", 98 * DOLLAR],
      ["b", 0],
      ["c", -30 * DOLLAR],
      ["d", 0],
      ["e", 5 * DOLLAR],
    ])
    expect(lines.at(-1)?.balance).toBe(74 * DOLLAR)
    expect(unexplained).toBe(1 * DOLLAR)
  })

  it("works out what a settlement paid when the exchange names no amount", () => {
    const { lines } = cashLinesOf(
      ledgerOf({
        fills: [fill({})],
        settlements: [
          {
            ...{ ticker: "KXBTC15M-A", ts: at(15), result: 2_500 },
            paid: null,
          },
        ],
      })
    )
    // A market that ended in between pays 25 cents for each YES.
    expect(lines[1]).toMatchObject({ cash: 2.5 * DOLLAR, fee: 0 })
  })
})
