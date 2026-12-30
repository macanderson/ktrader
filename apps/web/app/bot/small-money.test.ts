import { describe, expect, it } from "vitest"
import { paidDollars, signedPaidDollars } from "./small-money"

describe("money for a part of a contract", () => {
  it.each([
    [0, "$0.00"],
    [1, "under 1¢"],
    // A hundredth of a contract at 80 cents and its fee.
    [8_112, "under 1¢"],
    [9_999, "under 1¢"],
    [10_000, "$0.01"],
    [9_734_400, "$9.73"],
  ])("says what %d millionths of a dollar are", (amount, text) => {
    expect(paidDollars(amount)).toBe(text)
  })

  it.each([
    [0, "$0.00"],
    [1_888, "+under 1¢"],
    [-8_112, "−under 1¢"],
    [10_000, "+$0.01"],
    [-9_734_400, "−$9.73"],
  ])("keeps the sign of a result of %d millionths", (amount, text) => {
    expect(signedPaidDollars(amount)).toBe(text)
  })
})
