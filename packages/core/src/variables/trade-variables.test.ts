import { describe, expect, it } from "vitest"

import {
  change,
  complete,
  ms,
  seen,
  trade,
  valuesOf,
  whole,
} from "./testing.by-hand"
import type { MarketEvent } from "./events"
import { createRegistry } from "./registry"
import { MORE_SETTINGS, TICKER } from "./testing"

const registry = createRegistry(MORE_SETTINGS)
const valuesAt = (some: readonly MarketEvent[], at: number) =>
  valuesOf(registry, some, at)

const block = (at: number, qty: number, id = `block ${at}`): MarketEvent => ({
  type: "print",
  print: {
    id,
    ticker: TICKER,
    ts: ms(at),
    price: 5_000,
    qty,
    taker: "yes",
    block: true,
  },
  ...seen(at),
})

describe("trades, counted by hand", () => {
  /** At second 10: a buy of 1 contract, one of 9 at three prices, a sell of 6 and one of 4. */
  const some = [
    complete,
    whole(0),
    trade(1, "yes", 4_700, 50_000),
    trade(6, "yes", 4_700, 100),
    trade(7, "yes", 4_700, 200),
    trade(7, "yes", 4_800, 300),
    trade(7, "yes", 4_900, 400),
    trade(8, "no", 4_500, 600),
    trade(9, "no", 4_400, 400),
    // Too fresh at second 10.
    trade(9.6, "yes", 9_900, 77_700),
  ]

  it("which way they lean, and how their sizes spread", () => {
    expect(valuesAt(some, 10)).toMatchObject({
      trade_lean_5s: 0,
      trade_lean_15s: null,
      // 1, 4, 6 and 9 contracts: the nearest rank.
      order_size_p10_5s: 1,
      order_size_p50_5s: 4,
      order_size_p90_5s: 9,
    })
    expect(valuesAt(some.slice(0, 7), 10)).toMatchObject({ trade_lean_5s: 1 })
  })

  it("how far apart they come, and how many waiting orders they met", () => {
    expect(valuesAt(some, 10)).toMatchObject({
      seconds_between_orders_5s: 1,
      trades_per_order_5s: 6 / 4,
      seconds_since_order: 1,
      last_trade_price: 4_400,
    })
    // One order has no gap.
    expect(valuesAt([complete, trade(8, "no", 4_500, 100)], 10)).toMatchObject({
      seconds_between_orders_5s: null,
      trades_per_order_5s: 1,
    })
  })

  it("the last price is where the order ended, and not its average", () => {
    expect(valuesAt(some.slice(0, 7), 8)).toMatchObject({
      last_trade_price: 4_900,
    })
  })

  it("runs on one side", () => {
    expect(valuesAt(some, 10)).toMatchObject({
      run_of_orders: -2,
      run_of_contracts: -10,
    })
    expect(valuesAt(some.slice(0, 7), 8)).toMatchObject({
      // All of them are buys, and nobody knows what came before noon.
      run_of_orders: null,
      run_of_contracts: null,
    })
    // 601 seconds after noon the reach of ten minutes is whole.
    expect(
      valuesAt([complete, trade(595, "yes", 4_700, 300)], 601)
    ).toMatchObject({ run_of_orders: 1, run_of_contracts: 3 })
    expect(valuesAt([complete], 601)).toMatchObject({
      run_of_orders: null,
      last_trade_price: null,
    })
  })

  it("orders that go through three prices", () => {
    expect(valuesAt(some, 10)).toMatchObject({
      buy_sweeps_per_s_5s: 1 / 5,
      sell_sweeps_per_s_5s: 0,
      buy_sweep_share_of_contracts_5s: 9 / 10,
      sell_sweep_share_of_contracts_5s: 0,
    })
  })

  it("blocks are counted once, apart from orders, also in a market that is quiet", () => {
    const blocks = [
      block(7, 5_000),
      block(7, 5_000),
      block(8, 1_000, "other"),
      // Too fresh at second 10.
      block(9.6, 77_700),
    ]
    expect(valuesAt([...some, ...blocks], 10)).toMatchObject({
      block_contracts_per_s_5s: 60 / 5,
      buy_orders_per_s_5s: 2 / 5,
    })
    const quiet = [complete, whole(0), block(900, 5_000)]
    expect(valuesAt(quiet, 902)).toMatchObject({ block_contracts_per_s_5s: 10 })
    expect(valuesAt(quiet, 907)).toMatchObject({ block_contracts_per_s_5s: 0 })
  })

  it("nothing is known across a gap", () => {
    const gap: MarketEvent = {
      type: "gap",
      stream: "trades",
      tickers: null,
      seenTs: ms(9.05),
    }
    const values = valuesAt([...some, gap, change(9.3, "bid", 4_500, 100)], 10)
    for (const name of [
      "trade_lean_1s",
      "order_size_p50_5s",
      "buy_sweeps_per_s_5s",
      "block_contracts_per_s_5s",
      "run_of_orders",
      "seconds_since_order",
      "last_trade_price",
    ])
      expect([name, values[name]]).toEqual([name, null])
  })
})
