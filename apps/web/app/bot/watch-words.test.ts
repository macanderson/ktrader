import { describe, expect, it } from "vitest"

import type { WatchedSign } from "./api"
import { readWords, signWords, watchPromise } from "./watch-words"

const sign = (changes: Partial<WatchedSign> = {}): WatchedSign => ({
  stage: "watching",
  wayToAlarm: 0.257,
  inDoubt: false,
  rangAt: null,
  read: 1_200,
  refused: 0,
  ...changes,
})
const RANG = Date.UTC(2027, 0, 4, 18)

describe("signWords", () => {
  it.each<[string, Partial<WatchedSign>, string, string | null]>([
    ["no alarm", {}, "No alarm", "25% of the way to one"],
    ["in doubt", { inDoubt: true }, "In doubt", "25% of the way to one"],
    [
      "a recent alarm, whatever the level is by now",
      { rangAt: RANG, wayToAlarm: 0, inDoubt: false },
      "Alarm on Jan 4",
      "0% of the way to another",
    ],
    ["nothing read yet", { read: 0 }, "No round yet", null],
    ["a series that waits", { stage: "waits" }, "Not read yet", null],
    [
      "a strategy without this sign",
      { stage: "cannot" },
      "Not for this strategy",
      null,
    ],
    [
      "a past that fills",
      { stage: "learning", read: 0 },
      "Learns what is usual",
      null,
    ],
  ])("says %s", (_, changes, state, detail) => {
    expect(signWords(sign(changes), "round")).toEqual({ state, detail })
  })

  it("never says 100% of a sign that has not rung", () => {
    expect(signWords(sign({ wayToAlarm: 0.9999 }), "day").detail).toBe(
      "99% of the way to one"
    )
  })
})

it("says how many rounds could not be used", () => {
  expect(readWords(sign())).toBe("1,200")
  expect(readWords(sign({ refused: 3 }))).toBe("1,200, 3 unread")
})

it("says how many false alarms all signs give together, and that they stop nothing", () => {
  const promise = (falseAlarmsAYear: number) =>
    watchPromise({ falseAlarmsAYear, dividedAmong: 8 })
  expect(promise(0.5)).toContain(
    "All 8 signs together give about one false alarm in 2 years by chance."
  )
  expect(promise(1)).toContain("about one false alarm a year")
  expect(promise(12)).toContain("about 12 false alarms a year")
  expect(promise(1)).toContain("stops nothing")
})
