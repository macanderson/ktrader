import { DEFAULT_LIMITS } from "@ktrader/core"
import {
  DEFAULT_MONEY,
  type MoneySizing,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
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
  settingsNow,
  sizingSentence,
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
    expect(SIZINGS.map(sizingSentence)).toEqual([
      "The edge picks the size of each trade, at 29% of the Kelly stake.",
      "Each trade is for 12.34% of the account.",
      "Each trade is for $75.50.",
      "Each trade is for 250 contracts.",
    ])
    expect(sizingSentence({ kind: "contracts", contracts: 1 })).toBe(
      "Each trade is for 1 contract."
    )
  })

  it("have no account value for real money, whatever its field says", () => {
    const { openedTs: _opened, ...real } = REAL_MONEY
    const texts = moneyTexts(real, REAL_LIMITS)
    expect(texts.amounts.contracts).toBe("10")
    for (const bankroll of [texts.bankroll, "5000", ""]) {
      const parsed = parseMoney({ ...texts, bankroll }, { hasAccount: false })
      expect(parsed).toEqual({ ok: true, money: real, limits: REAL_LIMITS })
    }
    expect(moneyProblem(real, false)).toBeNull()
    const filled = { ...real, bankroll: 5_000 * DOLLAR }
    expect(moneyProblem(filled, false)).toContain("Account value")
    // On paper there is no account without money.
    expect(moneyProblem(real)).toContain("Account value")
  })

  it("need every limit for a bot that is too old to read an empty one", () => {
    const texts = form({ limits: { ...form().limits, maxDailyLoss: "" } })
    expect(parseMoney(texts)).toMatchObject({
      ok: true,
      limits: { maxDailyLoss: null },
    })
    expect(parseMoney(texts, { mayBeOff: false })).toMatchObject({
      ok: false,
      problems: { limits: { maxDailyLoss: "Enter a number." } },
    })
  })

  it("start real money out with its own sizes, and paper with what an arm sets", () => {
    const live = { mode: "live", money: null, limits: REAL_LIMITS } as const
    expect(settingsNow({ control: live })).toEqual({
      money: REAL_MONEY,
      limits: REAL_LIMITS,
    })
    const paper = {
      mode: "paper",
      money: null,
      limits: DEFAULT_LIMITS,
    } as const
    expect(settingsNow({ control: paper })).toEqual({
      money: DEFAULT_MONEY,
      limits: PAPER_LIMITS,
    })
  })
})
