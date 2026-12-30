import { describe, expect, it } from "vitest"

import { contractsText } from "./orders"
import { CONTRACT } from "./units"

describe("a number of contracts for people", () => {
  it.each([
    [16 * CONTRACT, "16"],
    [16, "0.16"],
    [1, "0.01"],
    [1_650, "16.50"],
    [1_647, "16.47"],
    [0, "0"],
    [999 * CONTRACT, "999"],
    [11_144 * CONTRACT, "11,144"],
    [165_202, "1,652.02"],
    [1_234_567 * CONTRACT, "1,234,567"],
    // A position in NO is below zero.
    [-250, "-2.50"],
    [-1_000 * CONTRACT, "-1,000"],
  ])("writes %i hundredths as %s", (qty, text) => {
    expect(contractsText(qty)).toBe(text)
  })
})
