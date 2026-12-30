import { describe, expect, it } from "vitest"

import { DEFAULT_EDGE } from "./edge-track"
import {
  accountValue,
  accountWorth,
  asksNewAccount,
  type BotMoney,
  DEFAULT_MONEY,
  edgeFollowing,
  followsEdge,
  limitsInForce,
  moneyPreset,
  moneySizer,
  moneyWarnings,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
  stakeOf,
  tradeBounds,
} from "./money"
import { openAccount } from "./risk/account"
import { EVERY_MINUTE } from "./rules/learned-odds"
import { ruleWith, viewWith } from "./sim/testing"
import { newYorkDay } from "./time"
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
  {
    worth = WORTH,
    rule = ALWAYS,
    view = viewWith(),
    edgeShare = undefined as number | undefined,
    share = undefined as number | undefined,
  } = {}
): number =>
  moneySizer(money(settings), worth, { edge: edgeShare, share })(
    rule,
    "yes",
    PRICE,
    view
  ) / CONTRACT

/** The rule puts YES at 60%, so the edge on a contract at 50 cents is 8.25 cents. */
const EDGE = viewWith({ blended: 0.6, model: 0.6 })
const HALF = { sizing: { kind: "kelly", fraction: 0.5 } } as const
const holding = (qty: number, view = EDGE) => ({
  ...view,
  position: {
    ticker: "TEST-1",
    qty: qty * CONTRACT,
    cost: 50 * DOLLAR,
    realized: 0,
    fees: 0,
  },
})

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

  it("is one contract at least while nothing is held on that side", () => {
    // Half of the Kelly stake on $5 is 43 cents, and a contract costs 51.75.
    expect(buys(HALF, { view: EDGE, worth: 5 * DOLLAR })).toBe(1)
    const percent = { sizing: { kind: "percent", percent: 1 } } as const
    expect(buys(percent, { worth: 10 * DOLLAR })).toBe(1)
    // With something held there, a stake that buys nothing more buys nothing.
    expect(buys(HALF, { view: holding(1), worth: 5 * DOLLAR })).toBe(0)
    expect(buys(percent, { view: holding(1), worth: 10 * DOLLAR })).toBe(0)
    // A largest trade below one contract is the owner's, and it holds.
    expect(
      buys(
        { ...HALF, maxTrade: 0.4 * DOLLAR },
        { view: EDGE, worth: 5 * DOLLAR }
      )
    ).toBe(0)
  })

  it("is nothing when the sum of money that the owner set does not pay for one contract", () => {
    // 30 cents in each trade, and a contract costs 51.75.
    const cents = {
      sizing: { kind: "dollars", dollars: 0.3 * DOLLAR },
    } as const
    expect(buys(cents)).toBe(0)
    // The same sum pays for one at 25 cents, which costs about 26.3 with its fee.
    const cheap = viewWith({ bid: 2_300, ask: 2_500 })
    expect(
      moneySizer(money(cents), WORTH)(ALWAYS, "yes", 2_500, cheap) / CONTRACT
    ).toBe(1)
  })

  it("grows tenfold when the account does, with the settings a new account starts with", () => {
    const at = (worth: number): number =>
      moneySizer(DEFAULT_MONEY, worth)(ALWAYS, "yes", PRICE, EDGE) / CONTRACT
    // 8.549% of the account, at 51.75 cents a contract: $8.55, $85.49, $854.92 and $8,549.22.
    expect(at(100 * DOLLAR)).toBe(16)
    expect(at(1_000 * DOLLAR)).toBe(165)
    expect(at(10_000 * DOLLAR)).toBe(1_652)
    expect(at(100_000 * DOLLAR)).toBe(16_520)
    const real = moneySizer(REAL_MONEY, 100_000 * DOLLAR)
    expect(real(ALWAYS, "yes", PRICE, EDGE)).toBe(16_520 * CONTRACT)
  })

  it("takes the place of the size in the rule on duty", () => {
    const view = viewWith({ blended: 0.6, model: 0.6 })
    expect(EVERY_MINUTE.size).toEqual({ kind: "contracts", contracts: 1 })
    const usual = moneySizer(DEFAULT_MONEY, WORTH)
    const qty = usual(EVERY_MINUTE, "yes", PRICE, view)
    expect(qty).toBeGreaterThan(100 * CONTRACT)
  })
})

describe("what a new account starts with", () => {
  it("is a hundred dollars on paper, and whatever is at Kalshi with real money", () => {
    expect(DEFAULT_MONEY.bankroll).toBe(100 * DOLLAR)
    expect(REAL_MONEY.bankroll).toBe(0)
  })

  it("is half of the Kelly stake, with no bound on a trade and no limit that is an amount of money", () => {
    for (const settings of [DEFAULT_MONEY, REAL_MONEY]) {
      expect(settings).toMatchObject({
        sizing: { kind: "kelly", fraction: 0.5 },
        minTrade: 0,
        maxTrade: null,
      })
      expect(settings.shares).toBeUndefined()
      expect(followsEdge(settings)).toBe(true)
    }
    for (const limits of [PAPER_LIMITS, REAL_LIMITS])
      expect(limits).toMatchObject({
        maxOrderContracts: null,
        maxMarketLoss: null,
        maxOpenLoss: null,
        maxDailyLoss: null,
        maxTotalLoss: null,
        maxDrawdown: null,
      })
    // What is left is about prices and orders, not about money.
    expect(PAPER_LIMITS).toMatchObject({
      maxOrdersPerMinute: 60,
      maxOpenOrders: 20,
      maxQuoteAgeMs: 5_000,
      minSecondsToClose: 5,
    })
    expect(REAL_LIMITS).toMatchObject({
      maxQuoteAgeMs: 5_000,
      minSecondsToClose: 5,
    })
  })
})

describe("an amount that is a share of the account", () => {
  it("bounds a trade by what the account is worth right now", () => {
    const shares = { shares: { minTrade: 0.02, maxTrade: 0.05 } }
    expect(tradeBounds(money(shares), WORTH)).toEqual({
      minTrade: 20 * DOLLAR,
      maxTrade: 50 * DOLLAR,
    })
    const one = { sizing: { kind: "contracts", contracts: 1 } } as const
    const many = { sizing: { kind: "contracts", contracts: 9_000 } } as const
    // $20 is 38.6 contracts at 51.75 cents, and $50 is 96.6.
    expect(buys({ ...one, ...shares })).toBe(39)
    expect(buys({ ...many, ...shares })).toBe(96)
    expect(buys({ ...one, ...shares }, { worth: 10 * WORTH })).toBe(387)
    expect(buys({ ...many, ...shares }, { worth: 10 * WORTH })).toBe(966)
  })

  it("takes the place of the sum of the same name, and leaves the other sums alone", () => {
    const mixed = money({
      minTrade: 10 * DOLLAR,
      maxTrade: 40 * DOLLAR,
      shares: { maxTrade: 0.5 },
    })
    expect(tradeBounds(mixed, WORTH)).toEqual({
      minTrade: 10 * DOLLAR,
      maxTrade: 500 * DOLLAR,
    })
    // Settings from before there were shares stay the sums that they are, whatever the account is worth.
    const sums = money({ minTrade: 10 * DOLLAR, maxTrade: 250 * DOLLAR })
    for (const worth of [DOLLAR, WORTH, 1_000 * WORTH])
      expect(tradeBounds(sums, worth)).toEqual({
        minTrade: 10 * DOLLAR,
        maxTrade: 250 * DOLLAR,
      })
  })

  it("limits each loss by what the account was worth when that loss began to count", () => {
    const now = Date.UTC(2026, 11, 30, 18)
    const yesterday = newYorkDay(now - 24 * 3_600_000)
    // It began with $1,000, made $30 yesterday, which was its best point, and lost $80 today.
    const account = openAccount(950 * DOLLAR, {
      days: { [yesterday]: 30 * DOLLAR, [newYorkDay(now)]: -80 * DOLLAR },
      peak: 30 * DOLLAR,
    })
    const worth = accountWorth(account, now)
    expect(worth).toEqual({
      now: 950 * DOLLAR,
      dayStart: 1_030 * DOLLAR,
      runStart: 1_000 * DOLLAR,
      best: 1_030 * DOLLAR,
    })
    const tenth = {
      shares: {
        maxMarketLoss: 0.1,
        maxOpenLoss: 0.1,
        maxDailyLoss: 0.1,
        maxTotalLoss: 0.1,
        maxDrawdown: 0.1,
      },
    }
    expect(limitsInForce(PAPER_LIMITS, tenth, worth)).toEqual({
      ...PAPER_LIMITS,
      maxMarketLoss: 95 * DOLLAR,
      maxOpenLoss: 95 * DOLLAR,
      maxDailyLoss: 103 * DOLLAR,
      maxTotalLoss: 100 * DOLLAR,
      maxDrawdown: 103 * DOLLAR,
    })
  })

  it("leaves a limit that is a sum, or that is not set, as it is", () => {
    const worth = accountWorth(openAccount(WORTH), 0)
    const limits = { ...PAPER_LIMITS, maxDailyLoss: 60 * DOLLAR }
    expect(limitsInForce(limits, null, worth)).toBe(limits)
    expect(limitsInForce(limits, money({}), worth)).toBe(limits)
    expect(
      limitsInForce(limits, { shares: { maxDrawdown: 0.25 } }, worth)
    ).toEqual({ ...limits, maxDrawdown: 250 * DOLLAR })
  })

  it("is never a limit of nothing, also when the account is worth nothing", () => {
    const empty = accountWorth(openAccount(0), 0)
    const inForce = limitsInForce(
      PAPER_LIMITS,
      { shares: { maxTotalLoss: 0.5, maxDailyLoss: 0.5 } },
      empty
    )
    expect(inForce.maxTotalLoss).toBe(1)
    expect(inForce.maxDailyLoss).toBe(1)
  })
})

describe("a stake that follows the measured edge", () => {
  it("is the Kelly stake times the share of the edge that arrived", () => {
    // The whole stake is $85.49, which buys 165.
    expect(buys(HALF, { view: EDGE, edgeShare: 1 })).toBe(165)
    expect(buys(HALF, { view: EDGE, edgeShare: 0.82 })).toBe(135)
    expect(buys(HALF, { view: EDGE, edgeShare: 0.5 })).toBe(82)
    // It never raises a stake above what the rule asks for.
    expect(buys(HALF, { view: EDGE, edgeShare: 1.7 })).toBe(165)
    expect(buys(HALF, { view: EDGE, edgeShare: Number.NaN })).toBe(165)
  })

  it("still buys one contract on a signal when none of the edge arrived", () => {
    expect(buys(HALF, { view: EDGE, edgeShare: 0 })).toBe(1)
    expect(buys(HALF, { view: EDGE, edgeShare: -3 })).toBe(1)
    // One for a result, not one every time the rule comes round again.
    expect(buys(HALF, { view: holding(1), edgeShare: 0 })).toBe(0)
    // A smallest trade that the owner set holds here too: 20 contracts cost $10.35.
    expect(
      buys({ ...HALF, minTrade: 10 * DOLLAR }, { view: EDGE, edgeShare: 0 })
    ).toBe(20)
  })

  it("is a setting that the owner can turn off, and that only a stake by the edge has", () => {
    const off = { ...HALF, edge: { ...DEFAULT_EDGE, follows: false } }
    expect(followsEdge(money(off))).toBe(false)
    expect(buys(off, { view: EDGE, edgeShare: 0.5 })).toBe(165)
    expect(followsEdge(money({ ...HALF, edge: DEFAULT_EDGE }))).toBe(true)
    // Settings from before there was such a setting follow the edge as a new account does.
    expect(followsEdge(money(HALF))).toBe(true)
    expect(edgeFollowing(money(HALF))).toEqual({
      follows: true,
      priorOrders: 1_000,
      halfLifeDays: 30,
    })
    const fixed = { sizing: { kind: "contracts", contracts: 7 } } as const
    expect(followsEdge(money(fixed))).toBe(false)
    expect(buys(fixed, { view: EDGE, edgeShare: 0.5 })).toBe(7)
    const percent = { sizing: { kind: "percent", percent: 10 } } as const
    expect(buys(percent, { view: EDGE, edgeShare: 0.5 })).toBe(193)
  })
})

describe("the part of the stake that one strategy and market get", () => {
  it("multiplies the stake of every kind of size", () => {
    // The whole Kelly stake of $85.49 buys 165. A quarter of it, $21.37, buys 41.
    expect(buys(HALF, { view: EDGE, share: 0.25 })).toBe(41)
    // $100 buys 193, and $25 buys 48.
    const dollars = { sizing: { kind: "dollars", dollars: 100 * DOLLAR } }
    expect(buys(dollars as Partial<BotMoney>, { share: 0.25 })).toBe(48)
    // 10% of $1,000 is $100 again.
    const percent = { sizing: { kind: "percent", percent: 10 } }
    expect(buys(percent as Partial<BotMoney>, { share: 0.25 })).toBe(48)
    const fixed = { sizing: { kind: "contracts", contracts: 10 } }
    expect(buys(fixed as Partial<BotMoney>, { share: 0.25 })).toBe(2)
  })

  it("comes on top of the share of the edge that arrived", () => {
    // $85.49 times 0.5 times 0.5 is $21.37.
    expect(buys(HALF, { view: EDGE, edgeShare: 0.5, share: 0.5 })).toBe(41)
  })

  it("still buys one contract when its part of the stake is smaller than one", () => {
    // A hundredth of $8.55 is 9 cents, on an account of $100.
    expect(buys(HALF, { view: EDGE, worth: 100 * DOLLAR, share: 0.01 })).toBe(1)
    expect(buys(HALF, { view: EDGE, share: 0 })).toBe(1)
    // A hundredth of the owner's $100 in each trade is $1, which pays for one. A thousandth does not, and still buys one.
    const dollars = { sizing: { kind: "dollars", dollars: 100 * DOLLAR } }
    expect(buys(dollars as Partial<BotMoney>, { share: 0.001 })).toBe(1)
    // And not one more while that one is held.
    expect(buys(HALF, { view: holding(1), share: 0.0001 })).toBe(0)
  })

  it("leaves the owner's smallest and largest trade as they are, for one order", () => {
    // The smallest trade of $10 buys 20, whatever the part.
    expect(
      buys({ ...HALF, minTrade: 10 * DOLLAR }, { view: EDGE, share: 0.01 })
    ).toBe(20)
    // The largest trade of $20 buys 38, and half of the stake would buy 82.
    expect(
      buys({ ...HALF, maxTrade: 20 * DOLLAR }, { view: EDGE, share: 0.5 })
    ).toBe(38)
  })

  it("is the whole stake when it is left out, above one, or no number", () => {
    expect(buys(HALF, { view: EDGE })).toBe(165)
    expect(buys(HALF, { view: EDGE, share: 3 })).toBe(165)
    expect(buys(HALF, { view: EDGE, share: Number.NaN })).toBe(165)
  })
})

describe("a preset", () => {
  const NAMES = ["steady", "bold", "all_in"] as const

  it("gives shares of the account, so it stays right while the account grows", () => {
    const { money: settings, limits } = moneyPreset("bold", WORTH, {
      ...PAPER_LIMITS,
      maxOrderContracts: 10,
      maxDailyLoss: 60 * DOLLAR,
    })
    expect(settings).toEqual({
      bankroll: WORTH,
      sizing: { kind: "kelly", fraction: 0.5 },
      minTrade: 0,
      maxTrade: null,
      shares: {
        minTrade: 0.01,
        maxTrade: 0.25,
        maxMarketLoss: 0.25,
        maxOpenLoss: 0.5,
        maxDailyLoss: 0.5,
        maxTotalLoss: 1,
        maxDrawdown: 1,
      },
    })
    // No sum is left, and no cap on the contracts in one order: both would hold a growing account back.
    expect(limits).toEqual(PAPER_LIMITS)
    const bold = { ...settings, openedTs: 0 }
    expect(tradeBounds(bold, 100 * DOLLAR).maxTrade).toBe(25 * DOLLAR)
    expect(tradeBounds(bold, 1_000_000 * DOLLAR).maxTrade).toBe(
      250_000 * DOLLAR
    )
  })

  it("never works against itself, at any size of the account", () => {
    for (const name of NAMES)
      for (const form of ["shares", "sums"] as const)
        for (const bankroll of [DOLLAR, 1_234_567_891, 1_000_000 * DOLLAR]) {
          const { money: settings, limits } = moneyPreset(
            name,
            bankroll,
            { ...PAPER_LIMITS, maxOrderContracts: 10 },
            form
          )
          const all = { ...settings, openedTs: 0 }
          expect(moneyWarnings(all, limits)).toEqual([])
          expect(settings.minTrade % 10_000).toBe(0)
        }
  })

  it("can be had in sums, for a bot from before there were shares", () => {
    const { money: settings, limits } = moneyPreset(
      "all_in",
      5 * WORTH,
      PAPER_LIMITS,
      "sums"
    )
    expect(settings).toEqual({
      bankroll: 5 * WORTH,
      sizing: { kind: "kelly", fraction: 1 },
      minTrade: 100 * DOLLAR,
      maxTrade: 5 * WORTH,
    })
    expect(limits).toMatchObject({
      maxMarketLoss: 5 * WORTH,
      maxDailyLoss: 5 * WORTH,
      maxOpenOrders: PAPER_LIMITS.maxOpenOrders,
    })
  })

  it("in sums leaves room in one order for its largest trade, however large the account", () => {
    const capped = { ...PAPER_LIMITS, maxOrderContracts: 10 }
    // A quarter of a million dollars buys 2,500,000 contracts at ten cents.
    const large = moneyPreset("bold", 1_000_000 * DOLLAR, capped, "sums")
    expect(large.money.maxTrade).toBe(250_000 * DOLLAR)
    expect(large.limits.maxOrderContracts).toBe(2_500_000)
    // A small account keeps the room it had.
    const small = moneyPreset("bold", WORTH, capped, "sums")
    expect(small.limits.maxOrderContracts).toBe(10_000)
    // No cap stays no cap.
    const open = moneyPreset("bold", WORTH, PAPER_LIMITS, "sums")
    expect(open.limits.maxOrderContracts).toBeNull()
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

  it("are worked out from the account when an amount is a share of it", () => {
    // A smallest trade of 20% is $200 of $1,000, and a loss on one market of 5% is $50.
    const settings = money({
      shares: { minTrade: 0.2, maxMarketLoss: 0.05 },
    })
    expect(moneyWarnings(settings, PAPER_LIMITS)).toEqual([
      "The limit for the loss on one market is smaller than one trade.",
    ])
    // With real money nobody says here what the account is worth, so shares are not compared.
    const real = { ...settings, bankroll: 0 }
    expect(moneyWarnings(real, PAPER_LIMITS)).toEqual([])
    expect(moneyWarnings(real, PAPER_LIMITS, WORTH)).toHaveLength(1)
  })

  it("name a limit of contracts that no trade can keep to", () => {
    const warning =
      "The limit for contracts per order is smaller than one trade."
    const upTo = (maxOrderContracts: number) => ({
      ...PAPER_LIMITS,
      maxOrderContracts,
    })
    // Ten contracts cost less than a smallest trade of $10 at any price.
    const ten = money({ minTrade: 10 * DOLLAR })
    expect(moneyWarnings(ten, upTo(10))).toEqual([warning])
    expect(moneyWarnings(ten, upTo(11))).toEqual([])
    const fixed = money({ sizing: { kind: "contracts", contracts: 40 } })
    expect(moneyWarnings(fixed, upTo(39))).toEqual([warning])
    expect(moneyWarnings(fixed, upTo(40))).toEqual([])
  })
})
