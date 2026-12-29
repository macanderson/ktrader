import { DEFAULT_LIMITS } from "@ktrader/core"
import {
  DEFAULT_MONEY,
  type MoneySizing,
  PAPER_LIMITS,
} from "@ktrader/core/money"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import type { MoneySettings } from "./api"
import {
  moneyProblem,
  type MoneyTexts,
  moneyTexts,
  parseMoney,
  presetTexts,
  sizingWords,
} from "./money"

const { openedTs: _, ...USUAL } = DEFAULT_MONEY
const SIZINGS: MoneySizing[] = [
  { kind: "kelly", fraction: 0.29 },
  { kind: "percent", percent: 12.34 },
  { kind: "dollars", dollars: 75_500_000 },
  { kind: "contracts", contracts: 250 },
]
const form = (changes: Partial<MoneyTexts> = {}): MoneyTexts => ({
  ...moneyTexts(USUAL, PAPER_LIMITS),
  ...changes,
})

describe("the trading settings as they are typed", () => {
  it.each(SIZINGS)("come back as they were for %j", (sizing) => {
    for (const maxTrade of [null, 300 * DOLLAR]) {
      const money: MoneySettings = { ...USUAL, sizing, maxTrade }
      expect(parseMoney(moneyTexts(money, PAPER_LIMITS))).toEqual({
        ok: true,
        money,
        limits: PAPER_LIMITS,
      })
      expect(moneyProblem(money)).toBeNull()
    }
  })

  it("name every field that is wrong", () => {
    const parsed = parseMoney(
      form({
        bankroll: "lots",
        amounts: { ...form().amounts, kelly: "101" },
        minTrade: "20",
        maxTrade: "10",
        limits: { ...form().limits, maxDailyLoss: "some" },
      })
    )
    expect(parsed).toEqual({
      ok: false,
      problems: {
        bankroll: "Enter a number, such as 25 or 2.5.",
        amount: "Enter at most 100%.",
        maxTrade: "The largest trade is below the smallest one.",
        limits: { maxDailyLoss: "Enter a number, such as 25 or 2.5." },
      },
    })
    expect(parseMoney(form({ minTrade: "0", maxTrade: "" })).ok).toBe(true)
  })

  it("are filled in by a preset for the account that is typed", () => {
    const typed = form({
      bankroll: "20,000",
      sizing: "contracts",
      amounts: { ...form().amounts, contracts: "7" },
      limits: { ...form().limits, maxOpenOrders: "3" },
    })
    const filled = presetTexts("bold", typed, PAPER_LIMITS)
    expect(filled).toMatchObject({
      bankroll: "20000",
      sizing: "kelly",
      amounts: { kelly: "50", contracts: "7" },
      minTrade: "200",
      maxTrade: "5000",
      limits: { maxMarketLoss: "5000", maxOpenOrders: "3" },
    })
    expect(filled && parseMoney(filled).ok).toBe(true)
    expect(
      presetTexts("bold", form({ bankroll: "" }), DEFAULT_LIMITS)
    ).toBeNull()
  })

  it("are said in words", () => {
    expect(SIZINGS.map(sizingWords)).toEqual([
      { value: "By the edge", note: "29% of the Kelly stake" },
      { value: "12.34%", note: "Of the account, each time" },
      { value: "$75.50", note: "The same each time" },
      { value: "250", note: "Contracts each time" },
    ])
  })
})
