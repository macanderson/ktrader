import { describe, expect, it } from "vitest"

import { fixedPlans } from "./fixed"

/** The instants of one kind of event during the week that starts on this Monday. */
function week(monday: string, kind: string): string[] {
  return fixedPlans(Date.parse(`${monday}T12:00Z`), 6)
    .filter((plan) => plan.kind === kind)
    .map(({ ts }) => new Date(ts).toISOString().slice(0, 16))
}

// The clocks in New York changed on March 14 and on November 7.
const WEEKS = [
  { name: "before March", monday: "2027-03-08", offset: 5 },
  { name: "after March", monday: "2027-03-15", offset: 4 },
  { name: "before November", monday: "2027-11-01", offset: 4 },
  { name: "after November", monday: "2027-11-08", offset: 5 },
]

const add = (day: string, days: number) =>
  new Date(Date.parse(day) + days * 24 * 60 * 60_000).toISOString().slice(0, 10)

describe.each(WEEKS)("the week $name", ({ monday, offset }) => {
  const utc = (hour: number) => String(hour + offset).padStart(2, "0")

  it("has Kalshi's maintenance on Thursday from three to five", () => {
    expect(week(monday, "kalshi-maintenance")).toEqual([
      `${add(monday, 3)}T${utc(3)}:00`,
    ])
    const [maintenance] = fixedPlans(Date.parse(`${add(monday, 3)}T12:00Z`), 0)
    expect(maintenance?.minutes).toBe(120)
  })

  it("has five days of stock trading", () => {
    const days = [0, 1, 2, 3, 4].map((ahead) => add(monday, ahead))
    expect(week(monday, "stocks-open")).toEqual(
      days.map((day) => `${day}T${utc(9)}:30`)
    )
    expect(week(monday, "stocks-close")).toEqual(
      days.map((day) => `${day}T${utc(16)}:00`)
    )
  })

  it("has options expire at eight in London's winter time", () => {
    expect(week(monday, "options-expiry")).toEqual([`${add(monday, 4)}T08:00`])
  })
})

describe("special days", () => {
  it("has no stock trading on a holiday, while options still expire", () => {
    const friday = "2027-01-01T08:00"
    expect(week("2026-12-28", "stocks-open")).toHaveLength(4)
    expect(week("2026-12-28", "options-expiry")).toEqual([friday])
  })

  it("closes early the day after Thanksgiving", () => {
    expect(week("2027-11-22", "stocks-close").slice(-2)).toEqual([
      "2027-11-24T21:00",
      "2027-11-26T18:00",
    ])
  })

  it("marks the last Friday of a month", () => {
    const titles = fixedPlans(Date.parse("2027-01-04T12:00Z"), 34)
      .filter(({ kind }) => kind === "options-expiry")
      .map(({ title, impact }) => [title, impact])
    expect(titles).toEqual([
      ["Weekly options expire", 1],
      ["Weekly options expire", 1],
      ["Weekly options expire", 1],
      ["Monthly options expire", 2],
      ["Weekly options expire", 1],
    ])
  })

  it("starts with the day it is in New York", () => {
    // Late on Friday there, already Saturday in London.
    const [first] = fixedPlans(Date.parse("2027-01-09T02:00Z"), 0)
    expect(new Date(first?.ts ?? 0).toISOString()).toBe(
      "2027-01-08T08:00:00.000Z"
    )
  })
})
