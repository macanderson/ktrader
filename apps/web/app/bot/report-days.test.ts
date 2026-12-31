import { describe, expect, it } from "vitest"

import { askedDays, dayBefore, daysAddress, reportPeriod } from "./report-days"

/** 8:30 in the evening of 28 December in New York. In UTC it is the 29th. */
const NOW = Date.UTC(2026, 11, 29, 1, 30)

describe("the days of the report", () => {
  it("are the last seven of New York with today, unless the address names others", () => {
    const week = { days: "7", from: "2026-12-22", to: null }
    for (const asked of [null, "7", "x", "2026-02-31_2026-03-01", "_"])
      expect(reportPeriod(asked, NOW), String(asked)).toEqual(week)
    expect(reportPeriod("30", NOW)).toMatchObject({ from: "2026-11-29" })
    expect(reportPeriod("all", NOW)).toEqual({
      ...{ days: "all", from: null, to: null },
    })
  })

  it("can be two of one's own, which the address keeps", () => {
    const own = { from: "2026-12-01", to: "2026-12-15" }
    const asked = askedDays("own", own)
    expect(asked).toBe("2026-12-01_2026-12-15")
    expect(reportPeriod(asked, NOW)).toEqual({ days: "own", ...own })
    expect(daysAddress("/bot", "?tab=history", asked)).toBe(
      "/bot?tab=history&days=2026-12-01_2026-12-15"
    )
    expect(daysAddress("/bot", "?days=30&tab=history", null)).toBe(
      "/bot?tab=history"
    )
    expect(askedDays("7", own)).toBeNull()
    expect(askedDays("all", own)).toBe("all")
  })

  it("counts days of the calendar over a change of the clock", () => {
    // The clocks went forward on 8 March 2026.
    expect(dayBefore(Date.UTC(2026, 2, 9, 4, 30), 1)).toBe("2026-03-08")
  })
})
