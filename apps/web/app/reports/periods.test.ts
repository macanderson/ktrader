import { describe, expect, it } from "vitest"

import { periodOf } from "./periods"

describe("the time frames of the Reports page", () => {
  it("end today and hold as many days as they say", () => {
    expect(periodOf("today", "2027-01-02")).toEqual({
      ...{ from: "2027-01-02", to: "2027-01-02" },
    })
    expect(periodOf("week", "2027-01-02")).toEqual({
      ...{ from: "2026-12-27", to: "2027-01-02" },
    })
    expect(periodOf("month", "2027-01-02")).toEqual({
      ...{ from: "2026-12-04", to: "2027-01-02" },
    })
  })

  it("follow the calendar for a month and a year", () => {
    expect(periodOf("thisMonth", "2027-03-15")).toEqual({
      ...{ from: "2027-03-01", to: "2027-03-15" },
    })
    expect(periodOf("lastMonth", "2027-03-15")).toEqual({
      ...{ from: "2027-02-01", to: "2027-02-28" },
    })
    expect(periodOf("lastMonth", "2027-01-02")).toEqual({
      ...{ from: "2026-12-01", to: "2026-12-31" },
    })
    expect(periodOf("year", "2027-03-15")).toEqual({
      ...{ from: "2027-01-01", to: "2027-03-15" },
    })
  })

  it("begin a week on Monday and a quarter with its first month", () => {
    // Saturday 2 January 2027, and a Monday.
    expect(periodOf("thisWeek", "2027-01-02")).toEqual({
      ...{ from: "2026-12-28", to: "2027-01-02" },
    })
    expect(periodOf("thisWeek", "2026-12-28").from).toBe("2026-12-28")
    expect(periodOf("yesterday", "2027-01-01")).toEqual({
      ...{ from: "2026-12-31", to: "2026-12-31" },
    })
    expect(periodOf("quarter", "2027-06-30")).toEqual({
      ...{ from: "2027-04-01", to: "2027-06-30" },
    })
    expect(periodOf("lastQuarter", "2027-01-02")).toEqual({
      ...{ from: "2026-10-01", to: "2026-12-31" },
    })
  })

  it("begin with the account for all time", () => {
    expect(periodOf("all", "2027-01-02")).toEqual({
      ...{ from: null, to: "2027-01-02" },
    })
  })
})
