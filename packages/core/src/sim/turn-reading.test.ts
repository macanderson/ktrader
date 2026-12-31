import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import { EVERY_MINUTE } from "../rules/learned-odds"
import type { Rule } from "../rule"
import { edgeAt } from "../rules/signal"
import { CONTRACT } from "../units"
import { judgeTurn, NEW_RULE_STATE, stepRule } from "./rule-engine"
import { CLOSE, market, OPEN, ruleWith, viewWith } from "./testing"
import {
  betterSide,
  buys,
  emptyTurn,
  highestPrice,
  nextTurn,
  readingNow,
  turnReading,
  turnsOf,
} from "./turn-reading"

const MINUTE = 60_000
/** With 14 minutes left. */
const TURN = OPEN + MINUTE

const EDGE = ruleWith({
  every: 60,
  maxEntries: 13,
  entry: { kind: "edge", minEdge: 1, odds: "model" },
  filters: { secondsLeft: { min: 120, max: 840 } },
})

const read = (changes: Partial<MarketView> = {}, rule = EDGE) => {
  const view = viewWith({ ts: TURN, ...changes })
  return turnReading(rule, view, TURN, judgeTurn(rule, view, TURN))
}

describe("one turn in numbers", () => {
  it("names the side, its price, the odds and the edge of both sides", () => {
    const reading = read({ model: 0.9 })
    expect(reading).toMatchObject({
      ticker: "TEST-1",
      turn: TURN,
      side: "yes",
      why: null,
      qty: CONTRACT,
      limit: 5_000,
      needed: 100,
    })
    expect(buys(reading)).toBe(true)
    const [up, down] = reading.sides
    expect(up).toMatchObject({ side: "yes", odds: 0.9, price: 5_000 })
    expect(up?.edge).toBeCloseTo(3_825)
    expect(up?.meets).toBe(true)
    expect(down).toMatchObject({ side: "no", price: 5_200, meets: false })
    expect(down?.odds).toBeCloseTo(0.1)
  })

  it("names the limit of the order after the bid for a rule that bids first", () => {
    const reading = read(
      { model: 0.9, bid: 7_800, ask: 8_000 },
      { ...EDGE, order: { kind: "take", maxSlippage: 0, bidFirst: 5 } }
    )
    // The bid is at 78¢. The order for the rest follows seconds later and pays up to 80¢.
    expect(reading.limit).toBe(8_000)
  })

  it("gives the price of DOWN and not that of UP when it buys DOWN", () => {
    expect(read({ model: 0.1 })).toMatchObject({
      side: "no",
      why: null,
      limit: 5_200,
    })
  })

  it("says that no side is good enough, and which one is better", () => {
    const reading = read({ model: 0.5 })
    expect(reading).toMatchObject({
      side: null,
      why: "no signal",
      qty: null,
      limit: null,
    })
    expect(buys(reading)).toBe(false)
    expect(betterSide(reading)?.side).toBe("yes")
    // Half is what it is worth, so it would have to cost less than now.
    expect(reading.highest).toBeLessThan(5_000)
  })

  it("names the highest edge of a rule that has one, and says of a larger edge that it does not meet the rule", () => {
    const small = {
      ...EDGE,
      entry: { ...EDGE.entry, minEdge: 0.5, maxEdge: 1 },
    } as Rule
    const seen = (model: number) => {
      const { why, needed, neededBelow, sides } = read(
        { model, ask: 5_100 },
        small
      )
      return [why, needed, neededBelow, sides[0]?.meets]
    }
    expect(seen(0.535)).toEqual([null, 50, 100, true])
    expect(seen(0.55)).toEqual(["no signal", 50, 100, false])
    expect(read({ model: 0.55, ask: 5_100 })).not.toHaveProperty("neededBelow")
  })

  it("has no edge without odds, and no better side", () => {
    const reading = read({ model: null })
    expect(reading.sides.map(({ edge }) => edge)).toEqual([null, null])
    expect(reading.highest).toBeNull()
    expect(betterSide(reading)).toBeNull()
  })

  it("keeps what kept the rule out, with the numbers all the same", () => {
    const reading = read({ model: 0.9, bid: 3_000 })
    expect(reading).toMatchObject({ side: null, why: "spread" })
    expect(reading.sides[0]?.meets).toBe(true)
  })

  it("says for a rule without a needed edge which side it wants", () => {
    const reading = read(
      {},
      ruleWith({ entry: { kind: "always", side: "no" } })
    )
    expect(reading).toMatchObject({ side: "no", needed: null, highest: null })
    expect(reading.sides.map(({ meets }) => meets)).toEqual([false, true])
  })

  it("survives the way through a document", () => {
    const reading = read({ model: 0.9, quoteAgeMs: Infinity })
    expect(reading.ageMs).toBeNull()
    expect(JSON.parse(JSON.stringify(reading))).toEqual(reading)
  })

  it("has nothing to show for a turn that nobody judged", () => {
    expect(emptyTurn(market(), TURN, TURN + 6_000, "missed")).toMatchObject({
      ticker: "TEST-1",
      closeTs: CLOSE,
      why: "missed",
      side: null,
      sides: [],
    })
  })
})

describe("the highest price that still meets the rule", () => {
  it.each(["yes", "no"] as const)(
    "is good enough for %s, and the next one up is not",
    (side) => {
      for (const model of [0.13, 0.31, 0.5, 0.777, 0.88]) {
        const view = viewWith({ model })
        const price = highestPrice(EDGE, side, view)
        expect(price).not.toBeNull()
        if (price === null) continue
        expect(edgeAt(EDGE, side, price, view, "model")).toBeGreaterThanOrEqual(
          100
        )
        expect(edgeAt(EDGE, side, price + 100, view, "model")).toBeLessThan(100)
      }
    }
  )

  it("stays inside the prices that the rule may pay", () => {
    expect(highestPrice(EDGE, "yes", viewWith({ model: 0.99 }))).toBe(9_000)
    expect(highestPrice(EDGE, "yes", viewWith({ model: 0.05 }))).toBeNull()
  })

  it("agrees with the rule: it buys at that price and not one cent above", () => {
    const view = viewWith({ model: 0.62, ts: TURN })
    const highest = highestPrice(EDGE, "yes", view) ?? 0
    const at = (ask: number) =>
      judgeTurn(EDGE, { ...view, ask, bid: ask - 100 }, TURN).side
    expect(at(highest)).toBe("yes")
    expect(at(highest + 100)).not.toBe("yes")
  })
})

describe("what the rule would do right now", () => {
  it("is what the rule does when its turn comes", () => {
    for (const model of [0.2, 0.5, 0.8]) {
      const view = viewWith({ ts: TURN, model })
      const now = readingNow(EDGE, view)
      const { intents } = stepRule(EDGE, NEW_RULE_STATE, view)
      expect(buys(now)).toBe(intents.length > 0)
      expect(now.qty).toBeNull()
    }
  })

  it("says that it is too early or too late", () => {
    const why = (ts: number) =>
      readingNow(EDGE, viewWith({ model: 0.9, ts })).why
    expect(why(OPEN + 1_000)).toBe("early")
    expect(why(CLOSE - 30_000)).toBe("late")
  })
})

describe("the turns of a window", () => {
  it("are the thirteen minutes from 14 to 2 before the close", () => {
    const turns = turnsOf(EVERY_MINUTE, market())
    expect(turns).toHaveLength(13)
    expect(turns[0]).toBe(CLOSE - 14 * MINUTE)
    expect(turns.at(-1)).toBe(CLOSE - 2 * MINUTE)
  })

  it("are none for a rule that does not go by turns", () => {
    expect(turnsOf(ruleWith(), market())).toEqual([])
    expect(nextTurn(ruleWith(), market(), OPEN)).toBeNull()
  })

  it("name the next one, and none after the last", () => {
    const next = (now: number) => nextTurn(EDGE, market(), now)
    expect(next(OPEN)).toBe(TURN)
    expect(next(TURN)).toBe(TURN + MINUTE)
    expect(next(TURN + 1)).toBe(TURN + MINUTE)
    expect(next(CLOSE - 2 * MINUTE)).toBeNull()
  })
})
