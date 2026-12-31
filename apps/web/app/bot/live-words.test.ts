import type { Side } from "@ktrader/core"
import type { Decision } from "@ktrader/core/records/decisions"
import { describe, expect, it } from "vitest"

import type { Holding } from "./live"
import { decisionWords, goalWords, sideRuleWords } from "./live-words"

describe("a decision that bought a part of a contract", () => {
  it("says the ordered and the filled part to the hundredth", () => {
    const decision: Decision = {
      ticker: "KXBTC15M-26DEC301015-15",
      leg: null,
      outcome: "bought",
      side: "yes",
      turn: Date.UTC(2026, 11, 30, 15, 5),
      price: 7_900,
      odds: 0.85,
      edge: 484,
      limit: 8_000,
      qty: 1_650,
      filled: 16,
      paid: 7_900,
      why: null,
    }
    expect(decisionWords(decision)).toBe(
      "At 10:05 AM the bot called UP: buy 16.50 at 80¢ or better. 0.16 of 16.50 filled at 79¢."
    )
  })
})

describe("what has to happen for a position to pay", () => {
  type Price = Pick<Holding, "target" | "decimals">
  const goal = (ticker: string, side: Side, price: Price): string => {
    const worth = { side } as Holding["worth"]
    return goalWords({ ticker, kind: "updown", worth, ...price } as Holding)
  }

  it("names the coin of the contract and its target, to the last decimal", () => {
    const ether = { target: 3_012.5, decimals: 2 }
    const ripple = { target: 2.1234, decimals: 4 }
    expect(
      goal("KXBTC15M-26DEC091500-00", "yes", { target: 50_075.22, decimals: 2 })
    ).toBe("Pays $1 a contract if Bitcoin ends at $50,075.22 or above.")
    expect(goal("KXETH15M-26DEC091500-00", "no", ether)).toBe(
      "Pays $1 a contract if Ethereum ends below $3,012.50."
    )
    expect(goal("KXXRP15M-26DEC091500-00", "yes", ripple)).toBe(
      "Pays $1 a contract if XRP ends at $2.1234 or above."
    )
  })

  it("adds nothing to a target that ends in 99, as it does to the stored level of a ladder", () => {
    const target = { target: 50_299.99, decimals: 2 }
    expect(goal("KXBTC15M-26DEC091500-00", "yes", target)).toBe(
      "Pays $1 a contract if Bitcoin ends at $50,299.99 or above."
    )
  })

  it("says what it can while the target or the coin is not known", () => {
    const unknown = { target: null, decimals: undefined }
    expect(goal("KXETH15M-26DEC091500-00", "yes", unknown)).toBe(
      "Pays $1 a contract if Ethereum ends at the target or above."
    )
    expect(goal("TEST-1", "no", unknown)).toBe(
      "Pays $1 a contract if the price ends below the target."
    )
  })
})

describe("what the rule makes of a side", () => {
  const needs = { needed: 50, neededBelow: 100 }
  it.each([
    [{ edge: 60, meets: true }, needs, "Cheap enough"],
    [{ edge: 40, meets: false }, needs, "Too dear"],
    [{ edge: 300, meets: false }, needs, "Edge too large"],
    [{ edge: 300, meets: true }, { needed: 50 }, "Cheap enough"],
    // Nobody sells it, or there are no odds.
    [{ edge: null, meets: false }, needs, "–"],
    // A rule that does not go by the edge.
    [{ edge: 300, meets: true }, { needed: null }, "Wanted"],
    [{ edge: 300, meets: false }, { needed: null }, "Not wanted"],
  ])("%o with %o reads %s", (side, rule, words) => {
    expect(sideRuleWords(side, rule)).toBe(words)
  })
})
