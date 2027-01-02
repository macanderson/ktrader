import { describe, expect, it } from "vitest"

import { beforeWords, periodOf } from "./periods"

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

  it("begin with the account for all time", () => {
    expect(periodOf("all", "2027-01-02")).toEqual({
      ...{ from: null, to: "2027-01-02" },
    })
  })

  it("name the period before", () => {
    expect(beforeWords({ from: "2027-01-02", to: "2027-01-02" })).toBe(
      "the day before"
    )
    expect(beforeWords({ from: "2026-12-27", to: "2027-01-02" })).toBe(
      "the 7 days before"
    )
  })
})
