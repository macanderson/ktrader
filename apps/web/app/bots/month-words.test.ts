import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import {
  middlesWords,
  monthNote,
  projectedWords,
  projectionSource,
} from "./month-words"

const ends = (low: number, middle: number, high: number) => ({
  low: low * DOLLAR,
  middle: middle * DOLLAR,
  high: high * DOLLAR,
})
const projected = {
  ...{ low: -30 * DOLLAR, high: 60 * DOLLAR, tellsEdge: false },
  whole: ends(-10, 25, 60),
  half: ends(-20, 10, 40),
  none: ends(-30, -5, 20),
}

describe("a month against its projection, in words", () => {
  it("leads with the range and gives the three middles apart from it", () => {
    expect(projectedWords(projected)).toMatch(/^.\$30 to \$60$/)
    expect(middlesWords(projected)).toMatch(/^\$25 \/ \$10 \/ .\$5$/)
  })

  it("says what a month in the range shows of the edge, or that it proves nothing", () => {
    const within = { verdict: "within", made: 5 * DOLLAR, projected } as const
    expect(monthNote(within)).toBe("Cannot tell the edge from none")
    // The low end with all the edge is ten dollars lost.
    expect(monthNote({ ...within, made: -11 * DOLLAR })).toBe(
      "Too low for all of the edge"
    )
    const sure = { ...projected, tellsEdge: true }
    expect(monthNote({ ...within, projected: sure })).toBeNull()
    expect(monthNote({ ...within, verdict: "below" })).toBeNull()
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
