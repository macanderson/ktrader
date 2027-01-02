import { above, atLeast, below, between } from "@ktrader/core/gap-scan/payout"
import { describe, expect, it } from "vitest"

import { readStrike } from "./strike"

const fields = (
  type: string | null,
  floor: number | null = null,
  cap: number | null = null
) => ({ type, floor, cap })

describe("the strike in a sentence", () => {
  it("is a level that a tie does not reach", () => {
    expect(
      readStrike(
        "If the average is above 59799.99 at 10 PM EST on Jan 1, 2027, then the market resolves to Yes.",
        fields("greater", 59799.99)
      )
    ).toEqual({
      range: above(59799.99),
      sentence:
        "If the average is {strike} at 10 PM EST on Jan 1, 2027, then the market resolves to Yes.",
    })
  })

  it.each([
    ["at least 100", fields("greater_or_equal", 100), atLeast(100)],
    ["strictly greater than $3.3750", fields("greater", 3.375), above(3.375)],
    ["less than 40°", fields("less", null, 40), below(40)],
    ["between 48-49° fahrenheit", fields("between", 48, 49), between(48, 49)],
    ["above -100,000", fields("greater", -100_000), above(-100_000)],
    ["20+ points", fields("greater", 19.5), atLeast(20)],
  ])("reads %s", (words, said, range) => {
    expect(readStrike(`If it is ${words}, then`, said)?.range).toEqual(range)
  })

  it("takes the words when the field is a hair beside them", () => {
    expect(
      readStrike("If it is above 7099.9999.", fields("greater", 7100))?.range
    ).toEqual(above(7099.9999))
  })

  it("is not taken when Kalshi's fields say something else", () => {
    expect(readStrike("If it is above 50.", fields("greater", 60))).toBeNull()
    expect(
      readStrike("If it is above 50.", fields("less", null, 50))
    ).toBeNull()
    expect(
      readStrike("If it is between 1 and 2.", fields("between", 1, 3))
    ).toBeNull()
  })

  it("is not taken when there are two or none", () => {
    expect(
      readStrike("If A is above 5 and B is above 5.", fields("greater", 5))
    ).toBeNull()
    expect(readStrike("If it rains.", fields("greater", 5))).toBeNull()
  })
})
