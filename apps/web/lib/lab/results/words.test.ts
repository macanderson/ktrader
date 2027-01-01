import { expect, it } from "vitest"

import {
  barWords,
  countOfDays,
  luckWords,
  partWords,
  sampleWords,
  untilWords,
  valueWords,
} from "./words"

it("says how often luck alone does as well, and never that it cannot", () => {
  const luck = { luck: "1 in 50.", versionsTried: null }
  expect(luckWords({ ...luck, luckShare: 0.04, versionsTried: 3 })).toBe(
    "4.0% of the time, after 3 versions"
  )
  expect(luckWords({ ...luck, luckShare: 0.38, versionsTried: 1 })).toBe(
    "38% of the time, after 1 version"
  )
  expect(luckWords({ ...luck, luckShare: 0.0002 })).toBe(
    "less than 0.1% of the time"
  )
  expect(luckWords({ ...luck, luckShare: null })).toBe("1 in 50.")
  expect(luckWords({ luck: null, luckShare: null, versionsTried: null })).toBe(
    "Not written down"
  )
})

it("says how many days, and until when", () => {
  expect([1, 28, null].map(countOfDays)).toEqual([
    "1 day",
    "28 days",
    "Not written down",
  ])
  const one = { id: "a", title: "A", subject: "a", waitsFor: null }
  const until = (what: "start" | "step" | "data", isOver = false) =>
    untilWords({
      ...{ ...one, state: "running" },
      until: { day: "2027-01-20", what, isOver },
    })
  expect(until("start")).toBe("Begins on Jan 20, 2027 or later")
  expect(until("step")).toBe("Next step on Jan 20, 2027 or later")
  expect(until("data")).toBe("Collects data until Jan 20, 2027")
  expect(until("step", true)).toBe("Next step was due on Jan 20, 2027")
  expect(until("data", true)).toBe("Data ended on Jan 20, 2027")
  expect(untilWords({ ...one, state: "running", until: null })).toBe(
    "No end written down"
  )
})

it("says how many there are, and how many of them are here", () => {
  expect(partWords({ all: 1, first: [1] }, "result")).toBe("1 result")
  expect(partWords({ all: 3, first: [1, 2, 3] }, "experiment")).toBe(
    "3 experiments"
  )
  expect(partWords({ all: 9, first: [1, 2] }, "result")).toBe("2 of 9 results")
})

it("says a bar, what was measured against it, and on how much", () => {
  const unit = "cents"
  expect(barWords({ bar: 0.5, direction: "at_least", unit })).toBe(
    "At least 0.5 cents"
  )
  expect(barWords({ bar: -2, direction: "at_most", unit })).toBe(
    "At most \u22122 cents"
  )
  expect(valueWords({ value: 0.1 + 0.2, margin: 0.6, unit })).toBe(
    "0.3 cents, give or take 0.6"
  )
  expect(valueWords({ value: 1, margin: null, unit })).toBe("1 cents")
  expect(valueWords({ value: null, margin: 1, unit })).toBe("Not measured")
  expect(sampleWords({ sampleCount: 1420, sampleDays: 30 })).toBe(
    "1,420 in 30 days"
  )
  expect(sampleWords({ sampleCount: 12, sampleDays: null })).toBe("12")
  expect(sampleWords({ sampleCount: null, sampleDays: 1 })).toBe("1 day")
})
