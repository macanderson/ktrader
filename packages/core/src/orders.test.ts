import { describe, expect, it } from "vitest"

import { contractsText, isSaleOrder, WAITING_AT_TARGET } from "./orders"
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

describe("an order that sells", () => {
  it("says that it may only close, or waits at the target of its rule", () => {
    const sale = (reduceOnly: boolean, reason: string) =>
      isSaleOrder({ reduceOnly, reason })
    expect(sale(true, "The target is reached.")).toBe(true)
    // The saved words of this order are what tells it from a purchase of NO.
    expect(WAITING_AT_TARGET).toBe("Waiting at the profit target.")
    expect(sale(false, WAITING_AT_TARGET)).toBe(true)
    expect(sale(false, "The odds beat the price.")).toBe(false)
  })
})
