import { DOLLAR } from "@ktrader/core"
import type { ReadOnlyRest } from "@ktrader/kalshi/account-record"
import type { Row } from "@ktrader/kalshi/wire"
import { describe, expect, it } from "vitest"

import { type LedgerSources, readLedger } from "./ledger"

const fill = (id: string, more: Row = {}): Row => ({
  ...{ fill_id: id, order_id: `order-${id}`, ticker: "KXBTC15M-A" },
  ...{ book_side: "bid", yes_price_dollars: "0.4000", count_fp: "10.00" },
  ...{ is_taker: true, fee_cost: "0.070000" },
  ...{ created_time: "2026-12-30T17:00:00Z", subaccount_number: 0 },
  ...more,
})

const SETTLED: Row = {
  ...{ ticker: "KXBTC15M-A", market_result: "yes" },
  ...{ yes_count_fp: "10.00", no_count_fp: "0.00" },
  ...{ revenue_dollars: "10.000000", fee_cost: "0.000000" },
  settled_time: "2026-12-30T17:15:00Z",
}

/** Kalshi's lists by address, what was asked, and the orders that ktrader booked. */
function sourcesOf(lists: Record<string, Row[]>, booked: string[] | null = []) {
  const asked: string[] = []
  const markets: { tickers: readonly string[]; archive: boolean }[] = []
  const account: ReadOnlyRest = {
    read: (path) => {
      asked.push(path)
      return Promise.resolve({
        subaccount_balances: lists[path] ?? [],
      })
    },
    list: (path) => {
      asked.push(path)
      return Promise.resolve(lists[path] ?? [])
    },
  }
  const sources: LedgerSources = {
    account,
    rest: {
      markets: ({ tickers = [], archive = false }) => {
        markets.push({ tickers, archive })
        return Promise.resolve([])
      },
    },
    bookedOrders: () => Promise.resolve(booked && new Set(booked)),
  }
  return { sources, asked, markets }
}

describe("the ledger of the account, read for a statement", () => {
  it("knows a bot's order by ktrader's books or by the name a program gave it", async () => {
    const { sources, asked } = sourcesOf(
      {
        "/portfolio/fills": [
          fill("booked"),
          fill("named", { client_order_id: "run-1-7" }),
        ],
        "/portfolio/settlements": [SETTLED],
      },
      ["order-booked"]
    )
    const { fills } = await readLedger(sources)
    expect(fills.map(({ id, by }) => [id, by])).toEqual([
      ["booked", "bot"],
      ["named", "bot"],
    ])
    // Every fill is known, so the lists of orders are not read at all.
    expect(asked.filter((path) => path.endsWith("/orders"))).toEqual([])
  })

  it("asks the orders only for the fills that it cannot place, and says so when they do not tell", async () => {
    const { sources, asked } = sourcesOf({
      "/portfolio/fills": [fill("hand"), fill("program"), fill("gone")],
      "/portfolio/orders": [
        { order_id: "order-hand" },
        { order_id: "order-program", client_order_id: "other-tool-3" },
      ],
      "/portfolio/settlements": [SETTLED],
    })
    const { fills } = await readLedger(sources)
    expect(fills.map(({ id, by }) => [id, by])).toEqual([
      ["hand", "manual"],
      ["program", "bot"],
      ["gone", null],
    ])
    expect(asked).toContain("/portfolio/orders")
    expect(asked).toContain("/historical/orders")
  })

  it("adds the cash of every exchange and subaccount up to one number", async () => {
    const { sources } = sourcesOf({
      "/portfolio/subaccounts/balances": [
        { subaccount_number: 0, exchange_index: 0, balance: "120.500000" },
        { subaccount_number: 3, exchange_index: 0, balance: "30.000000" },
        { subaccount_number: 0, exchange_index: 1, balance: "9.500000" },
      ],
    })
    expect((await readLedger(sources)).cash).toBe(160 * DOLLAR)
  })

  it("asks how a market ended only when the settlements do not name it", async () => {
    const { sources, markets } = sourcesOf({
      "/portfolio/fills": [fill("a"), fill("b", { ticker: "KXBTC15M-B" })],
      "/portfolio/settlements": [SETTLED],
    })
    await readLedger(sources)
    expect(markets).toEqual([
      { tickers: ["KXBTC15M-B"], archive: false },
      { tickers: ["KXBTC15M-B"], archive: true },
    ])
  })

  it("counts only money that arrived as done, and names a credit by its reason", async () => {
    const { sources } = sourcesOf({
      "/portfolio/deposits": [
        {
          ...{ id: "d1", status: "applied", type: "ach", amount_cents: 10_000 },
          ...{ fee_cents: 0, created_ts: 1_798_000_000 },
          finalized_ts: 1_798_086_400,
        },
        {
          ...{ id: "d2", status: "returned", type: "ach", amount_cents: 500 },
          ...{ fee_cents: 0, created_ts: 1_798_000_100, finalized_ts: null },
        },
      ],
      "/portfolio/withdrawals": [
        {
          ...{ id: "w1", status: "pending", type: "ach", amount_cents: 2_000 },
          ...{ fee_cents: 0, created_ts: 1_798_000_200, finalized_ts: null },
        },
      ],
      "/portfolio/credit_history": [
        {
          ...{ credit_id: "c1", type: "promo", status: "applied" },
          ...{ amount_dollars: "10.000000", reason: "Welcome bonus" },
          created_time: "2026-12-30T17:00:00Z",
        },
      ],
    })
    const { transfers } = await readLedger(sources)
    expect(
      transfers.map(({ id, kind, state, method }) => [id, kind, state, method])
    ).toEqual([
      ["d1", "deposit", "done", "ach"],
      ["d2", "deposit", "returned", "ach"],
      ["w1", "withdrawal", "waiting", "ach"],
      ["c1", "credit", "done", "Welcome bonus"],
    ])
    // The cash moved a day after the payment was asked for. One still on its way has only that moment.
    expect(transfers.slice(0, 3).map(({ ts }) => ts)).toEqual([
      1_798_086_400_000, 1_798_000_100_000, 1_798_000_200_000,
    ])
  })

  it("reads the lists again when a market paid while they were read", async () => {
    const CASH = "/portfolio/subaccounts/balances"
    const lists: Record<string, Row[]> = {
      "/portfolio/fills": [fill("one", { client_order_id: "run-1-7" })],
      "/portfolio/deposits": [
        {
          ...{ id: "first", status: "applied", type: "debit" },
          ...{ amount_cents: 1_000, fee_cents: 0 },
          ...{ created_ts: 1_798_000_000, finalized_ts: 1_798_000_000 },
        },
      ],
      [CASH]: [{ subaccount_number: 0, exchange_index: 0, balance: "5.9300" }],
    }
    const { sources, asked } = sourcesOf(lists)
    const { account } = sources
    let settled = false
    const { settlements, cash } = await readLedger({
      ...sources,
      account: {
        ...account,
        list: async (...path) => {
          const rows = await account.list(...path)
          if (path[0] === "/portfolio/settlements" && !settled) {
            settled = true
            lists["/portfolio/settlements"] = [SETTLED]
            lists[CASH] = [
              { subaccount_number: 0, exchange_index: 0, balance: "15.9300" },
            ]
          }
          return rows
        },
      },
    })
    expect(settlements).toHaveLength(1)
    expect(cash).toBe(15.93 * DOLLAR)
    expect(asked.filter((path) => path === CASH)).toHaveLength(3)
  })
})
