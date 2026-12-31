/** The times of an order, by a clock that a test moves. */
import type { LiveEvent, MarketSpec, Order, OrderRequest } from "@ktrader/core"
import { memoryStore } from "@ktrader/db"
import { expect, it } from "vitest"

import type { OrderMoments } from "./order-times"
import { lineTimes, OrderTimes, timesWords } from "./order-times"

const request = { clientId: "r-A-1", ticker: "A" } as OrderRequest

function timing() {
  const clock = { now: 100 }
  const told: OrderMoments[] = []
  const times = new OrderTimes(
    () => clock.now,
    (_id, all) => told.push(all)
  )
  const price = (ticker: string): void => {
    times.hear(
      {
        type: "quotes",
        quotes: [
          { ticker, ts: 1, bid: 1, bidQty: 1, ask: 2, askQty: 1, last: null },
        ],
      },
      clock.now
    )
  }
  return { clock, told, times, price }
}

it("notes the price that the decision saw, not a later one", async () => {
  const { clock, told, times, price } = timing()
  const inner = memoryStore()
  const swap = inner.compareAndSwap.bind(inner)
  inner.compareAndSwap = (...about) => {
    clock.now += 30
    price("A")
    return swap(...about)
  }
  const store = times.watch(inner)
  price("A")
  clock.now = 105
  await store.compareAndSwap("bot/o/state.json", '{"a":"r-A-1"}', null)
  clock.now = 140
  await times.time(request, () => {
    clock.now = 190
    return Promise.resolve({ status: "filled" } as Order)
  })
  expect(told).toEqual([
    {
      indexTs: null,
      indexHeardTs: null,
      priceTs: 100,
      decidedTs: 105,
      savedTs: 135,
      sentTs: 140,
      answeredTs: 190,
    },
  ])
  expect(timesWords("r-A-1", told[0]!)).toBe(
    "Order r-A-1: decided 5 ms after the price, saved after 30 ms, sent after 5 ms, answered after 50 ms."
  )
})

it("says what it does not know", async () => {
  const { told, times } = timing()
  await expect(
    times.time(request, () => Promise.reject(new Error("No answer.")))
  ).rejects.toThrow("No answer.")
  expect(told).toEqual([
    {
      indexTs: null,
      indexHeardTs: null,
      priceTs: null,
      decidedTs: null,
      savedTs: null,
      sentTs: 100,
      answeredTs: null,
    },
  ])
  expect(timesWords("r-A-1", told[0]!)).toContain("not answered")
})

it("forgets the price of a market that has closed", async () => {
  const { clock, told, times, price } = timing()
  const store = times.watch(memoryStore())
  price("A")
  clock.now = 100_000
  times.hear(
    {
      type: "markets",
      markets: [{ ticker: "A", closeTs: 1_000 } as MarketSpec],
    },
    clock.now
  )
  await store.compareAndSwap("bot/o/state.json", '{"a":"r-A-1"}', null)
  await times.time(request, () =>
    Promise.resolve({ status: "filled" } as Order)
  )
  expect(told[0]?.priceTs).toBeNull()
})

/** A reading that describes `ts`, by our own clock `provenTs`. */
const reading = (ts: number, provenTs: number, coin?: string): LiveEvent => ({
  type: "index",
  tick: { ts, provenTs, value: 60_000, source: "official" },
  ...(coin && { coin }),
})

it("names the index reading that the odds went by, and when it came in", async () => {
  const { clock, told, times } = timing()
  times.hear(reading(9_000, 40.4), 90)
  // Another coin's reading of the same moment came later, and so did the next one of this coin.
  times.hear(reading(9_000, 40.4, "ETH"), 95)
  // The same reading once more, as after a new start of the channel.
  times.hear(reading(9_000, 40.4), 97)
  times.hear(reading(10_000, 98), 99)
  times.decided("r-A-1", "BTC", 40)
  expect(times.momentsOf("r-A-1")).toBeNull()
  await times.time(request, () => {
    clock.now = 130.25
    return Promise.resolve({ status: "filled" } as Order)
  })
  expect(told).toMatchObject([
    { indexTs: 40, indexHeardTs: 90, sentTs: 100, answeredTs: 130.25 },
  ])
  // The log takes whole milliseconds.
  expect(lineTimes(times.momentsOf("r-A-1"))).toEqual({
    ...{ indexTs: 40, indexHeardTs: 90, sentTs: 100, answeredTs: 130 },
  })
  expect(timesWords("r-A-1", told[0]!)).toContain(
    "sent 60 ms after the second of its index and 10 ms after that index came in."
  )
})

it("knows when an order left before its answer is here", () => {
  const { times } = timing()
  void times.time(request, () => new Promise(() => undefined))
  expect(lineTimes(times.momentsOf("r-A-1"))).toEqual({ sentTs: 100 })
  expect(lineTimes(times.momentsOf("r-A-2"))).toBeUndefined()
})

it("does not look for the save of an order before the order has left", async () => {
  const { told, times } = timing()
  const store = times.watch(memoryStore())
  await store.compareAndSwap("bot/o/state.json", '{"a":"r-A-1"}', null)
  await times.time(request, () => {
    expect(times.momentsOf("r-A-1")).toMatchObject({ decidedTs: null })
    return Promise.resolve({ status: "filled" } as Order)
  })
  expect(told).toMatchObject([{ decidedTs: 100, savedTs: 100 }])
  expect(times.momentsOf("r-A-1")).toEqual(told[0])
})

it("takes the first word of the exchange, whichever way it comes", async () => {
  const { clock, told, times } = timing()
  const listeners: ((order: Order) => void)[] = []
  const gateway: Parameters<OrderTimes["follow"]>[0] = {
    place: () => {
      for (const status of ["pending", "filled"] as const) {
        clock.now += 20
        for (const hear of listeners) hear({ ...request, status } as Order)
      }
      clock.now += 20
      return Promise.resolve({ status: "filled" } as Order)
    },
    onOrder: (hear) => {
      listeners.push(hear)
      return () => undefined
    },
    onFill: () => () => undefined,
  }
  times.follow(gateway)
  await gateway.place(request)
  expect(told).toMatchObject([{ sentTs: 100, answeredTs: 140 }])
})
