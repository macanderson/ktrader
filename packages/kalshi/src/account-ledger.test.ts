import { CONTRACT, DOLLAR } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import {
  readCredits,
  readExchangeMoves,
  readFillsEver,
  readOrderNamesEver,
  readSettlementsEver,
  readSubaccountMoves,
  readTransfers,
} from "./account-ledger"
import type { ReadOnlyRest } from "./account-record"
import type { Row } from "./wire"

/** Kalshi's lists by address, and every address that was asked. */
function listsOf(lists: Record<string, Row[]>) {
  const asked: string[] = []
  const queries: unknown[] = []
  const rest: ReadOnlyRest = {
    read: () => Promise.reject(new Error("Nothing here reads one row.")),
    list: (path, _field, { query }) => {
      asked.push(path)
      queries.push(query)
      return Promise.resolve(lists[path] ?? [])
    },
  }
  return { rest, asked, queries }
}

const fill = (id: string, more: Row = {}): Row => ({
  ...{ fill_id: id, order_id: `order-${id}`, ticker: "KXBTC15M-A" },
  ...{ book_side: "bid", yes_price_dollars: "0.4000", count_fp: "10.00" },
  ...{ is_taker: true, fee_cost: "0.070000" },
  ...{ created_time: "2026-12-30T17:00:00Z", subaccount_number: 3 },
  ...more,
})

describe("the whole ledger of the account at Kalshi", () => {
  it("reads new and old fills, and one that is in both lists once", async () => {
    const { rest, asked } = listsOf({
      "/portfolio/fills": [fill("new"), fill("both")],
      "/historical/fills": [fill("both"), fill("old", { book_side: "ask" })],
    })
    const fills = await readFillsEver(rest)
    expect(fills.map(({ id }) => id)).toEqual(["new", "both", "old"])
    expect(fills[0]).toMatchObject({
      ...{ orderId: "order-new", ticker: "KXBTC15M-A", book: "bid" },
      ...{ price: 4_000, qty: 10 * CONTRACT, fee: 0.07 * DOLLAR },
      ...{ maker: false, subaccount: 3, ts: Date.UTC(2026, 11, 30, 17) },
    })
    expect(fills[2]?.book).toBe("ask")
    expect(asked).toEqual(["/portfolio/fills", "/historical/fills"])
  })

  it("tells an order that a program placed from one placed by hand", async () => {
    const { rest, queries } = listsOf({
      "/portfolio/orders": [{ order_id: "a", client_order_id: "run-1-7" }],
      "/historical/orders": [{ order_id: "b" }],
    })
    expect(await readOrderNamesEver(rest, 1_798_000_000_500)).toEqual([
      { orderId: "a", clientId: "run-1-7" },
      { orderId: "b", clientId: null },
    ])
    expect(queries).toEqual([
      { limit: 1_000, min_ts: 1_798_000_000 },
      { limit: 1_000, min_ts: 1_798_000_000 },
    ])
  })

  it("reads what a market paid, and not the fees of its fills a second time", async () => {
    const { rest } = listsOf({
      "/portfolio/settlements": [
        {
          ...{ ticker: "KXBTC15M-A", market_result: "yes" },
          ...{ yes_count_fp: "10.00", no_count_fp: "0.00" },
          ...{ revenue_dollars: "10.000000", fee_cost: "0.050000" },
          settled_time: "2026-12-30T17:15:00Z",
        },
        {
          ...{ ticker: "KXBTC15M-B", market_result: "no" },
          ...{ yes_count_fp: "4.00", no_count_fp: "0.00", revenue: 0 },
          settled_time: "2026-12-30T17:30:00Z",
        },
      ],
    })
    expect(await readSettlementsEver(rest)).toEqual([
      {
        ...{ ticker: "KXBTC15M-A", result: "yes", held: 10 * CONTRACT },
        ...{ paid: 10 * DOLLAR, ts: Date.UTC(2026, 11, 30, 17, 15) },
      },
      {
        ...{ ticker: "KXBTC15M-B", result: "no", held: 4 * CONTRACT },
        ...{ paid: 0, ts: Date.UTC(2026, 11, 30, 17, 30) },
      },
    ])
  })

  it("reads deposits and withdrawals in cents, with their state", async () => {
    const { rest, asked } = listsOf({
      "/portfolio/deposits": [
        {
          ...{ id: "d1", status: "applied", type: "ach", amount_cents: 10_000 },
          ...{ fee_cents: 0, created_ts: 1_798_000_000 },
          finalized_ts: 1_798_086_400,
        },
        {
          ...{ id: "d2", status: "settling", type: "debit" },
          ...{ amount_cents: 2_500, fee_cents: 50, created_ts: 1_798_100_000 },
          finalized_ts: null,
        },
      ],
      "/portfolio/withdrawals": [
        {
          ...{ id: "w1", status: "failed", type: "ach", amount_cents: 4_000 },
          ...{ fee_cents: 200, created_ts: 1_798_200_000 },
          finalized_ts: 1_798_200_060,
        },
      ],
    })
    expect(await readTransfers(rest)).toEqual([
      {
        ...{ id: "d1", kind: "deposit", status: "applied", method: "ach" },
        ...{ amount: 100 * DOLLAR, fee: 0, ts: 1_798_000_000_000 },
        finalizedTs: 1_798_086_400_000,
      },
      {
        // A state that is not in Kalshi's documents counts as waiting.
        ...{ id: "d2", kind: "deposit", status: "pending", method: "debit" },
        ...{ amount: 25 * DOLLAR, fee: 0.5 * DOLLAR, ts: 1_798_100_000_000 },
        finalizedTs: null,
      },
      {
        ...{ id: "w1", kind: "withdrawal", status: "failed", method: "ach" },
        ...{ amount: 40 * DOLLAR, fee: 2 * DOLLAR, ts: 1_798_200_000_000 },
        finalizedTs: 1_798_200_060_000,
      },
    ])
    expect(asked).toEqual(["/portfolio/deposits", "/portfolio/withdrawals"])
  })

  it("reads the credits, and says which ones are in the account", async () => {
    const { rest } = listsOf({
      "/portfolio/credit_history": [
        {
          ...{ credit_id: "c1", type: "promo", status: "applied" },
          ...{ amount_dollars: "5.000000", reason: "Welcome bonus" },
          created_time: "2026-12-01T12:00:00Z",
        },
        {
          ...{ credit_id: "c2", status: "pending", amount_dollars: "1.250000" },
          created_time: "2026-12-02T12:00:00Z",
        },
      ],
    })
    expect(await readCredits(rest)).toEqual([
      {
        ...{
          id: "c1",
          type: "promo",
          reason: "Welcome bonus",
          isApplied: true,
        },
        ...{ amount: 5 * DOLLAR, ts: Date.UTC(2026, 11, 1, 12) },
      },
      {
        ...{ id: "c2", type: "", reason: "", isApplied: false },
        ...{ amount: 1.25 * DOLLAR, ts: Date.UTC(2026, 11, 2, 12) },
      },
    ])
  })

  it("reads only the fills from a moment on when one is given", async () => {
    const { rest, queries } = listsOf({})
    await readFillsEver(rest, undefined, 1_798_000_000_500)
    expect(queries).toEqual([
      { limit: 1_000, min_ts: 1_798_000_000 },
      { limit: 1_000, min_ts: 1_798_000_000 },
    ])
  })

  it("reads a move between two subaccounts as one that changed no cash", async () => {
    const { rest, asked } = listsOf({
      "/portfolio/subaccounts/transfers": [
        {
          ...{ transfer_id: "m1", from_subaccount: 0, to_subaccount: 3 },
          ...{ amount_cents: 2_500, created_ts: 1_798_000_000 },
          exchange_index: 0,
        },
      ],
    })
    expect(await readSubaccountMoves(rest)).toEqual([
      {
        ...{ id: "m1", ts: 1_798_000_000_000, amount: 25 * DOLLAR },
        ...{ words: "Subaccount 0 to 3", status: "applied", way: null },
      },
    ])
    expect(asked).toEqual(["/portfolio/subaccounts/transfers"])
  })

  it("tells a move to the futures, which leaves the balance, from one between two exchanges", async () => {
    const move = (more: Row): Row => ({
      ...{ transfer_id: "x", source: "event_contract", amount: "12.5000" },
      ...{ destination: "event_contract", status: "complete" },
      ...{ source_exchange_shard: 0, destination_exchange_shard: 1 },
      ...{ created_ts: 1_798_000_000, ...more },
    })
    const { rest } = listsOf({
      "/portfolio/intra_exchange_instance_transfers": [
        move({}),
        move({ destination: "margined", status: "pending" }),
        move({ source: "margined", status: "failed" }),
        move({ source: "margined", status: "something new" }),
      ],
    })
    const moves = await readExchangeMoves(rest)
    expect(moves.map(({ way, status }) => [way, status])).toEqual([
      [null, "applied"],
      ["out", "pending"],
      ["in", "failed"],
      ["in", "pending"],
    ])
    expect(moves[0]).toMatchObject({
      amount: 12.5 * DOLLAR,
      words: "From prediction markets 0 to prediction markets 1",
    })
  })
})
