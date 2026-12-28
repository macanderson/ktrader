import { describe, expect, it } from "vitest"

import { sealedWords } from "./sealed-words"

const UNTIL = Date.UTC(2027, 0, 17)
const WINDOWS = Date.UTC(2026, 11, 6)
const HOURS = Date.UTC(2026, 11, 17)

describe("the words about the weeks that are left out", () => {
  it("name both kinds of market and the moment they come back, in New York time", () => {
    expect(
      sealedWords({ until: UNTIL, windowsFrom: WINDOWS, hoursFrom: HOURS })
    ).toBe(
      "Left out until Jan 16, 2027, 7:00 PM ET: 15-minute windows that closed after Dec 5, 7:00 PM, and hourly contracts that closed after Dec 16, 7:00 PM. They are set aside for one test of the strategy."
    )
  })

  it("name only the kind that is left out", () => {
    expect(
      sealedWords({ until: UNTIL, windowsFrom: WINDOWS, hoursFrom: Infinity })
    ).toBe(
      "Left out until Jan 16, 2027, 7:00 PM ET: 15-minute windows that closed after Dec 5, 7:00 PM. They are set aside for one test of the strategy."
    )
    expect(
      sealedWords({ until: UNTIL, windowsFrom: Infinity, hoursFrom: HOURS })
    ).toBe(
      "Left out until Jan 16, 2027, 7:00 PM ET: hourly contracts that closed after Dec 16, 7:00 PM. They are set aside for one test of the strategy."
    )
  })
})
