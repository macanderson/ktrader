import { describe, expect, it } from "vitest"

import { shiftToShow } from "./swipe-row"

/** A phone that is 375 pixels wide, with the row from edge to edge. */
const row = { left: 0, right: 375 }

describe("shiftToShow", () => {
  it("leaves a row alone whose choice is in view", () => {
    expect(shiftToShow(row, { left: 120, right: 200 })).toBe(0)
    // The first one is as far to the left as the row goes, and a browser stops there.
    expect(shiftToShow(row, { left: 32, right: 90 })).toBe(0)
  })

  it("brings in a choice that is cut off on either side, with a bit of the next one", () => {
    expect(shiftToShow(row, { left: 320, right: 400 })).toBe(57)
    expect(shiftToShow(row, { left: -60, right: 20 })).toBe(-92)
  })

  it("shows the beginning of a choice that is wider than the row", () => {
    expect(shiftToShow(row, { left: 100, right: 700 })).toBe(68)
  })
})
