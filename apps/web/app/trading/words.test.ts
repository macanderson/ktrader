import { describe, expect, it } from "vitest"

import type { ClassEdge } from "./model"
import { togetherWords } from "./words"

const DOLLAR = 1_000_000
const live = { trades: 48, days: 20, net: 500, margin: 100 }

const edge = (
  comparison: ClassEdge["comparison"],
  rest: Partial<ClassEdge> = {}
): Parameters<typeof togetherWords>[0] => ({
  ...{ live, made: 24 * DOLLAR, promised: 30 * DOLLAR, comparison },
  ...rest,
})

describe("what the edge of an asset class says", () => {
  it("holds what was made against what the tests had promised", () => {
    expect(
      togetherWords(edge({ kind: "in_line", difference: -100, margin: 200 }))
    ).toBe(
      "48 trades made +$24.00. By their tests they would have made +$30.00."
    )
  })

  it("says how much is missing where it is too early, and on which side", () => {
    expect(
      togetherWords(edge({ kind: "too_few", side: "live", trades: 4, days: 2 }))
    ).toMatch(/It takes \d+ trades on \d+ days to tell more\.$/)
    expect(
      togetherWords(edge({ kind: "too_few", side: "test", trades: 4, days: 2 }))
    ).toMatch(/The tests are too short to tell more\.$/)
  })

  it("says why there is nothing to compare", () => {
    expect(togetherWords(edge({ kind: "no_test" }, { live: null }))).toBe(
      "None of these strategies has been tested on these contracts, so there is nothing to compare."
    )
    expect(togetherWords(edge({ kind: "no_trades" }, { live: null }))).toBe(
      "No trade has a result yet. The first one starts the comparison."
    )
  })
})
