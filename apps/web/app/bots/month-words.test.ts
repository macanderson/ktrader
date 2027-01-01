import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import {
  edgeWords,
  marketsWords,
  middlesWords,
  MONTH_NOTES,
  MONTH_WORDS,
  partOfMonth,
  projectedWords,
  projectionSource,
  restWords,
} from "./month-words"

const ends = (low: number, middle: number, high: number) => ({
  low: low * DOLLAR,
  middle: middle * DOLLAR,
  high: high * DOLLAR,
})
const projected = {
  ...{ low: -30 * DOLLAR, high: 60 * DOLLAR },
  whole: ends(-10, 25, 60),
  half: ends(-20, 10, 40),
  none: ends(-30, -5, 20),
}

describe("a month against its projection, in words", () => {
  it("leads with the range and gives the three middles apart from it", () => {
    expect(projectedWords(projected)).toMatch(/^.\$30 to \$60$/)
    expect(middlesWords(projected)).toMatch(/^\$25 \/ \$10 \/ .\$5$/)
  })

  it("gives a verdict against or for the edge its rate, and never as a finding", () => {
    expect(MONTH_NOTES.low).toBe(
      "About 1 month in 20 is this low with all of the edge"
    )
    expect(MONTH_NOTES.high).toBe(
      "About 1 month in 20 gets this high with no edge"
    )
    expect(MONTH_NOTES.part).toContain("1 in 20")
    // Between the two ends the verdict itself says that nothing can be told.
    expect(MONTH_WORDS.unclear).toBe("Cannot tell the edge from none")
    expect(MONTH_NOTES.unclear).toBeNull()
    expect(MONTH_NOTES.not_over).toBeNull()
  })

  it("says how much of a month there is, and how many markets were found of those projected", () => {
    expect(partOfMonth({ days: 31, isWhole: true })).toBeNull()
    expect(partOfMonth({ days: 10.6, isWhole: false })).toBe("11 days of it")
    expect(partOfMonth({ days: 1.2, isWhole: false })).toBe("1 day of it")
    expect(partOfMonth({ days: 0.2, isWhole: false })).toBe(
      "Less than a day of it"
    )
    expect(marketsWords({ markets: { found: 1042, projected: 57.6 } })).toBe(
      "1,042 of 58"
    )
  })

  it("says what the trades made that no test projected, where there are some", () => {
    expect(restWords({ rest: { trades: 0, made: 0 } })).toBeNull()
    expect(restWords({ rest: { trades: 1, made: 2 * DOLLAR } })).toBe(
      "Without +$2.00 from 1 trade that no test projected"
    )
  })

  it("names the two ends that the verdict goes by", () => {
    const each = (low: number, high: number) => ({ low, middle: 0, high })
    expect(
      edgeWords({
        ...{ made: 230, whole: each(120, 700), half: each(0, 0) },
        none: each(-500, 290),
      })
    ).toBe("All of the edge from $0.012, none up to $0.029")
  })

  it("names the days and the trades behind it, and that the rule was chosen on them", () => {
    expect(
      projectionSource({
        from: "2026-10-01",
        through: "2026-11-30",
        trades: 1240,
      })
    ).toBe(
      "Projected from 1,240 trades of the tests, Oct 1 to Nov 30, all from before the run. The strategies were chosen with some of these weeks in view, so new weeks can bring less."
    )
  })
})
