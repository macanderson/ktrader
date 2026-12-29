import { describe, expect, it } from "vitest"

import {
  accountValue,
  asksNewAccount,
  type BotMoney,
  DEFAULT_MONEY,
  moneyPreset,
  moneySizer,
  moneyWarnings,
  PAPER_LIMITS,
  stakeOf,
} from "./money"
import { EVERY_MINUTE } from "./rules/every-minute"
import { ruleWith, viewWith } from "./sim/testing"
import { CONTRACT, DOLLAR } from "./units"

const ALWAYS = ruleWith()
const WORTH = 1_000 * DOLLAR
/** One contract at 50 cents costs 51.75 cents with its fee. */
const PRICE = 5_000

const money = (changes: Partial<BotMoney>): BotMoney => ({
  ...DEFAULT_MONEY,
  minTrade: 0,
  maxTrade: null,
  ...changes,
})
const buys = (
  settings: Partial<BotMoney>,
  { worth = WORTH, rule = ALWAYS, view = viewWith() } = {}
): number =>
  moneySizer(money(settings), worth)(rule, "yes", PRICE, view) / CONTRACT

describe("the size of a trade", () => {
  it("is a number of contracts, an amount, or a share of the account", () => {
    expect(buys({ sizing: { kind: "contracts", contracts: 7 } })).toBe(7)
    expect(buys({ sizing: { kind: "dollars", dollars: 100 * DOLLAR } })).toBe(
      193
    )
    const percent = { sizing: { kind: "percent", percent: 10 } } as const
    expect(buys(percent)).toBe(193)
    expect(buys(percent, { worth: 2 * WORTH })).toBe(386)
  })

  it("grows with the edge and with the account when it goes by the edge", () => {
    const view = (odds: number) => viewWith({ blended: odds, model: odds })
    const half = { sizing: { kind: "kelly", fraction: 0.5 } } as const
    // (0.60 - 0.5175) / (1 - 0.5175) is 17.1% of the account, and half of that is $85.49.
    expect(buys(half, { view: view(0.6) })).toBe(165)
    expect(buys(half, { view: view(0.6), worth: 2 * WORTH })).toBe(330)
    expect(buys(half, { view: view(0.7) })).toBeGreaterThan(330)
    expect(
      buys({ sizing: { kind: "kelly", fraction: 1 } }, { view: view(0.6) })
    ).toBe(330)
    // No edge and no odds are no stake.
    expect(buys(half, { view: view(0.5) })).toBe(0)
    expect(buys(half)).toBe(0)
  })

  it("counts what is held on the same side towards the stake that goes by the edge", () => {
    const holding = (qty: number) =>
      viewWith({
        blended: 0.6,
        model: 0.6,
        position: {
          ticker: "TEST-1",
          qty: qty * CONTRACT,
          cost: 50 * DOLLAR,
          realized: 0,
          fees: 0,
        },
      })
    const half = { sizing: { kind: "kelly", fraction: 0.5 } } as const
    // $35.49 are left of the $85.49.
    expect(buys(half, { view: holding(100) })).toBe(68)
    expect(buys(half, { view: holding(-100) })).toBe(165)
  })

  it("is raised to the smallest trade and cut to the largest", () => {
    const one = { sizing: { kind: "contracts", contracts: 1 } } as const
    // 20 contracts cost $10.35, and 19 only $9.83.
    expect(buys({ ...one, minTrade: 10 * DOLLAR })).toBe(20)
    const many = { sizing: { kind: "contracts", contracts: 900 } } as const
    expect(buys({ ...many, maxTrade: 10 * DOLLAR })).toBe(19)
    // Where both leave no whole number, the upper one holds.
    expect(buys({ ...one, minTrade: 10 * DOLLAR, maxTrade: 10 * DOLLAR })).toBe(
      19
    )
    expect(buys({ ...one, maxTrade: 0.4 * DOLLAR })).toBe(0)
  })

  it("takes the place of the size in the rule on duty", () => {
    const view = viewWith({ blended: 0.6, model: 0.6 })
    expect(EVERY_MINUTE.rule.size).toEqual({ kind: "contracts", contracts: 1 })
    const usual = moneySizer(DEFAULT_MONEY, WORTH)
    const qty = usual(EVERY_MINUTE.rule, "yes", PRICE, view)
    expect(qty).toBeGreaterThan(100 * CONTRACT)
  })
})

describe("a preset", () => {
  it("called bold is what the bot starts with on a thousand dollars", () => {
    const { openedTs: _, ...usual } = DEFAULT_MONEY
    expect(moneyPreset("bold", WORTH, PAPER_LIMITS)).toEqual({
      money: usual,
      limits: PAPER_LIMITS,
    })
  })

  it("grows with the account, and never works against itself", () => {
    for (const name of ["steady", "bold", "all_in"] as const)
      for (const bankroll of [DOLLAR, 1_234_567_891, 1_000_000 * DOLLAR]) {
        const { money: settings, limits } = moneyPreset(
          name,
          bankroll,
          PAPER_LIMITS
        )
        expect(moneyWarnings({ ...settings, openedTs: 0 }, limits)).toEqual([])
        expect(settings.minTrade % 10_000).toBe(0)
      }
    const { money: settings, limits } = moneyPreset(
      "all_in",
      5 * WORTH,
      PAPER_LIMITS
    )
    expect(settings).toMatchObject({
      sizing: { fraction: 1 },
      maxTrade: 5 * WORTH,
    })
    expect(limits).toMatchObject({
      maxDailyLoss: 5 * WORTH,
      maxOpenOrders: PAPER_LIMITS.maxOpenOrders,
    })
  })
})

describe("what money is at stake", () => {
  it("is the cash and the cost of what is open", () => {
    expect(accountValue(5, [])).toBe(5)
    expect(accountValue(5, [{ cost: 3 }, { cost: 4 }])).toBe(12)
  })

  it("is the price of the side that is bought, and the fee", () => {
    const { fees } = viewWith().spec
    const qty = 100 * CONTRACT
    expect(stakeOf({ book: "bid", price: 5_000, qty }, fees)).toBe(51_750_000)
    // Selling YES at 80 cents is buying NO at 20.
    expect(stakeOf({ book: "ask", price: 8_000, qty }, fees)).toBe(21_120_000)
  })
})

describe("another paper account", () => {
  it("is asked for by a time that is not the one of the account there is", () => {
    expect(asksNewAccount(null, 7)).toBe(false)
    expect(asksNewAccount({ openedTs: 7 }, 7)).toBe(false)
    expect(asksNewAccount({ openedTs: 8 }, 7)).toBe(true)
    // Settings that were lost and set again keep the account there is.
    expect(asksNewAccount({ openedTs: 0 }, 7)).toBe(false)
  })
})

describe("settings that work against each other", () => {
  it("are none of the ones the bot starts with", () => {
    expect(moneyWarnings(DEFAULT_MONEY, PAPER_LIMITS)).toEqual([])
  })

  it("are named one by one", () => {
    const settings = money({
      bankroll: 50 * DOLLAR,
      sizing: { kind: "dollars", dollars: 100 * DOLLAR },
      maxTrade: 80 * DOLLAR,
    })
    const limits = { ...PAPER_LIMITS, maxMarketLoss: 15 * DOLLAR }
    expect(moneyWarnings(settings, limits)).toEqual([
      "One trade is larger than the whole account.",
      "The largest trade is smaller than the size you chose.",
      "The limit for the loss on one market is smaller than one trade.",
    ])
    expect(
      moneyWarnings(money({ minTrade: 20 * DOLLAR }), limits)
    ).toHaveLength(1)
  })

  it("name a limit of contracts that no trade can keep to", () => {
    const warning =
      "The limit for contracts per order is smaller than one trade."
    const upTo = (maxOrderContracts: number) => ({
      ...PAPER_LIMITS,
      maxOrderContracts,
    })
    // Ten contracts cost less than the smallest trade of $10 at any price.
    expect(moneyWarnings(DEFAULT_MONEY, upTo(10))).toEqual([warning])
    expect(moneyWarnings(DEFAULT_MONEY, upTo(11))).toEqual([])
    const fixed = money({ sizing: { kind: "contracts", contracts: 40 } })
    expect(moneyWarnings(fixed, upTo(39))).toEqual([warning])
    expect(moneyWarnings(fixed, upTo(40))).toEqual([])
  })
})
