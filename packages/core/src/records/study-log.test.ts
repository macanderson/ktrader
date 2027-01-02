import { expect, it } from "vitest"

import { ruleWith, viewWith } from "../sim/testing"
import { bookAtPrice, turnInput } from "./study-log"

const level = (price: number, qty: number) => ({ price, qty })
const book = {
  ...{ ticker: "TEST-1", ts: 900, seq: 12 },
  bids: [level(4_800, 300), level(4_600, 500)],
  asks: [level(5_000, 200), level(5_300, 100)],
}

it("tells nobody at a price from a price that nobody knows", () => {
  const at = (side: "bid" | "ask", price: number, seen = book) =>
    bookAtPrice({ heardTs: 950, book: seen }, side, price).qty
  expect(at("bid", 4_600)).toBe(500)
  expect(at("bid", 4_700)).toBe(0)
  expect(at("bid", 4_000)).toBe(0)
  expect(at("ask", 5_300)).toBe(100)
  const rest = { levels: 3, qty: 900 }
  const cut = { ...book, rest: { bids: rest, asks: rest } }
  expect(at("bid", 4_700, cut)).toBe(0)
  expect(at("bid", 4_000, cut)).toBeNull()
  expect(at("ask", 5_400, cut)).toBeNull()

  const quote = {
    ...{ ticker: "TEST-1", ts: 900, last: null },
    ...{ bid: 4_800, bidQty: 300, ask: 5_000, askQty: 200 },
  }
  const best = (side: "bid" | "ask", price: number) =>
    bookAtPrice({ heardTs: 950, quote }, side, price)
  expect(best("bid", 4_800)).toEqual({
    ...{ heardTs: 950, ts: 900, seq: null, from: "quotes", qty: 300 },
    ...{ bid: 4_800, bidQty: 300, ask: 5_000, askQty: 200 },
  })
  expect(best("bid", 4_900).qty).toBe(0)
  expect(best("bid", 4_700).qty).toBeNull()
  expect(best("ask", 5_100).qty).toBeNull()
})

it("keeps what the rule compares, and null for what was not known", () => {
  const view = {
    ...viewWith({ bid: 4_800, ask: 5_000, quoteAgeMs: Infinity }),
    past: { mid: () => 4_700, index: () => 60_000, bigNet: () => null },
  }
  const entry = { kind: "price_move", move: 2, seconds: 30 } as const
  const moved = ruleWith({ entry: { ...entry, stance: "follow" } })
  expect(turnInput(moved, view, 2)).toMatchObject({
    ...{ bid: 4_800, ask: 5_000, quoteAgeMs: null, index: 60_000 },
    ...{ indexTs: null, minuteTs: null, entries: 2, openOrders: 0 },
    past: { seconds: 30, value: 4_700 },
  })
  expect(
    turnInput(ruleWith({ entry: { kind: "leader", pick: "leader" } }), view, 0)
  ).not.toHaveProperty("past")
})

it("keeps the odds of the model that sets the stake, where there is one", () => {
  const view = viewWith({ bid: 4_800, ask: 5_000 })
  const rule = ruleWith({ entry: { kind: "leader", pick: "leader" } })
  const stakeOdds = { modelVersion: "abc", odds: 0.6 }
  expect(turnInput(rule, { ...view, stakeOdds }, 0).stakeOdds).toEqual(
    stakeOdds
  )
  expect(turnInput(rule, view, 0)).not.toHaveProperty("stakeOdds")
})
