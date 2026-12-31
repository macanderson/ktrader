import { describe, expect, it } from "vitest"

import { DEFAULT_EDGE } from "./edge-track"
import type { MarketView } from "./engine"
import { tradeFee } from "./fees"
import type { Side } from "./market"
import {
  accountValue,
  accountWorth,
  asksNewAccount,
  type BotMoney,
  DEFAULT_MONEY,
  edgeFollowing,
  exampleOf,
  exampleTrade,
  followsEdge,
  limitsInForce,
  moneyPreset,
  moneySizer,
  moneyWarnings,
  mostPaid,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
  SAMPLE_TRADE,
  stakeOf,
  stakeQty,
  tradeBounds,
} from "./money"
import {
  type Account,
  openAccount,
  recordFill,
  recordResult,
} from "./risk/account"
import type { Rule } from "./rule"
import { EVERY_MINUTE } from "./rules/learned-odds"
import { entryCost, kellyShare } from "./rules/signal"
import { NEW_RULE_STATE, stepRule } from "./sim/rule-engine"
import { ruleWith, viewWith } from "./sim/testing"
import { newYorkDay } from "./time"
import { CONTRACT, DOLLAR, MOST_QTY, opposite } from "./units"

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
    // A hundredth of a contract costs 0.5175 cents: $100 pays for 19,323 of them, and $200 for 38,647.
    expect(buys({ sizing: { kind: "dollars", dollars: 100 * DOLLAR } })).toBe(
      193.23
    )
    const percent = { sizing: { kind: "percent", percent: 10 } } as const
    expect(buys(percent)).toBe(193.23)
    expect(buys(percent, { worth: 2 * WORTH })).toBe(386.47)
  })

  it("grows with the edge and with the account when it goes by the edge", () => {
    const view = (odds: number) => viewWith({ blended: odds, model: odds })
    const half = { sizing: { kind: "kelly", fraction: 0.5 } } as const
    // (0.60 - 0.5175) / (1 - 0.5175) is 17.1% of the account, and half of that is $85.49.
    expect(buys(half, { view: view(0.6) })).toBe(165.2)
    expect(buys(half, { view: view(0.6), worth: 2 * WORTH })).toBe(330.4)
    expect(buys(half, { view: view(0.7) })).toBeGreaterThan(330.4)
    expect(
      buys({ sizing: { kind: "kelly", fraction: 1 } }, { view: view(0.6) })
    ).toBe(330.4)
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
    expect(buys(half, { view: holding(100) })).toBe(68.58)
    expect(buys(half, { view: holding(-100) })).toBe(165.2)
  })

  it("is raised to the smallest trade and cut to the largest", () => {
    const one = { sizing: { kind: "contracts", contracts: 1 } } as const
    // 19.33 contracts cost $10.0033, and 19.32 only $9.9981.
    expect(buys({ ...one, minTrade: 10 * DOLLAR })).toBe(19.33)
    const many = { sizing: { kind: "contracts", contracts: 900 } } as const
    expect(buys({ ...many, maxTrade: 10 * DOLLAR })).toBe(19.32)
    // Where both leave no hundredth between them, the upper one holds.
    expect(buys({ ...one, minTrade: 10 * DOLLAR, maxTrade: 10 * DOLLAR })).toBe(
      19.32
    )
    expect(buys({ ...one, maxTrade: 0.4 * DOLLAR })).toBe(0.77)
  })

  it("is a hundredth of a contract at least while nothing is held on that side", () => {
    // Half of the Kelly stake on 5 cents is 0.43 cents, and a hundredth costs 0.5175.
    expect(buys(HALF, { view: EDGE, worth: 0.05 * DOLLAR })).toBe(0.01)
    const percent = { sizing: { kind: "percent", percent: 1 } } as const
    expect(buys(percent, { worth: 0.1 * DOLLAR })).toBe(0.01)
    // With something held there, a stake that buys nothing more buys nothing.
    expect(buys(HALF, { view: holding(1), worth: 0.05 * DOLLAR })).toBe(0)
    expect(buys(percent, { view: holding(1), worth: 0.1 * DOLLAR })).toBe(0)
    // A largest trade below a hundredth is the owner's, and it holds.
    expect(
      buys(
        { ...HALF, maxTrade: 0.005 * DOLLAR },
        { view: EDGE, worth: 5 * DOLLAR }
      )
    ).toBe(0)
  })

  it("is what the sum of money that the owner set pays for, and nothing when that is no hundredth", () => {
    // 30 cents in each trade buy 0.57 of a contract that costs 51.75.
    const sum = (dollars: number) =>
      ({ sizing: { kind: "dollars", dollars: dollars * DOLLAR } }) as const
    expect(buys(sum(0.3))).toBe(0.57)
    // Half a cent does not pay for a hundredth, which costs 0.5175. At 25 cents one costs 0.263.
    expect(buys(sum(0.005))).toBe(0)
    const cheap = viewWith({ bid: 2_300, ask: 2_500 })
    expect(
      moneySizer(money(sum(0.005)), WORTH)(ALWAYS, "yes", 2_500, cheap)
    ).toBe(1)
  })

  it("grows tenfold when the account does, from $1 on, with the settings a new account starts with", () => {
    const at = (worth: number): number =>
      moneySizer(DEFAULT_MONEY, worth)(ALWAYS, "yes", PRICE, EDGE) / CONTRACT
    // 8.549% of the account, at 51.75 cents a contract: 8.5 cents, 85 cents, $8.55, $85.49, $854.92 and $8,549.22.
    expect(at(1 * DOLLAR)).toBe(0.16)
    expect(at(10 * DOLLAR)).toBe(1.65)
    expect(at(100 * DOLLAR)).toBe(16.52)
    expect(at(1_000 * DOLLAR)).toBe(165.2)
    expect(at(10_000 * DOLLAR)).toBe(1_652.02)
    expect(at(100_000 * DOLLAR)).toBe(16_520.23)
    const real = moneySizer(REAL_MONEY, 100_000 * DOLLAR)
    expect(real(ALWAYS, "yes", PRICE, EDGE)).toBe(1_652_023)
  })

  it("takes the place of the size in the rule on duty", () => {
    const view = viewWith({ blended: 0.6, model: 0.6 })
    expect(EVERY_MINUTE.size).toEqual({ kind: "contracts", contracts: 1 })
    const usual = moneySizer(DEFAULT_MONEY, WORTH)
    const qty = usual(EVERY_MINUTE, "yes", PRICE, view)
    expect(qty).toBeGreaterThan(100 * CONTRACT)
  })
})

describe("an account of any size, down to a cent", () => {
  /** The example of the Bot page: YES at 80 cents costs 81.12 with its fee, and the strategy puts it at 85%. */
  const FAVORITE = viewWith({
    bid: 7_900,
    ask: 8_000,
    blended: 0.85,
    model: 0.85,
  })
  const TAKE = ruleWith()
  /** The hundredths that the settings of a new account buy of it. */
  const bought = (worth: number): number =>
    moneySizer(DEFAULT_MONEY, worth)(TAKE, "yes", 8_000, FAVORITE)
  /** The books after an order of that size was filled at 80 cents and lost. */
  const afterLoss = (account: Account, qty: number, turn: number): Account =>
    recordResult(
      recordFill(account, {
        id: `fill-${turn}`,
        orderId: `order-${turn}`,
        clientId: `client-${turn}`,
        ticker: `TEST-${turn}`,
        book: "bid",
        price: 8_000,
        qty,
        maker: false,
        fee: tradeFee(8_000, qty, FAVORITE.spec.fees, "taker"),
        ts: turn,
      }),
      `TEST-${turn}`,
      "no",
      turn
    )

  it("buys a part of a contract with $1 that costs about its Kelly share, and still holds most of the dollar after that trade loses", () => {
    // Half of the Kelly stake is 10.275% of the account, and a hundredth costs 0.8112 cents: 0.12 contracts for 9.7 cents.
    const qty = bought(DOLLAR)
    expect(qty).toBe(12)
    const one = afterLoss(openAccount(DOLLAR), qty, 1)
    expect(one.cash).toBe(DOLLAR - 97_344)
    // The next stake goes by what is left: 10.275% of 90.27 cents buy 0.11.
    expect(bought(one.cash)).toBe(11)
    // Twenty losses in a row do not end it. It has 12 cents then, and still buys.
    let account = one
    for (let turn = 2; turn <= 20; turn++)
      account = afterLoss(account, bought(account.cash), turn)
    expect(account.cash).toBeGreaterThan(0.1 * DOLLAR)
    expect(bought(account.cash)).toBe(1)
  })

  it("buys what its Kelly share pays for with $100, to the hundredth, and never more than its cash", () => {
    const stake = (100 * DOLLAR * 0.5 * (0.85 - 0.8112)) / (1 - 0.8112)
    const qty = bought(100 * DOLLAR)
    expect(qty).toBe(1_266)
    expect(qty * 8_112).toBeLessThanOrEqual(stake)
    expect((qty + 1) * 8_112).toBeGreaterThan(stake)
    // Whatever the settings ask for, no order costs more than there is.
    const settings: Partial<BotMoney>[] = [
      HALF,
      { sizing: { kind: "kelly", fraction: 9 } },
      { sizing: { kind: "percent", percent: 100 } },
      { sizing: { kind: "contracts", contracts: 500 } },
      { sizing: { kind: "dollars", dollars: 500 * DOLLAR } },
    ]
    for (const cents of [1, 2, 5, 50, 80, 100, 173, 1_000, 10_000])
      for (const one of settings) {
        const worth = cents * (DOLLAR / 100)
        const { contracts, cost } = exampleTrade(
          money(one),
          PAPER_LIMITS,
          worth
        )
        expect(contracts).toBeGreaterThan(0)
        expect(cost).toBeLessThanOrEqual(worth)
      }
  })

  it("buys nothing when it is too small for a hundredth of a contract, and says why in dollars and cents", () => {
    // A hundredth costs 0.8112 cents. One cent pays for it, and 0.8 cents do not.
    expect(exampleTrade(money(HALF), PAPER_LIMITS, 0.01 * DOLLAR)).toEqual({
      contracts: 0.01,
      cost: 8_112,
      cut: null,
    })
    expect(exampleTrade(money(HALF), PAPER_LIMITS, 0.008 * DOLLAR)).toEqual({
      contracts: 0,
      cost: 0,
      cut: "$0.00 in cash does not cover this order and the others that are open.",
    })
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
  })

  it("sends orders on paper as it does with real money, as many as the strategy asks for", () => {
    expect(PAPER_LIMITS).toMatchObject({
      maxOrdersPerMinute: null,
      maxOpenOrders: null,
      // What is left is about prices, not about money or orders.
      maxQuoteAgeMs: 5_000,
      minSecondsToClose: 5,
    })
    expect(REAL_LIMITS).toEqual(PAPER_LIMITS)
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
    // $20 is 38.647 contracts at 51.75 cents, and $50 is 96.618.
    expect(buys({ ...one, ...shares })).toBe(38.65)
    expect(buys({ ...many, ...shares })).toBe(96.61)
    expect(buys({ ...one, ...shares }, { worth: 10 * WORTH })).toBe(386.48)
    expect(buys({ ...many, ...shares }, { worth: 10 * WORTH })).toBe(966.18)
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
    // The whole stake is $85.49, which buys 165.2.
    expect(buys(HALF, { view: EDGE, edgeShare: 1 })).toBe(165.2)
    expect(buys(HALF, { view: EDGE, edgeShare: 0.82 })).toBe(135.46)
    expect(buys(HALF, { view: EDGE, edgeShare: 0.5 })).toBe(82.6)
    // It never raises a stake above what the rule asks for.
    expect(buys(HALF, { view: EDGE, edgeShare: 1.7 })).toBe(165.2)
    expect(buys(HALF, { view: EDGE, edgeShare: Number.NaN })).toBe(165.2)
  })

  it("still buys a hundredth of a contract on a signal when none of the edge arrived", () => {
    expect(buys(HALF, { view: EDGE, edgeShare: 0 })).toBe(0.01)
    expect(buys(HALF, { view: EDGE, edgeShare: -3 })).toBe(0.01)
    // One for a result, not one every time the rule comes round again.
    expect(buys(HALF, { view: holding(1), edgeShare: 0 })).toBe(0)
    // A smallest trade that the owner set holds here too: 19.33 contracts cost $10.0033.
    expect(
      buys({ ...HALF, minTrade: 10 * DOLLAR }, { view: EDGE, edgeShare: 0 })
    ).toBe(19.33)
  })

  it("is a setting that the owner can turn off, and that only a stake by the edge has", () => {
    const off = { ...HALF, edge: { ...DEFAULT_EDGE, follows: false } }
    expect(followsEdge(money(off))).toBe(false)
    expect(buys(off, { view: EDGE, edgeShare: 0.5 })).toBe(165.2)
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
    expect(buys(percent, { view: EDGE, edgeShare: 0.5 })).toBe(193.23)
  })
})

describe("the part of the stake that one strategy and market get", () => {
  it("multiplies the stake of every kind of size", () => {
    // The whole Kelly stake of $85.49 buys 165.2. A quarter of it, $21.37, buys 41.3.
    expect(buys(HALF, { view: EDGE, share: 0.25 })).toBe(41.3)
    // $100 buys 193.23, and $25 buys 48.3.
    const dollars = { sizing: { kind: "dollars", dollars: 100 * DOLLAR } }
    expect(buys(dollars as Partial<BotMoney>, { share: 0.25 })).toBe(48.3)
    // 10% of $1,000 is $100 again.
    const percent = { sizing: { kind: "percent", percent: 10 } }
    expect(buys(percent as Partial<BotMoney>, { share: 0.25 })).toBe(48.3)
    // The whole number of contracts is what the owner named, and a quarter of ten is 2.5.
    const fixed = { sizing: { kind: "contracts", contracts: 10 } }
    expect(buys(fixed as Partial<BotMoney>, { share: 0.25 })).toBe(2.5)
  })

  it("comes on top of the share of the edge that arrived", () => {
    // $85.49 times 0.5 times 0.5 is $21.37.
    expect(buys(HALF, { view: EDGE, edgeShare: 0.5, share: 0.5 })).toBe(41.3)
  })

  it("still buys a hundredth of a contract when its part of the stake is smaller than that", () => {
    // A hundredth of $8.55 is 8.5 cents, on an account of $100, and buys 0.16.
    expect(buys(HALF, { view: EDGE, worth: 100 * DOLLAR, share: 0.01 })).toBe(
      0.16
    )
    expect(buys(HALF, { view: EDGE, share: 0 })).toBe(0.01)
    // A hundred-thousandth of the owner's $100 in each trade is 0.1 cents. That does not pay for a hundredth, and still buys one.
    const dollars = { sizing: { kind: "dollars", dollars: 100 * DOLLAR } }
    expect(buys(dollars as Partial<BotMoney>, { share: 0.00001 })).toBe(0.01)
    // And not one more while that one is held.
    expect(buys(HALF, { view: holding(1), share: 0.0001 })).toBe(0)
  })

  it("leaves the owner's smallest and largest trade as they are, for one order", () => {
    // The smallest trade of $10 buys 19.33, whatever the part.
    expect(
      buys({ ...HALF, minTrade: 10 * DOLLAR }, { view: EDGE, share: 0.01 })
    ).toBe(19.33)
    // The largest trade of $20 buys 38.64, and half of the stake would buy 82.6.
    expect(
      buys({ ...HALF, maxTrade: 20 * DOLLAR }, { view: EDGE, share: 0.5 })
    ).toBe(38.64)
  })

  it("is the whole stake when it is left out or no number", () => {
    expect(buys(HALF, { view: EDGE })).toBe(165.2)
    expect(buys(HALF, { view: EDGE, share: Number.NaN })).toBe(165.2)
  })

  it("can be more than the whole stake, for every kind of size", () => {
    // Three times $85.49 is $256.48, which buys 495.6.
    expect(buys(HALF, { view: EDGE, share: 3 })).toBe(495.6)
    // Twice $100 buys 386.47.
    const dollars = { sizing: { kind: "dollars", dollars: 100 * DOLLAR } }
    expect(buys(dollars as Partial<BotMoney>, { share: 2 })).toBe(386.47)
    const percent = { sizing: { kind: "percent", percent: 10 } }
    expect(buys(percent as Partial<BotMoney>, { share: 2 })).toBe(386.47)
    const fixed = { sizing: { kind: "contracts", contracts: 10 } }
    expect(buys(fixed as Partial<BotMoney>, { share: 2 })).toBe(20)
    // Only the share is above one: the edge that arrived stays at 1 at most.
    expect(buys(HALF, { view: EDGE, edgeShare: 1.7, share: 3 })).toBe(495.6)
    // The owner's largest trade of $20 still holds, and buys 38.64.
    expect(
      buys({ ...HALF, maxTrade: 20 * DOLLAR }, { view: EDGE, share: 3 })
    ).toBe(38.64)
  })
})

describe("the most that an order may pay", () => {
  const take = (maxSlippage: number, max = 90): Rule =>
    ruleWith({
      order: { kind: "take", maxSlippage },
      filters: { price: { min: 10, max } },
    })
  /** Buys while the odds beat the price by a cent after the fee, and pays up to the last price that still leaves that. */
  const UP_TO_EDGE = ruleWith({
    entry: { kind: "edge", minEdge: 1, odds: "blended" },
    order: { kind: "take", maxSlippage: 0, upTo: "edge" },
  })
  const WAITS = ruleWith({
    order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
  })

  it("is the price the rule saw, or what the rule lets an order pay above it", () => {
    expect(mostPaid(take(0), "yes", PRICE, viewWith())).toBe(5_000)
    expect(mostPaid(take(10), "yes", PRICE, viewWith())).toBe(6_000)
    // Never above the highest price of the rule's filter.
    expect(mostPaid(take(10, 55), "yes", PRICE, viewWith())).toBe(5_500)
    // At 57 cents the fee is 1.72 cents, which leaves 1.28 of the 60. At 58 it leaves 0.29.
    expect(mostPaid(UP_TO_EDGE, "yes", PRICE, EDGE)).toBe(5_700)
    // An order that waits in the book pays its own price and no more.
    expect(mostPaid(WAITS, "yes", 4_800, viewWith())).toBe(4_800)
  })

  it("is the limit that the rule engine gives the order", () => {
    const NO = ruleWith({
      entry: { kind: "always", side: "no" },
      order: { kind: "take", maxSlippage: 10 },
    })
    const cases: [Rule, MarketView][] = [
      [take(0), viewWith()],
      [take(10), viewWith()],
      [take(10, 55), viewWith()],
      [take(3), viewWith({ bid: 8_600, ask: 8_800 })],
      [UP_TO_EDGE, EDGE],
      [NO, viewWith()],
    ]
    for (const [rule, view] of cases) {
      let seen: { side: Side; price: number } | null = null
      const { intents } = stepRule(rule, NEW_RULE_STATE, view, (...asked) => {
        seen = { side: asked[1], price: asked[2] }
        return CONTRACT
      })
      const [order] = intents.flatMap((intent) =>
        intent.kind === "place" ? [intent.request] : []
      )
      expect(order).toBeDefined()
      expect(seen).not.toBeNull()
      const { side, price } = seen!
      const limit = side === "yes" ? order!.price : opposite(order!.price)
      expect(mostPaid(rule, side, price, view)).toBe(limit)
    }
  })

  it("is what the owner's largest trade is counted at, so that no fill makes a trade larger", () => {
    const many = { sizing: { kind: "contracts", contracts: 900 } } as const
    const capped = { ...many, maxTrade: 10 * DOLLAR }
    // At 50 cents a contract costs 51.75 with its fee, and at 60 cents 61.68.
    expect(buys(capped, { rule: take(0) })).toBe(19.32)
    expect(buys(capped, { rule: take(10) })).toBe(16.21)
    // The stake itself is sized at the price the rule saw: the smallest trade, a sum, and the Kelly stake.
    const one = { sizing: { kind: "contracts", contracts: 1 } } as const
    expect(buys({ ...one, minTrade: 10 * DOLLAR }, { rule: take(10) })).toBe(
      19.33
    )
    const sum = { sizing: { kind: "dollars", dollars: 100 * DOLLAR } } as const
    expect(buys(sum, { rule: take(10) })).toBe(193.23)
    expect(buys(HALF, { rule: take(10), view: EDGE })).toBe(165.2)
  })
})

describe("the size of a stake, without a rule and a market", () => {
  it("is what the sizer gives for the same numbers", () => {
    const rule = ruleWith({ order: { kind: "take", maxSlippage: 10 } })
    const each = entryCost(rule, PRICE, EDGE) * CONTRACT
    const kelly = kellyShare(rule, "yes", PRICE, EDGE)
    expect(each).toBe(517_500)
    expect(kelly).toBeCloseTo(0.0825 / 0.4825, 12)
    const all: [Partial<BotMoney>, number | null][] = [
      [HALF, null],
      [HALF, 50 * DOLLAR],
      [{ ...HALF, minTrade: 200 * DOLLAR }, null],
      [{ ...HALF, maxTrade: 20 * DOLLAR }, null],
      [{ sizing: { kind: "percent", percent: 10 } }, null],
      [{ sizing: { kind: "dollars", dollars: 30 * DOLLAR } }, null],
      [{ sizing: { kind: "contracts", contracts: 7 } }, 50 * DOLLAR],
    ]
    for (const [settings, held] of all) {
      const view = held === null ? EDGE : holding(100)
      const stake = {
        each,
        eachAtMost: entryCost(rule, 6_000, EDGE) * CONTRACT,
        kelly,
        held,
      }
      for (const shares of [{}, { edge: 0.5 }, { share: 0.25 }])
        expect(stakeQty(money(settings), WORTH, stake, shares)).toBe(
          moneySizer(money(settings), WORTH, shares)(rule, "yes", PRICE, view)
        )
    }
  })
})

describe("the size of a very large stake", () => {
  it("ends where the dollars that it pays out can no longer be counted", () => {
    const stake = { each: 517_500, kelly: 0.17, held: null }
    const of = (settings: Partial<BotMoney>) =>
      stakeQty(money(settings), 100_000 * DOLLAR, stake)
    const vast = { sizing: { kind: "kelly", fraction: 9e9 } } as const
    expect(of(vast)).toBe(MOST_QTY)
    // The owner's largest trade still counts: $1,000 at 51.75 cents.
    expect(of({ ...vast, maxTrade: 1_000 * DOLLAR })).toBe(193_236)
  })
})

describe("the example of the next trade", () => {
  const next = (
    settings: Partial<BotMoney>,
    worth: number,
    limits = PAPER_LIMITS,
    shares = {}
  ) => exampleTrade(money(settings), limits, worth, SAMPLE_TRADE, shares)

  it("is the size by the settings, at the price and the odds of the example", () => {
    // YES at 80 cents costs 81.12 with its fee. At 85% the Kelly stake is 3.88 / 18.88 of the account, and half of it 10.275%.
    expect(next(HALF, 100 * DOLLAR)).toEqual({
      contracts: 12.66,
      // $10.128 and a fee of 14.18 cents.
      cost: 10_269_792,
      cut: null,
    })
    expect(next(HALF, 1_000 * DOLLAR)).toMatchObject({
      contracts: 126.66,
      cost: 102_746_592,
    })
    expect(next(HALF, 10_000 * DOLLAR)).toMatchObject({
      contracts: 1_266.69,
      cost: 1_027_538_928,
    })
    // The example is the one that is shown when none is named.
    expect(exampleTrade(money(HALF), PAPER_LIMITS, 100 * DOLLAR)).toEqual(
      next(HALF, 100 * DOLLAR)
    )
  })

  it("grows with the account as far as the largest trade lets it", () => {
    const sum = { ...HALF, maxTrade: 50 * DOLLAR }
    // $50 buy 61.63 contracts at 81.12 cents.
    expect(
      [100, 1_000, 10_000].map((worth) => next(sum, worth * DOLLAR).contracts)
    ).toEqual([12.66, 61.63, 61.63])
    const share = { ...HALF, shares: { maxTrade: 0.05 } }
    expect(
      [100, 1_000, 10_000].map((worth) => next(share, worth * DOLLAR).contracts)
    ).toEqual([6.16, 61.63, 616.37])
  })

  it("is cut by the owner's limits the way an order is, and says by which", () => {
    const tight = { ...PAPER_LIMITS, maxMarketLoss: 25 * DOLLAR }
    // $25 cover 30.8 contracts at 81.12 cents and a cent for rounding, and not 30.81.
    const cut = next(HALF, 1_000 * DOLLAR, tight)
    expect(cut).toMatchObject({ contracts: 30.8, cost: 24_984_960 })
    // What the settings asked for: 126.66 contracts for $102.75, and a cent of room for rounding.
    expect(cut.cut).toBe(
      "This could bring the loss on this market to $102.76. The limit is $25.00."
    )
    // 1,266.69 contracts for $1,027.54 and the cent. A sum above a thousand dollars has its comma, as on the page.
    expect(next(HALF, 10_000 * DOLLAR, tight).cut).toBe(
      "This could bring the loss on this market to $1,027.55. The limit is $25.00."
    )
    // The same limit as a share of the account grows with it: 2.5% of $10,000 are $250.
    const shared = { ...HALF, shares: { maxMarketLoss: 0.025 } }
    expect(next(shared, 1_000 * DOLLAR).contracts).toBe(30.8)
    expect(next(shared, 10_000 * DOLLAR).contracts).toBe(308.17)
    // A limit that leaves less than the smallest trade leaves nothing, and so does the bot.
    expect(
      next({ ...HALF, minTrade: 50 * DOLLAR }, 1_000 * DOLLAR, tight)
    ).toEqual({
      contracts: 0,
      cost: 0,
      cut: "Only $24.98 of it fits, and your smallest trade is $50.00. This could bring the loss on this market to $102.76. The limit is $25.00.",
    })
    // A cap on the contracts in one order.
    const capped = { ...PAPER_LIMITS, maxOrderContracts: 10 }
    expect(next(HALF, 1_000 * DOLLAR, capped)).toMatchObject({ contracts: 10 })
    // A limit that lets no order through at all.
    const shut = next(HALF, 1_000 * DOLLAR, {
      ...PAPER_LIMITS,
      maxOpenOrders: 0,
    })
    expect(shut).toMatchObject({ contracts: 0, cost: 0 })
    expect(shut.cut).toContain("open orders")
  })

  it("never costs more than the account holds", () => {
    const all = { sizing: { kind: "percent", percent: 100 } } as const
    // $100 pay for 123.27 contracts at 81.12 cents. The cent that is kept for rounding takes a hundredth of a contract off, and that is no limit to name.
    expect(next(all, 100 * DOLLAR)).toEqual({
      contracts: 123.26,
      cost: 99_988_512,
      cut: null,
    })
    const more = { sizing: { kind: "contracts", contracts: 500 } } as const
    const cut = next(more, 100 * DOLLAR)
    expect(cut.contracts).toBe(123.26)
    expect(cut.cut).not.toBeNull()
  })

  it("counts the cash and the largest trade at the most that the order may pay", () => {
    // The order may pay 90 cents, which is 90.63 with the fee there.
    const pays = { ...SAMPLE_TRADE, atMost: 9_000 }
    const all = money({ sizing: { kind: "percent", percent: 100 } })
    // $100 cover 110.32 contracts at 90.63 cents and not 110.33. At the 80 cents on offer they cost 110.32 x 81.12 cents.
    expect(exampleTrade(all, PAPER_LIMITS, 100 * DOLLAR, pays)).toEqual({
      contracts: 110.32,
      cost: 89_491_584,
      cut: "$100.00 in cash does not cover this order and the others that are open.",
    })
    // A largest trade of $50 buys 55.16 contracts at 90.63 cents, where it bought 61.63 at 81.12.
    const capped = money({ ...HALF, maxTrade: 50 * DOLLAR })
    expect(exampleTrade(capped, PAPER_LIMITS, 1_000 * DOLLAR, pays)).toEqual({
      contracts: 55.16,
      cost: 44_745_792,
      cut: null,
    })
    // A stake far below the account is the same at either price.
    expect(exampleTrade(money(HALF), PAPER_LIMITS, 100 * DOLLAR, pays)).toEqual(
      next(HALF, 100 * DOLLAR)
    )
    // A limit below the price on offer is no limit: the order pays the price.
    expect(
      exampleTrade(all, PAPER_LIMITS, 100 * DOLLAR, {
        ...SAMPLE_TRADE,
        atMost: 7_000,
      })
    ).toEqual(exampleTrade(all, PAPER_LIMITS, 100 * DOLLAR))
  })

  it("takes the most that an order may pay from the rule", () => {
    const take = (maxSlippage: number, max = 95): Rule =>
      ruleWith({
        order: { kind: "take", maxSlippage },
        filters: { price: { min: 10, max } },
      })
    expect(exampleOf(take(10))).toEqual({ ...SAMPLE_TRADE, atMost: 9_000 })
    expect(exampleOf(take(0))).toEqual({ ...SAMPLE_TRADE, atMost: 8_000 })
    // Never above the highest price of the rule's filter, and never below the price on offer.
    expect(exampleOf(take(10, 85))).toEqual({ ...SAMPLE_TRADE, atMost: 8_500 })
    expect(exampleOf(take(10, 75))).toEqual({ ...SAMPLE_TRADE, atMost: 8_000 })
    // Up to the edge: at 83 cents the fee is 0.99 cents, which leaves 1.01 of the 85. At 84 it leaves 0.06.
    const upToEdge = ruleWith({
      entry: { kind: "edge", minEdge: 1, odds: "blended" },
      order: { kind: "take", maxSlippage: 0, upTo: "edge" },
      filters: { price: { min: 10, max: 95 } },
    })
    expect(exampleOf(upToEdge)).toEqual({ ...SAMPLE_TRADE, atMost: 8_300 })
    // An order that waits in the book pays its own price.
    const waits = ruleWith({
      order: { kind: "wait", offset: 0, cancelAfter: 60, cancelOnMove: null },
    })
    expect(exampleOf(waits)).toEqual(SAMPLE_TRADE)
    // Another example than the one that is shown.
    expect(exampleOf(take(5), { price: 6_000, odds: 0.7 })).toEqual({
      price: 6_000,
      odds: 0.7,
      atMost: 6_500,
    })
  })

  it("follows the share of the edge that arrived, and is no trade when the odds do not beat the price", () => {
    // Half of the stake: 5.1377% of $100 buy 6.33.
    expect(
      next(HALF, 100 * DOLLAR, PAPER_LIMITS, { edge: 0.5 }).contracts
    ).toBe(6.33)
    // Nothing arrived: a hundredth of a contract, so that the bot keeps measuring.
    expect(next(HALF, 100 * DOLLAR, PAPER_LIMITS, { edge: 0 }).contracts).toBe(
      0.01
    )
    expect(
      exampleTrade(money(HALF), PAPER_LIMITS, 100 * DOLLAR, {
        price: 8_000,
        odds: 0.8,
      })
    ).toEqual({ contracts: 0, cost: 0, cut: null })
  })
})

describe("a preset", () => {
  const NAMES = ["no_limits", "steady", "bold", "all_in"] as const

  it("can be what a new account starts with: half of the Kelly stake and no bound on a trade or a loss", () => {
    const set = {
      ...PAPER_LIMITS,
      maxOrderContracts: 10,
      maxDailyLoss: 60 * DOLLAR,
      maxOpenOrders: 7,
    }
    for (const form of ["shares", "sums"] as const) {
      const { money: settings, limits } = moneyPreset(
        "no_limits",
        WORTH,
        set,
        form
      )
      expect(settings).toEqual({
        bankroll: WORTH,
        sizing: { kind: "kelly", fraction: 0.5 },
        minTrade: 0,
        maxTrade: null,
      })
      // What is no amount of money stays as the owner set it.
      expect(limits).toEqual({ ...PAPER_LIMITS, maxOpenOrders: 7 })
    }
  })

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
    // A quarter of a million dollars buys 250 million contracts at a tenth of a cent, the lowest price there is.
    const large = moneyPreset("bold", 1_000_000 * DOLLAR, capped, "sums")
    expect(large.money.maxTrade).toBe(250_000 * DOLLAR)
    expect(large.limits.maxOrderContracts).toBe(250_000_000)
    // The 25 cents that a dollar puts into its largest trade buy 250.
    const small = moneyPreset("bold", DOLLAR, capped, "sums")
    expect(small.limits.maxOrderContracts).toBe(250)
    // More room than that stays.
    const wide = { ...PAPER_LIMITS, maxOrderContracts: 9_000 }
    const same = moneyPreset("bold", DOLLAR, wide, "sums")
    expect(same.limits.maxOrderContracts).toBe(9_000)
    // It ends where the dollars that an order pays out can no longer be counted.
    const last = moneyPreset("all_in", 100_000_000 * DOLLAR, capped, "sums")
    expect(last.limits.maxOrderContracts).toBe(9_007_199_254)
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

  it("compare a trade with what the account is worth, also for real money", () => {
    // Real money has no account value among its settings, so nothing is compared.
    const real = money({
      bankroll: 0,
      sizing: { kind: "dollars", dollars: 5 * DOLLAR },
    })
    expect(moneyWarnings(real, PAPER_LIMITS)).toEqual([])
    // The bot says that the account holds $1.
    expect(moneyWarnings(real, PAPER_LIMITS, DOLLAR)).toEqual([
      "One trade is larger than the whole account.",
    ])
    // What a real account starts with says nothing about an account of $1.
    expect(moneyWarnings(REAL_MONEY, PAPER_LIMITS, DOLLAR)).toEqual([])
    // A paper account that has grown is compared as it is now, not as it began.
    const grown = money({
      bankroll: 100 * DOLLAR,
      sizing: { kind: "dollars", dollars: 150 * DOLLAR },
    })
    expect(moneyWarnings(grown, PAPER_LIMITS)).toHaveLength(1)
    expect(moneyWarnings(grown, PAPER_LIMITS, 200 * DOLLAR)).toEqual([])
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
