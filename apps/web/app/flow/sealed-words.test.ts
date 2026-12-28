import { describe, expect, it } from "vitest"

import { sealedWords } from "./sealed-words"

describe("the words about the weeks that are left out", () => {
  it("name the windows and the moment they come back, in New York time", () => {
    expect(
      sealedWords({
        until: Date.UTC(2027, 0, 17),
        windowsFrom: Date.UTC(2026, 11, 6),
      })
    ).toBe(
      "Left out until Jan 16, 2027, 7:00 PM ET: 15-minute windows that closed after Dec 5, 7:00 PM. They are set aside for one test of the strategy."
    )
  })
})
