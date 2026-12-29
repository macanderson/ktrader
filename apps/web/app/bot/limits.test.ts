import { DEFAULT_LIMITS } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import {
  LIMIT_FIELDS,
  type LimitField,
  limitsProblem,
  limitText,
  limitTexts,
  limitWords,
  parseLimit,
  parseLimits,
} from "./limits"

const field = (key: LimitField["key"]): LimitField => {
  const found = LIMIT_FIELDS.find((one) => one.key === key)
  if (!found) throw new Error(`There is no field for ${key}.`)
  return found
}

describe("a limit as it is typed", () => {
  it.each([
    ["maxDailyLoss", "25", 25_000_000],
    ["maxDailyLoss", "$25", 25_000_000],
    ["maxDailyLoss", " 2.5 ", 2_500_000],
    ["maxDailyLoss", "0.25", 250_000],
    ["maxDailyLoss", "0.01", 10_000],
    ["maxDailyLoss", "1,000", 1_000_000_000],
    // A float would make this 0.30000000000000004 dollars.
    ["maxDailyLoss", "0.3", 300_000],
    ["maxOrderContracts", "10", 10],
    ["maxQuoteAgeMs", "2", 2_000],
    ["maxQuoteAgeMs", "0.25", 250],
    ["minSecondsToClose", "0", 0],
    ["minSecondsToClose", "30", 30],
  ] as const)("reads %s %j as %d", (key, typed, value) => {
    expect(parseLimit(field(key), typed)).toEqual({ value })
  })

  it.each([
    ["maxDailyLoss", "", "Enter a number."],
    ["maxDailyLoss", "ten", "Enter a number, such as 25 or 2.5."],
    [
      "maxDailyLoss",
      "-5",
      "Enter at least $0.01. To keep the bot from trading, stop it.",
    ],
    ["maxDailyLoss", "1e3", "Enter a number, such as 25 or 2.5."],
    ["maxDailyLoss", "2.505", "Enter at most 2 digits after the point."],
    [
      "maxDailyLoss",
      "0",
      "Enter at least $0.01. To keep the bot from trading, stop it.",
    ],
    ["maxDailyLoss", "1000000.01", "Enter at most $1000000."],
    ["maxOrderContracts", "2.5", "Enter a whole number."],
    ["maxOrderContracts", "0", "Enter at least 1."],
    ["maxOpenOrders", "10001", "Enter at most 10000."],
    ["maxQuoteAgeMs", "0.05", "Enter at least 0.1 seconds."],
    ["maxQuoteAgeMs", "61", "Enter at most 60 seconds."],
    ["minSecondsToClose", "3601", "Enter at most 3600 seconds."],
  ] as const)("says what is wrong with %s %j", (key, typed, problem) => {
    expect(parseLimit(field(key), typed)).toEqual({ problem })
  })

  it("shows a limit the way it can be typed back", () => {
    for (const one of LIMIT_FIELDS) {
      const value = DEFAULT_LIMITS[one.key]
      expect(parseLimit(one, limitText(one, value))).toEqual({ value })
    }
    expect(limitText(field("maxDailyLoss"), 25_000_000)).toBe("25")
    expect(limitText(field("maxDailyLoss"), 2_500_000)).toBe("2.5")
    expect(limitText(field("maxQuoteAgeMs"), 2_000)).toBe("2")
    expect(limitText(field("maxQuoteAgeMs"), 250)).toBe("0.25")
  })

  it("lists a limit with its unit", () => {
    expect(limitWords(field("maxDailyLoss"), 25_000_000)).toBe("$25.00")
    expect(limitWords(field("maxOrderContracts"), 10)).toBe("10")
    expect(limitWords(field("maxQuoteAgeMs"), 2_000)).toBe("2.0 s")
    expect(limitWords(field("minSecondsToClose"), 30)).toBe("30 s")
  })
})

describe("the form of limits", () => {
  it("gives back the limits it was filled with", () => {
    expect(parseLimits(limitTexts(DEFAULT_LIMITS))).toEqual({
      ok: true,
      limits: DEFAULT_LIMITS,
    })
  })

  it("names every field that is wrong", () => {
    const texts = {
      ...limitTexts(DEFAULT_LIMITS),
      maxDailyLoss: "",
      maxOpenOrders: "many",
    }
    expect(parseLimits(texts)).toEqual({
      ok: false,
      problems: {
        maxDailyLoss: "Enter a number.",
        maxOpenOrders: "Enter a number, such as 25 or 2.5.",
      },
    })
  })

  it("takes an empty field for no limit only where a limit may be off", () => {
    const limits = {
      ...DEFAULT_LIMITS,
      maxDailyLoss: null,
      maxOrderContracts: null,
    }
    const texts = limitTexts(limits)
    expect(texts).toMatchObject({ maxDailyLoss: "", maxOrderContracts: "" })
    expect(parseLimits(texts, true)).toEqual({ ok: true, limits })
    expect(parseLimits(texts)).toEqual({
      ok: false,
      problems: {
        maxDailyLoss: "Enter a number.",
        maxOrderContracts: "Enter a number.",
      },
    })
    // A zero is a mistake and never means "no limit".
    expect(parseLimits({ ...texts, maxDailyLoss: "0" }, true).ok).toBe(false)
  })
})

describe("limits that arrive over the network", () => {
  it("accepts the bot's own defaults", () => {
    expect(limitsProblem(DEFAULT_LIMITS)).toBeNull()
  })

  it("accepts null for no limit only where a limit may be off", () => {
    const limits = { ...DEFAULT_LIMITS, maxDailyLoss: null }
    expect(limitsProblem(limits, true)).toBeNull()
    expect(limitsProblem(limits)).toContain("Loss in a day")
    // One that is missing is not one that was taken away.
    const { maxDailyLoss, ...others } = DEFAULT_LIMITS
    expect(maxDailyLoss).toBeGreaterThan(0)
    expect(limitsProblem(others, true)).toContain("Loss in a day")
  })

  it.each([
    [null, "The limits are missing."],
    [[], "The limits are missing."],
    ["limits", "The limits are missing."],
    [{ ...DEFAULT_LIMITS, more: 1 }, '"more" is not a limit.'],
    [
      { ...DEFAULT_LIMITS, maxDrawdown: 1e21 },
      "Fall from the best point: Enter a number.",
    ],
    [
      { ...DEFAULT_LIMITS, maxOrdersPerMinute: Number.NaN },
      "Orders a minute: Enter a number.",
    ],
    [
      { ...DEFAULT_LIMITS, maxOpenLoss: 5_000 },
      "Loss on everything open: Enter at least $0.01. To keep the bot from trading, stop it.",
    ],
  ])("refuses %j", (limits, problem) => {
    expect(limitsProblem(limits)).toBe(problem)
  })
})
