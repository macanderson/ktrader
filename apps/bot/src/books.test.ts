import type { Order } from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import {
  openAccount,
  pnlOnDay,
  recordFill,
  recordResult,
  totalPnl,
} from "@ktrader/core/risk/account"
import { market, OPEN } from "@ktrader/core/sim/testing"
import { describe, expect, it } from "vitest"

import {
  flattenRequest,
  forgetMarkets,
  newRunAccount,
  positionMismatch,
  remainderFills,
  sharedMarkets,
  shareFill,
  shareResult,
} from "./books"
import type { Shares } from "./books"

const TICKER = "TEST-1"

const order = (changes: Partial<Order> = {}): Order => ({
  clientId: "one",
  ticker: TICKER,
  book: "bid",
  price: 5_500,
  qty: 3 * CONTRACT,
  tif: "gtc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: OPEN + 3_000,
  reason: "A test.",
  orderId: "x1",
  status: "filled",
  filledQty: 3 * CONTRACT,
  avgPrice: 5_000,
  fees: 52_500,
  createdTs: OPEN,
  updatedTs: OPEN + 1_000,
  error: null,
  ...changes,
})

describe("the fills that the exchange only reported as totals", () => {
  it("are none when every trade is in the books", () => {
    expect(
      remainderFills(order(), 3 * CONTRACT, {
        value: 15_000 * 100,
        fees: 52_500,
      })
    ).toEqual([])
  })

  it("bring the books to exactly the exchange's contracts, cash and fees", () => {
    // One contract at 49 cents is in the books. The exchange says three at 50.3333 on average.
    const reported = order({ avgPrice: 5_033.3333, fees: 52_000 })
    const fills = remainderFills(reported, CONTRACT, {
      value: 4_900 * CONTRACT,
      fees: 17_000,
    })
    expect(fills).not.toBe(null)
    const qty = (fills ?? []).reduce((sum, fill) => sum + fill.qty, 0)
    const value = (fills ?? []).reduce(
      (sum, fill) => sum + fill.price * fill.qty,
      0
    )
    const fees = (fills ?? []).reduce((sum, fill) => sum + fill.fee, 0)
    expect(qty).toBe(2 * CONTRACT)
    expect(value).toBe(Math.round(5_033.3333 * 3 * CONTRACT) - 4_900 * CONTRACT)
    expect(fees).toBe(35_000)
    for (const fill of fills ?? []) {
      expect(Number.isInteger(fill.price)).toBe(true)
      expect(fill).toMatchObject({
        clientId: "one",
        ticker: TICKER,
        book: "bid",
      })
    }
    // The same answer gives the same fills, so that booking them twice changes nothing.
    expect(
      remainderFills(reported, CONTRACT, {
        value: 4_900 * CONTRACT,
        fees: 17_000,
      })
    ).toEqual(fills)
  })

  it.each<[string, Partial<Order>, number, { value: number; fees: number }]>([
    [
      "fewer contracts than the books have",
      { filledQty: CONTRACT },
      2 * CONTRACT,
      { value: 0, fees: 0 },
    ],
    ["no average price", { avgPrice: null }, 0, { value: 0, fees: 0 }],
    [
      "lower fees than the books have",
      {},
      CONTRACT,
      { value: 5_000 * CONTRACT, fees: 60_000 },
    ],
    [
      "a rest that would have cost nothing",
      {},
      CONTRACT,
      { value: 15_000 * CONTRACT, fees: 0 },
    ],
    [
      "a rest that would have cost more than a dollar each",
      { avgPrice: 9_990 },
      2 * CONTRACT,
      { value: 100, fees: 0 },
    ],
  ])(
    "are refused when the exchange reports %s",
    (_name, changes, booked, tally) => {
      expect(remainderFills(order(changes), booked, tally)).toBe(null)
    }
  )
})

describe("what each run has traded", () => {
  const trade = (book: "bid" | "ask", price: number, contracts = 1) => ({
    id: `${book}-${price}`,
    orderId: "x1",
    clientId: "one",
    ticker: TICKER,
    book,
    price,
    qty: contracts * CONTRACT,
    maker: false,
    fee: 20_000,
    ts: OPEN,
  })
  const NONE: Shares = {}

  it.each(["yes", "no"] as const)(
    "adds up to what the account made, with the result %s",
    (result) => {
      const trades = [
        { runId: "r1", fill: trade("bid", 5_000, 3) },
        { runId: "r2", fill: trade("ask", 6_000, 2) },
        { runId: "r2", fill: trade("bid", 4_000, 1) },
        { runId: "r1", fill: trade("ask", 5_500, 2) },
      ]
      let shares = NONE
      let account = openAccount(1_000 * DOLLAR)
      const pnl: Record<string, number> = { r1: 0, r2: 0 }
      const fees: Record<string, number> = { r1: 0, r2: 0 }
      const count = (gain: { runId: string; pnl: number; fees: number }) => {
        pnl[gain.runId] = (pnl[gain.runId] ?? 0) + gain.pnl
        fees[gain.runId] = (fees[gain.runId] ?? 0) + gain.fees
      }
      for (const { runId, fill } of trades) {
        const next = shareFill(shares, runId, fill, undefined)
        shares = next.shares
        account = recordFill(account, fill)
        count(next.gain)
      }
      expect(account.positions[TICKER]?.qty ?? 0).toBe(0)
      // The account holds nothing. Each run still waits for the result.
      expect(sharedMarkets(shares)).toEqual([TICKER])
      const settled = shareResult(shares, TICKER, result)
      settled.gains.forEach(count)
      account = recordResult(account, TICKER, result, OPEN)
      expect(settled.shares).toEqual({})
      expect((pnl.r1 ?? 0) + (pnl.r2 ?? 0)).toBe(totalPnl(account))
      expect(fees).toEqual({ r1: 40_000, r2: 40_000 })
    }
  )

  it("counts a trade that is told after the result with that result", () => {
    const { shares, gain } = shareFill(NONE, "r1", trade("bid", 5_000), "yes")
    expect(shares).toEqual({})
    expect(gain).toEqual({ runId: "r1", pnl: 480_000, fees: 20_000 })
  })
})

describe("the books of a new run", () => {
  const fill = {
    id: "f1",
    orderId: "x1",
    clientId: "one",
    ticker: TICKER,
    book: "bid" as const,
    price: 5_000,
    qty: CONTRACT,
    maker: false,
    fee: 17_500,
    ts: OPEN + 1_000,
  }

  it("carry the loss of the day, so that a new run cannot spend the limit again", () => {
    const lost = recordResult(
      recordFill(openAccount(1_000 * DOLLAR), fill),
      TICKER,
      "no",
      OPEN + 60_000
    )
    expect(pnlOnDay(lost, OPEN + 61_000)).toBe(-517_500)
    const next = newRunAccount(lost, OPEN + 61_000)
    expect(pnlOnDay(next, OPEN + 61_000)).toBe(-517_500)
    expect(totalPnl(next)).toBe(-517_500)
    expect(next.cash).toBe(lost.cash)
    expect(next.fees).toBe(0)
    // The best point of the new run is where it started, not above it.
    expect(next.peak).toBe(0)
    // What was counted stays counted.
    expect(recordFill(next, fill)).toBe(next)
    expect(recordResult(next, TICKER, "no", OPEN + 62_000)).toEqual(next)
  })

  it("keep the fills of what is held, so that one heard late still counts in its place", () => {
    const at = (
      id: string,
      book: "bid" | "ask",
      price: number,
      ts: number
    ) => ({
      ...fill,
      id,
      book,
      price,
      fee: 0,
      ts: OPEN + ts,
    })
    const first = { ...at("a", "bid", 5_000, 1_000), qty: 2 * CONTRACT }
    const sold = at("b", "ask", 6_000, 2_000)
    const more = at("c", "bid", 4_000, 3_000)
    const next = newRunAccount(
      [first, more].reduce(recordFill, openAccount(1_000 * DOLLAR)),
      OPEN + 61_000
    )
    // Sold at 60¢ when only contracts at 50¢ were held.
    expect(pnlOnDay(recordFill(next, sold), OPEN)).toBe(100_000)
  })

  it("keep what is held", () => {
    const holding = recordFill(openAccount(1_000 * DOLLAR), fill)
    const next = newRunAccount(holding, OPEN + 61_000)
    expect(next.positions[TICKER]).toMatchObject({ qty: CONTRACT })
    expect(next.cash).toBe(holding.cash)
  })
})

describe("the books without markets that are over", () => {
  it("lose the fills of a market that an older version forgot only in part", () => {
    const fill = {
      id: "f1",
      orderId: "x1",
      clientId: "one",
      ticker: TICKER,
      book: "bid" as const,
      price: 5_000,
      qty: CONTRACT,
      fee: 17_500,
      maker: false,
      ts: OPEN,
    }
    const held = recordFill(openAccount(100 * DOLLAR), fill)
    const gone = { ...held, positions: {} }
    const nothing = new Set<string>()
    expect(forgetMarkets(gone, nothing, nothing).trades).toEqual({})
    expect(forgetMarkets(held, nothing, nothing)).toEqual(held)
  })
})

describe("the order that sells what is held", () => {
  const view = { spec: market(), bid: 4_800, ask: 5_000, ts: OPEN + 61_500 }
  const position = {
    ticker: TICKER,
    qty: 2 * CONTRACT,
    cost: 10_000 * CONTRACT,
    realized: 0,
    fees: 0,
  }

  it("can only close, fills at once or not at all, and goes five cents below the bid at most", () => {
    expect(flattenRequest("r1", view, position)).toMatchObject({
      ticker: TICKER,
      book: "ask",
      price: 4_300,
      qty: 2 * CONTRACT,
      tif: "ioc",
      reduceOnly: true,
      postOnly: false,
      expiresTs: null,
    })
  })

  it("sells NO by buying YES, up to five cents above the offer", () => {
    expect(
      flattenRequest("r1", view, { ...position, qty: -2 * CONTRACT })
    ).toMatchObject({
      book: "bid",
      price: 5_500,
      qty: 2 * CONTRACT,
      reduceOnly: true,
    })
  })

  it("has the same id within a second, and another one in the next", () => {
    const first = flattenRequest("r1", view, position)
    const same = flattenRequest("r1", { ...view, ts: OPEN + 61_900 }, position)
    const next = flattenRequest("r1", { ...view, ts: OPEN + 62_000 }, position)
    expect(same?.clientId).toBe(first?.clientId)
    expect(next?.clientId).not.toBe(first?.clientId)
  })

  it("is none when nothing is held or nobody bids", () => {
    expect(flattenRequest("r1", view, { ...position, qty: 0 })).toBe(null)
    expect(flattenRequest("r1", { ...view, bid: null }, position)).toBe(null)
  })
})

describe("the comparison with the exchange", () => {
  const account = recordFill(openAccount(1_000 * DOLLAR), {
    id: "f1",
    orderId: "x1",
    clientId: "one",
    ticker: TICKER,
    book: "bid",
    price: 5_000,
    qty: CONTRACT,
    maker: false,
    fee: 17_500,
    ts: OPEN,
  })
  const theirs = (qty: number) => [
    { ticker: TICKER, qty, cost: 0, realized: 0, fees: 0 },
  ]

  it("finds nothing when both hold the same", () => {
    expect(positionMismatch(account, theirs(CONTRACT), [TICKER])).toBe(null)
    expect(positionMismatch(account, [], ["TEST-2"])).toBe(null)
  })

  it("says in one sentence what differs", () => {
    expect(positionMismatch(account, theirs(3 * CONTRACT), [TICKER])).toBe(
      "On TEST-1 the exchange shows 3 contracts and the bot's books show 1."
    )
    expect(positionMismatch(account, [], [TICKER])).toBe(
      "On TEST-1 the exchange shows 0 contracts and the bot's books show 1."
    )
    expect(positionMismatch(openAccount(0), theirs(CONTRACT), [TICKER])).toBe(
      "On TEST-1 the exchange shows 1 contracts and the bot's books show 0."
    )
  })
})
