import type { Decision } from "@ktrader/core/records/decisions"
import { describe, expect, it } from "vitest"

import { decisionWords } from "./live-words"

describe("a decision that bought a part of a contract", () => {
  it("says the ordered and the filled part to the hundredth", () => {
    const decision: Decision = {
      ticker: "TEST-1",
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
