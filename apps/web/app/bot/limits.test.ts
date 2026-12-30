import { DEFAULT_LIMITS } from "@ktrader/core"
import { isLimits } from "@ktrader/db/bot"
import { describe, expect, it } from "vitest"

import {
  isLossShare,
  isShareText,
  LIMIT_FIELDS,
  type LimitField,
  limitsProblem,
  type LimitTexts,
  limitProblem,
  limitText,
  limitTexts,
  limitWords,
  parseLimit,
  parseLimits,
  parseShare,
  shareProblem,
  shareText,
  shareWords,
  SUMS_ONLY,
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
    // Kalshi takes hundredths of a contract. 29 x 0.01 as a float would be a hair more than 0.29.
    ["maxOrderContracts", "0.25", 0.25],
    ["maxOrderContracts", "0.29", 0.29],
    ["maxOrderContracts", "0.01", 0.01],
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
    ["maxOrderContracts", "2.505", "Enter at most 2 digits after the point."],
    ["maxOrderContracts", "0", "Enter at least 0.01."],
    ["maxOpenOrders", "2.5", "Enter a whole number."],
    ["maxQuoteAgeMs", "0.05", "Enter at least 0.1 seconds."],
  ] as const)("says what is wrong with %s %j", (key, typed, problem) => {
    expect(parseLimit(field(key), typed)).toEqual({ problem })
  })

  /** The most that can be typed for each limit, one step more, and how the page says the most. */
  const SUM = ["9007199254.74", "9007199254.75", "$9,007,199,254.74"] as const
  const COUNT = [
    "9007199254740991",
    "9007199254740992",
    "9,007,199,254,740,991",
  ] as const
  const MOST: Record<LimitField["key"], readonly [string, string, string]> = {
    maxOrderContracts: ["9007199254.74", "9007199254.75", "9,007,199,254.74"],
    maxMarketLoss: SUM,
    maxOpenLoss: SUM,
    maxDailyLoss: SUM,
    maxTotalLoss: SUM,
    maxDrawdown: SUM,
    maxOpenOrders: COUNT,
    maxOrdersPerMinute: COUNT,
    maxQuoteAgeMs: [
      "9007199254740.991",
      "9007199254740.992",
      "9,007,199,254,740.991 seconds",
    ],
    minSecondsToClose: [COUNT[0], COUNT[1], `${COUNT[2]} seconds`],
  }
  it.each(LIMIT_FIELDS.map((one) => [one.key, one] as const))(
    "takes %s up to what can be counted exactly, and says how much that is",
    (key, one) => {
      const [most, more, words] = MOST[key]
      expect(parseLimit(one, most)).toEqual({ value: one.max })
      expect(limitProblem(one, one.max)).toBeNull()
      expect(limitText(one, one.max)).toBe(most)
      const problem = `Enter at most ${words}.`
      expect(parseLimit(one, more)).toEqual({ problem })
      // So many digits that no number holds them exactly.
      expect(parseLimit(one, "9".repeat(40))).toEqual({ problem })
    }
  )

  it("lets the bot read the largest limits that can be typed", () => {
    const texts = Object.fromEntries(
      LIMIT_FIELDS.map(({ key }) => [key, MOST[key][0]])
    ) as LimitTexts
    const parsed = parseLimits(texts)
    expect(parsed.ok && isLimits(parsed.limits)).toBe(true)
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

  it("takes every hundredth of a contract as typed, and nothing in between", () => {
    const most = field("maxOrderContracts")
    for (let hundredths = 1; hundredths <= 1_000; hundredths++) {
      const value = hundredths / 100
      expect(parseLimit(most, limitText(most, value))).toEqual({ value })
      expect(limitProblem(most, value)).toBeNull()
    }
    expect(limitProblem(most, 0.255)).toBe("Enter a number.")
    expect(limitProblem(most, Number.NaN)).toBe("Enter a number.")
  })

  it("lists a limit with its unit", () => {
    expect(limitWords(field("maxDailyLoss"), 25_000_000)).toBe("$25.00")
    expect(limitWords(field("maxOrderContracts"), 10)).toBe("10")
    expect(limitWords(field("maxOrderContracts"), 0.25)).toBe("0.25")
    expect(limitWords(field("maxOrderContracts"), 1_000)).toBe("1,000")
    expect(limitWords(field("maxQuoteAgeMs"), 2_000)).toBe("2.0 s")
    expect(limitWords(field("minSecondsToClose"), 30)).toBe("30 s")
  })
})

describe("the form of limits", () => {
  it("gives back the limits it was filled with", () => {
    expect(parseLimits(limitTexts(DEFAULT_LIMITS))).toEqual({
      ok: true,
      limits: DEFAULT_LIMITS,
      shares: {},
    })
  })

  it("names every field that is wrong", () => {
    const texts = {
      ...limitTexts(DEFAULT_LIMITS),
      maxDailyLoss: "",
      maxOpenOrders: "many",
    }
    expect(parseLimits(texts, false)).toEqual({
      ok: false,
      problems: {
        maxDailyLoss: "Enter a number.",
        maxOpenOrders: "Enter a number, such as 25 or 2.5.",
      },
    })
  })

  it("takes an empty field for no limit, unless the bot is too old to know that", () => {
    const limits = {
      ...DEFAULT_LIMITS,
      maxDailyLoss: null,
      maxOrderContracts: null,
    }
    const texts = limitTexts(limits)
    expect(texts).toMatchObject({ maxDailyLoss: "", maxOrderContracts: "" })
    expect(parseLimits(texts)).toEqual({ ok: true, limits, shares: {} })
    expect(parseLimits(texts, false)).toEqual({
      ok: false,
      problems: {
        maxDailyLoss: "Enter a number.",
        maxOrderContracts: "Enter a number.",
      },
    })
    // A zero is a mistake and never means "no limit".
    expect(parseLimits({ ...texts, maxDailyLoss: "0" }).ok).toBe(false)
  })
})

describe("an amount as a share of the account", () => {
  it("is told from a sum by its percent sign", () => {
    expect(isShareText("5%")).toBe(true)
    expect(isShareText(" 12.5 % ")).toBe(true)
    expect(isShareText("5")).toBe(false)
    expect(isShareText("$5")).toBe(false)
    expect(isShareText("")).toBe(false)
  })

  it.each([
    ["5%", 0.05],
    [" 20 % ", 0.2],
    ["12.5%", 0.125],
    ["0.01%", 0.0001],
    ["100%", 1],
    // A float would make this 0.07000000000000001.
    ["7%", 0.07],
  ])("reads %j as %d", (typed, share) => {
    expect(parseShare(typed)).toEqual({ share })
  })

  it.each([
    ["%", "Enter a number."],
    ["five%", "Enter a number, such as 25 or 2.5."],
    ["0%", "Enter at least 0.01%."],
    ["-5%", "Enter at least 0.01%."],
    ["100.01%", "Enter at most 100%."],
    ["0.005%", "Enter at most 2 digits after the point."],
  ])("says what is wrong with %j", (typed, problem) => {
    expect(parseShare(typed)).toEqual({ problem })
  })

  it("is shown the way it can be typed back", () => {
    for (const share of [0.0001, 0.05, 0.07, 0.125, 0.29, 0.3333, 1]) {
      expect(parseShare(shareText(share))).toEqual({ share })
    }
    expect(shareText(0.05)).toBe("5%")
    expect(shareText(0.125)).toBe("12.5%")
    expect(shareText(1)).toBe("100%")
  })

  it("says what it is a share of", () => {
    expect(shareWords("maxTrade", 0.1)).toBe("10% of the account")
    expect(shareWords("maxMarketLoss", 0.05)).toBe("5% of the account")
    expect(shareWords("maxDailyLoss", 0.2)).toBe(
      "20% of the account when the day began"
    )
    expect(shareWords("maxTotalLoss", 0.5)).toBe(
      "50% of the account when the run began"
    )
    expect(shareWords("maxDrawdown", 0.25)).toBe(
      "25% of the account at its best point"
    )
  })

  it("can stand for a loss limit, and for no other limit", () => {
    expect(LIMIT_FIELDS.filter((one) => isLossShare(one.key))).toEqual([
      field("maxMarketLoss"),
      field("maxOpenLoss"),
      field("maxDailyLoss"),
      field("maxTotalLoss"),
      field("maxDrawdown"),
    ])
  })

  it("takes the place of the sum in the form and comes back from it", () => {
    const limits = { ...DEFAULT_LIMITS, maxDailyLoss: null, maxDrawdown: null }
    const shares = { maxDailyLoss: 0.2, maxDrawdown: 0.125 }
    const texts = limitTexts(limits, shares)
    expect(texts).toMatchObject({ maxDailyLoss: "20%", maxDrawdown: "12.5%" })
    expect(parseLimits(texts, true, true)).toEqual({
      ok: true,
      limits,
      shares,
    })
    // The share counts and the sum of the same name does not, so the form shows the share.
    expect(limitTexts(DEFAULT_LIMITS, { maxDailyLoss: 0.2 }).maxDailyLoss).toBe(
      "20%"
    )
  })

  it("is a mistake where the bot reads sums only, and for a limit that is no amount of money", () => {
    const texts = limitTexts(DEFAULT_LIMITS)
    expect(parseLimits({ ...texts, maxDailyLoss: "20%" })).toEqual({
      ok: false,
      problems: { maxDailyLoss: SUMS_ONLY },
    })
    expect(parseLimits({ ...texts, maxOpenOrders: "20%" }, true, true)).toEqual(
      {
        ok: false,
        problems: { maxOpenOrders: "Enter a number, such as 25 or 2.5." },
      }
    )
    expect(parseLimits({ ...texts, maxDailyLoss: "0%" }, true, true)).toEqual({
      ok: false,
      problems: { maxDailyLoss: "Enter at least 0.01%." },
    })
  })

  it.each([
    [0.05, null],
    [1, null],
    [0.0001, null],
    [0.07, null],
    [0, "no"],
    [1.0001, "no"],
    [-0.5, "no"],
    [0.00005, "no"],
    [Number.NaN, "no"],
    ["5%", "no"],
    [null, "no"],
  ])("checks %j when it arrives over the network", (value, problem) => {
    const said = shareProblem(value)
    if (problem === null) expect(said).toBeNull()
    else
      expect(said).toBe(
        "Enter a share of the account from 0.01% to 100%, with at most 2 digits after the point."
      )
  })
})

describe("limits that arrive over the network", () => {
  it("accepts the bot's own defaults", () => {
    expect(limitsProblem(DEFAULT_LIMITS)).toBeNull()
  })

  it("accepts null for no limit only where a limit may be off", () => {
    const limits = { ...DEFAULT_LIMITS, maxDailyLoss: null }
    expect(limitsProblem(limits)).toBeNull()
    // One that is missing is not one that was taken away.
    const { maxDailyLoss, ...others } = DEFAULT_LIMITS
    expect(maxDailyLoss).toBeGreaterThan(0)
    expect(limitsProblem(others)).toContain("Loss in a day")
  })

  it.each([
    [null, "The limits are missing."],
    [[], "The limits are missing."],
    ["limits", "The limits are missing."],
    [{ ...DEFAULT_LIMITS, more: 1 }, '"more" is not a limit.'],
    [
      { ...DEFAULT_LIMITS, maxDrawdown: 1e21 },
      "Fall from the best point: Enter at most $9,007,199,254.74.",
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
