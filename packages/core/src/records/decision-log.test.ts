import { describe, expect, it } from "vitest"

import type { LiveMarket } from "../engine"
import type { Rule } from "../rule"
import { ENTRIES_BY_CHANGE } from "../rules/pace-test"
import { NEW_RULE_STATE, stepRule } from "../sim/rule-engine"
import { CLOSE, viewWith } from "../sim/testing"
import { CONTRACT } from "../units"
import { replayDecision, savedDecision } from "./decision-log"

const AT = CLOSE - 400_000
const levels = (from: number, by: number, count: number) =>
  Array.from({ length: count }, (_, n) => ({
    ...{ price: from + n * by, qty: 100 * CONTRACT },
  }))
const LIVE: LiveMarket = {
  book: {
    ...{ ticker: "TEST-1", ts: AT - 3 },
    ...{ bids: levels(7_900, -100, 30), asks: levels(8_000, 100, 15) },
  },
  prints: Array.from({ length: 50 }, (_, n) => ({
    ...{ id: String(n), ticker: "TEST-1", ts: AT - 50 + n, price: 8_000 },
    ...{ qty: CONTRACT, taker: "yes" as const, block: false },
  })),
  arePrintsWhole: true,
  ages: { book: 3, prints: 1, index: 400 },
}
const view = viewWith({
  ...{ ts: AT, bid: 7_900, ask: 8_000, model: 0.86, blended: 0.86 },
  live: LIVE,
})
const made = {
  ...{ runId: "run", leg: null, clientId: "one", kind: "buy" as const },
  ...{ reason: "edge", trigger: { type: "book", agoMs: 4 } },
  ...{ state: NEW_RULE_STATE, price: 8_000, qty: 5 * CONTRACT },
}

describe("a kept decision", () => {
  it("has the top of the book, the newest trades and every age, and no more", () => {
    const { live } = savedDecision(ENTRIES_BY_CHANGE, view, made)
    expect(live?.book?.bids).toHaveLength(10)
    expect(live?.book?.bids[0]).toEqual([7_900, 100 * CONTRACT])
    expect(live?.book?.asks).toHaveLength(10)
    expect(live?.prints.map(({ ts }) => ts)).toEqual(
      Array.from({ length: 10 }, (_, n) => AT - 10 + n)
    )
    expect(live?.ages).toEqual(LIVE.ages)
  })

  it("leads to the same order again after it was saved as text", () => {
    const kept = JSON.parse(
      JSON.stringify(savedDecision(ENTRIES_BY_CHANGE, view, made))
    ) as ReturnType<typeof savedDecision>
    const again = replayDecision(ENTRIES_BY_CHANGE, kept)
    const then = stepRule(
      ENTRIES_BY_CHANGE,
      NEW_RULE_STATE,
      view,
      () => made.qty
    )
    expect(then.intents).toHaveLength(1)
    expect(again).toEqual(then)
  })

  it("leaves out what the odds were made from: the record of the prediction has that", () => {
    const basis = {
      mean: 1,
      sd: 1,
      market: 0.5,
      share: 0,
      error: 0,
      liveliness: 1,
    }
    const kept = savedDecision(ENTRIES_BY_CHANGE, { ...view, basis }, made)
    expect(kept).toEqual(savedDecision(ENTRIES_BY_CHANGE, view, made))
    expect(kept.view).not.toHaveProperty("basis")
  })

  it("keeps the prices of before that a rule of the movement asks for", () => {
    const rule: Rule = {
      ...ENTRIES_BY_CHANGE,
      entry: { kind: "price_move", seconds: 30, move: 2, stance: "follow" },
    }
    const moved = { ...view, past: { ...view.past, mid: () => 0.5 } }
    const { past } = savedDecision(rule, moved, made)
    expect(Object.keys(past)).toEqual(["0", "30"])
    expect(past["30"]?.mid).toBe(0.5)
  })
})
