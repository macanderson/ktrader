/**
 * A paper run says what a real one would have done with the same money: the same
 * settings, prices, and odds make the same orders in both. The paper bot trades on
 * its own books, and the one with real money through the real gateway against the
 * stand-in exchange on this computer.
 *
 * No size is written down here. `packages/core/src/money.test.ts` has the sums.
 */
import type { BotMoney, RiskLimits } from "@ktrader/core"
import {
  DEFAULT_MONEY,
  DOLLAR,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
} from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { NOON } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import { bench, ruleWith } from "./testing/bench"
import {
  A,
  B,
  first,
  positionOf,
  second,
  setUp,
  stopAll,
} from "./testing/exchange-desk"
import type { Trader } from "./trader"

afterEach(stopAll)

const CASH = 1_000 * DOLLAR
/** Buys YES once in each market at the price on offer. Its own size is one contract, which the settings replace. */
const RULE = ruleWith({ size: { kind: "contracts", contracts: 1 } })
/** Prices in cents and the contracts on each side. The second market shows its prices once the first is bought, so its stake is taken of what is left. */
const SHOWN: [ticker: string, bid: number, ask: number, contracts: number][] = [
  [A, 45, 47, 2_000],
  [B, 60, 62, 2_000],
]
const ODDS = { [A]: 0.6, [B]: 0.7 }

interface Settings {
  money?: Partial<BotMoney>
  limits?: Partial<RiskLimits>
}

/** What a bot sent, oldest first, and what came of it, with the limits that it says it goes by. */
const doneBy = (trader: Trader) => ({
  orders: Object.values(trader.state?.ledger ?? {})
    .map(({ order }) => order)
    .sort((a, b) => a.createdTs - b.createdTs)
    .map(({ ticker, book, price, qty, status }) => ({
      ticker,
      book,
      price,
      qty,
      status,
    })),
  limits: trader.status?.limits,
  cash: trader.state?.account.cash ?? NaN,
})

async function onPaper({ money, limits }: Settings) {
  const desk = bench(NOON + 60_000)
  const trader = desk.trader("a", { paperCash: CASH })
  desk.list(first, second)
  for (const [ticker, odds] of Object.entries(ODDS)) desk.setOdds(ticker, odds)
  await desk.arm(RULE, {
    money: { ...DEFAULT_MONEY, bankroll: CASH, ...money },
    limits: { ...PAPER_LIMITS, ...limits },
  })
  for (const shown of SHOWN) {
    for (let look = 0; look < 6; look++) {
      desk.quote(...shown)
      await desk.run(1_000)
    }
    expect(positionOf(trader, shown[0])).toBeGreaterThan(0)
  }
  return doneBy(trader)
}

async function withRealMoney({ money, limits }: Settings) {
  const desk = await setUp("real")
  desk.exchange.floor.open(CASH)
  const trader = desk.trader("a")
  for (const [ticker, odds] of Object.entries(ODDS)) desk.setOdds(ticker, odds)
  await desk.arm(RULE, {
    money: { ...REAL_MONEY, ...money },
    limits: { ...REAL_LIMITS, ...limits },
  })
  for (const shown of SHOWN) {
    desk.show(...shown)
    await desk.until(() => {
      expect(positionOf(trader, shown[0])).toBeGreaterThan(0)
      expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
      expect(trader.state?.account.cash).toBe(desk.exchange.floor.cash)
    })
  }
  return doneBy(trader)
}

describe("the same money, settings, and prices on paper and with real money", () => {
  it.each<[string, Settings]>([
    ["what a first start sets, by the edge", {}],
    [
      "a share of the account",
      { money: { sizing: { kind: "percent", percent: 10 } } },
    ],
    [
      "the same money each time",
      { money: { sizing: { kind: "dollars", dollars: 25 * DOLLAR } } },
    ],
    [
      "the same contracts each time",
      { money: { sizing: { kind: "contracts", contracts: 12 } } },
    ],
    ["a largest trade", { money: { maxTrade: 20 * DOLLAR } }],
    [
      "a smallest trade",
      {
        money: {
          sizing: { kind: "dollars", dollars: 5 * DOLLAR },
          minTrade: 40 * DOLLAR,
        },
      },
    ],
    [
      "a largest trade as a share of the account",
      { money: { shares: { maxTrade: 0.03 } } },
    ],
    ["a limit for contracts per order", { limits: { maxOrderContracts: 7 } }],
    [
      "a limit on what may be lost on one market",
      { limits: { maxMarketLoss: 15 * DOLLAR } },
    ],
  ])("make the same orders: %s", async (_, settings) => {
    const { cash, ...paper } = await onPaper(settings)
    const { cash: realCash, ...real } = await withRealMoney(settings)
    expect(paper.orders.map(({ ticker }) => ticker)).toEqual([A, B])
    expect(paper.limits).toEqual({ ...PAPER_LIMITS, ...settings.limits })
    expect(real).toEqual(paper)
    // The books round what an order costs to a hundredth of a cent, and the stand-in exchange does not.
    expect(Math.abs(realCash - cash)).toBeLessThan(100 * paper.orders.length)
  })
})
