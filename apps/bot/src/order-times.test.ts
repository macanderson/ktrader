/** The five times of an order, by a clock that a test moves. */
import type { MarketSpec, Order, OrderRequest } from "@ktrader/core"
import { memoryStore } from "@ktrader/db"
import { expect, it } from "vitest"

import type { FiveTimes } from "./order-times"
import { OrderTimes, timesWords } from "./order-times"

const request = { clientId: "r-A-1", ticker: "A" } as OrderRequest

function timing() {
  const clock = { now: 100 }
  const told: FiveTimes[] = []
  const times = new OrderTimes(
    () => clock.now,
    (_id, five) => told.push(five)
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
