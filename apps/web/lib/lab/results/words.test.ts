import { expect, it } from "vitest"

import { countOfDays, luckWords, untilWords } from "./words"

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
  const until = (what: "start" | "step" | "data") =>
    untilWords({
      ...{ ...one, state: "running" },
      until: { day: "2027-01-20", what },
    })
  expect(until("start")).toBe("Begins on Jan 20, 2027 or later")
  expect(until("step")).toBe("Next step on Jan 20, 2027 or later")
  expect(until("data")).toBe("Collects data until Jan 20, 2027")
  expect(untilWords({ ...one, state: "running", until: null })).toBe(
    "No end written down"
  )
})
