import type { KnownEvent } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import type { DayView } from "./api"
import { ignoredWords, missingIn } from "./calendar"

const event: KnownEvent = {
  id: "test",
  quietFrom: 40,
  quietTo: 60,
  knownFrom: 0,
}
const day = (from: number, events?: KnownEvent[]): DayView => ({
  name: `day-${from}.bin`,
  day: "2026-10-05",
  from,
  to: from + 100,
  markets: 1,
  bytes: 1,
  locked: false,
  ...(events && { events }),
})

describe("the events of a dataset", () => {
  it("are missing as soon as one day has none", () => {
    expect(missingIn([day(0, [event]), day(100, [])])).toEqual([])
    expect(missingIn([day(0, [event]), day(100)])).toEqual(["skipNews"])
  })

  it("are spoken of only when a run went without them", () => {
    expect(ignoredWords(["skipNews"])).toEqual([
      expect.stringContaining("did not stay out around scheduled news"),
    ])
    expect(ignoredWords([])).toEqual([])
    // A result from before says nothing about it.
    expect(ignoredWords(undefined)).toEqual([])
  })
})
