import type { AgainstTest } from "@ktrader/core/strategy/against-test"
import { tradeStats } from "@ktrader/core/records/bot-trades"
import { describe, expect, it } from "vitest"

import {
  againstNote,
  foundWords,
  overOrUnder,
  ratioWords,
} from "./against-words"

const none = { stats: tradeStats([]) }
const some = { stats: { ...tradeStats([]), settled: 3 } }
const against = (over: Partial<AgainstTest>): AgainstTest => ({
  ...{ trades: null, profit: { kind: "in_line", difference: 0, margin: 1 } },
  ...{ money: null, madeEdge: 200, testedEdge: 190 },
  ...over,
})

describe("a run against its tests, in words", () => {
  it("gives the trades found as a ratio and as a count", () => {
    expect(ratioWords({ ratio: 46 / 50 })).toBe("0.92×")
    expect(foundWords({ found: 46, expected: 50.4 })).toBe("46 of 50")
    expect(foundWords({ found: 3, expected: 3.44 })).toBe("3 of 3.4")
  })

  it("is over or under by what the tests had promised", () => {
    const money = { made: 40_100_000, promised: 36_000_000 }
    expect(overOrUnder(against({ money }))).toBe(4_100_000)
    expect(overOrUnder(against({}))).toBeNull()
    expect(overOrUnder(null)).toBeNull()
  })

  it("says why there is nothing to compare, and adds nothing when there is", () => {
    expect(againstNote(null, some)).toContain("could not be read")
    expect(
      againstNote(
        against({ testedEdge: null, profit: { kind: "no_test" } }),
        some
      )
    ).toContain("no test")
    expect(
      againstNote(against({ profit: { kind: "no_trades" } }), none)
    ).toContain("No trade is over yet")
    expect(
      againstNote(
        against({
          profit: { kind: "too_few", side: "live", trades: 3, days: 1 },
        }),
        some
      )
    ).toContain("luck")
    expect(againstNote(against({}), some)).toBeNull()
  })
})
