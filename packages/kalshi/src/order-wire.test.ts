import type { Order, OrderRequest } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import {
  fillReportFrom,
  groupFrom,
  newOrderBody,
  orderReportFrom,
  positionFrom,
  renewalBody,
  verdictOn,
} from "./order-wire"
import { WireError } from "./wire"

const TICKER = "KXBTC15M-27JAN051215-15"

const REQUEST: OrderRequest = {
  clientId: "one",
  ticker: TICKER,
  book: "ask",
  price: 4_550,
  qty: 1_250,
  tif: "gtc",
  postOnly: true,
  reduceOnly: false,
  expiresTs: 1_799_168_470_000,
  reason: "Kept to ourselves",
}

describe("a new order", () => {
  const route = { shard: 2, subaccount: 0, groupId: "group" }

  it("that waits", () => {
    expect(newOrderBody(REQUEST, route)).toEqual({
      ticker: TICKER,
      client_order_id: "one",
      side: "ask",
      count: "12.50",
      price: "0.4550",
      time_in_force: "good_till_canceled",
      expiration_time: 1_799_168_470,
      self_trade_prevention_type: "taker_at_cross",
      post_only: true,
      reduce_only: false,
      cancel_order_on_pause: true,
      order_group_id: "group",
      subaccount: 0,
      exchange_index: 2,
    })
  })

  it("that fills at once has no expiry, and no group unless there is one", () => {
    const request: OrderRequest = {
      ...REQUEST,
      tif: "ioc",
      postOnly: false,
      reduceOnly: true,
      expiresTs: null,
    }
    const body = newOrderBody(request, { ...route, groupId: null })
    expect(body).toMatchObject({
      time_in_force: "immediate_or_cancel",
      post_only: false,
      reduce_only: true,
    })
    // Kalshi turns down an order with either of them set to null.
    expect(Object.keys(body)).not.toContain("expiration_time")
    expect(Object.keys(body)).not.toContain("order_group_id")
  })

  it("is renewed with the same price and its full size", () => {
    const order: Order = {
      ...REQUEST,
      orderId: "k-1",
      status: "resting",
      filledQty: 1_000,
      avgPrice: 4_550,
      fees: 0,
      createdTs: 0,
      updatedTs: 0,
      error: null,
    }
    expect(renewalBody(order, 1_799_168_475_000, 2)).toEqual({
      ticker: TICKER,
      side: "ask",
      price: "0.4550",
      count: "12.50",
      expiration_time: 1_799_168_475,
      exchange_index: 2,
    })
  })
})

describe("Kalshi's answer to an order", () => {
  const body = {
    order_id: "k-1",
    client_order_id: "one",
    fill_count: "2.50",
    remaining_count: "10.00",
    ts_ms: 1_799_168_460_123,
  }
  const verdict = (
    status: number | null,
    answer: unknown = body,
    code: string | null = null
  ) => verdictOn({ status, body: answer, code }, "one")

  it("accepts it, whether it waits, has filled or was dropped", () => {
    expect(verdict(201)).toEqual({
      kind: "accepted",
      orderId: "k-1",
      filledQty: 250,
      isOpen: true,
      exchangeTs: 1_799_168_460_123,
    })
    const over = { ...body, remaining_count: "0.00" }
    expect(verdict(201, over)).toMatchObject({ filledQty: 250, isOpen: false })
    const { client_order_id: _, ...nameless } = over
    expect(verdict(201, nameless)).toMatchObject({ kind: "accepted" })
  })

  it("is accepted just as well when its time is missing or damaged", () => {
    for (const ts_ms of [undefined, null, "soon", -1, 0.5, 1e300])
      expect(verdict(201, { ...body, ts_ms })).toEqual({
        ...{ kind: "accepted", orderId: "k-1", filledQty: 250, isOpen: true },
        exchangeTs: null,
      })
  })

  it("leaves it open whether the order exists", () => {
    for (const status of [null, 408, 500, 502, 503, 504, 599])
      expect(verdict(status, null), String(status)).toEqual({ kind: "unknown" })
    expect(verdict(409, null, "order_already_exists").kind).toBe("unknown")
    expect(verdict(409, null, "order_in_progress").kind).toBe("unknown")
  })

  it("does not count as accepted when it cannot be read", () => {
    const broken: unknown[] = [
      null,
      "<html>",
      {},
      { ...body, order_id: undefined },
      { ...body, order_id: "" },
      { ...body, fill_count: "2.505" },
      { ...body, remaining_count: null },
      { ...body, client_order_id: "another" },
    ]
    for (const answer of broken)
      expect(verdict(201, answer), JSON.stringify(answer)).toEqual({
        kind: "unknown",
      })
  })

  it("turns it down", () => {
    for (const status of [400, 401, 403, 404, 409, 410, 425, 429])
      expect(verdict(status, null, "invalid_order").kind).toBe("refused")
  })
})

describe("orders in lists and on the socket", () => {
  const listed = {
    order_id: "k-1",
    client_order_id: "one",
    ticker: TICKER,
    status: "resting",
    book_side: "bid",
    yes_price_dollars: "0.4550",
    initial_count_fp: "20.00",
    fill_count_fp: "2.50",
    remaining_count_fp: "10.00",
    taker_fees_dollars: "0.010000",
    maker_fees_dollars: "0.002300",
    created_time: "2027-01-05T17:01:00.5Z",
    expiration_time: null,
  }

  it("read the same", () => {
    const report = {
      orderId: "k-1",
      clientId: "one",
      ticker: TICKER,
      book: "bid",
      price: 4_550,
      // It was made smaller after it was placed.
      qty: 1_250,
      filledQty: 250,
      isOpen: true,
      fees: 12_300,
      createdTs: Date.parse("2027-01-05T17:01:00.500Z"),
      expiresTs: null,
    }
    expect(orderReportFrom(listed)).toEqual(report)
    const { created_time: _, expiration_time: __, ...rest } = listed
    const heard = {
      ...rest,
      created_ts_ms: report.createdTs,
      expiration_ts_ms: report.createdTs + 9_500,
    }
    expect(orderReportFrom(heard)).toEqual({
      ...report,
      expiresTs: report.createdTs + 9_500,
    })
  })

  it("are over when Kalshi says so, and not when it says something else", () => {
    const isOpen = (status: string) =>
      orderReportFrom({ ...listed, status }).isOpen
    expect(isOpen("canceled")).toBe(false)
    expect(isOpen("executed")).toBe(false)
    expect(isOpen("unknown")).toBeUndefined()
    expect(isOpen("constructor")).toBeUndefined()
  })

  it("have no client id when they were placed by hand", () => {
    const { client_order_id: _, ...rest } = listed
    expect(orderReportFrom(rest).clientId).toBeNull()
    expect(
      orderReportFrom({ ...rest, client_order_id: "" }).clientId
    ).toBeNull()
  })

  it("are not guessed at", () => {
    const wrong = [
      { ...listed, book_side: "yes" },
      { ...listed, fill_count_fp: "" },
      { ...listed, order_id: null },
      { ...listed, yes_price_dollars: "0.45505" },
    ]
    for (const row of wrong)
      expect(() => orderReportFrom(row)).toThrow(WireError)
  })
})

describe("fills", () => {
  const report = {
    id: "f-1",
    orderId: "k-1",
    clientId: null,
    ticker: TICKER,
    book: "ask",
    price: 4_700,
    qty: 325,
    maker: false,
    fee: 56_700,
    ts: Date.parse("2027-01-05T17:01:02.250Z"),
  }
  const common = {
    order_id: "k-1",
    book_side: "ask",
    yes_price_dollars: "0.4700",
    count_fp: "3.25",
    is_taker: true,
    fee_cost: "0.056700",
  }

  it("read the same from a list and from the socket", () => {
    const listed = {
      ...common,
      fill_id: "f-1",
      trade_id: "t-1",
      ticker: TICKER,
      created_time: "2027-01-05T17:01:02.250Z",
      ts: 1_799_168_462,
    }
    expect(fillReportFrom(listed)).toEqual(report)
    const heard = {
      ...common,
      trade_id: "f-1",
      market_ticker: TICKER,
      client_order_id: "one",
      ts: 1_799_168_462,
      ts_ms: report.ts,
    }
    expect(fillReportFrom(heard)).toEqual({ ...report, clientId: "one" })
  })

  it("have at least a time in seconds", () => {
    const row = { ...common, trade_id: "f-1", market_ticker: TICKER }
    expect(fillReportFrom({ ...row, ts: 1_799_168_462 }).ts).toBe(
      1_799_168_462_000
    )
    expect(() => fillReportFrom(row)).toThrow(WireError)
  })
})

describe("positions and groups", () => {
  it("know a position on the down side", () => {
    expect(
      positionFrom({
        ticker: TICKER,
        position_fp: "-12.00",
        market_exposure_dollars: "6.360000",
        realized_pnl_dollars: "-0.120000",
        fees_paid_dollars: "0.210001",
      })
    ).toEqual({
      ticker: TICKER,
      qty: -1_200,
      cost: 6_360_000,
      realized: -120_000,
      fees: 210_001,
    })
  })

  it("know a stopped group from a running one", () => {
    expect(groupFrom({ id: "g", is_auto_cancel_enabled: true })).toEqual({
      id: "g",
      shard: null,
      isTripped: true,
    })
    expect(
      groupFrom({ id: "g", is_auto_cancel_enabled: false, exchange_index: 0 })
    ).toEqual({ id: "g", shard: 0, isTripped: false })
    expect(() => groupFrom({ id: "g" })).toThrow(WireError)
  })
})
