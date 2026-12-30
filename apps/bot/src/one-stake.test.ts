/**
 * Two strategies of one bot buy the same side of one market. One result pays or
 * takes what both bought, so together they get no more than one whole stake.
 * `packages/core/src/one-stake.test.ts` has the sums for one strategy.
 *
 * The numbers are made up: an account of $1,000, YES at 50 cents, which costs
 * 51.75 cents with its fee, and odds of 60%. Half of the Kelly stake is $85.49,
 * and that buys 165.20 contracts.
 */
import type { BotControl, BotMoney, Order, Rule } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { flatPosition } from "@ktrader/core/risk/account"
import { describe, expect, it } from "vitest"

import { atStake } from "./legs"
import { bench, market, OPEN, ruleWith } from "./testing/bench"

const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const { ticker } = bitcoin

const MONEY: BotMoney = {
  ...DEFAULT_MONEY,
  bankroll: 1_000 * DOLLAR,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
  edge: { follows: false, priorOrders: 0, halfLifeDays: 30 },
}

/** Buys YES once in each market at the price on offer, and holds it to the result. */
const TAKE = ruleWith()
/** The same, from five minutes after the open. */
const LATER = ruleWith({ filters: { secondsLeft: { min: 0, max: 600 } } })

const leg = (id: string, rule: Rule, share: number): PlanLeg => ({
  id,
  rule,
  markets: [{ series: "BTC15", share }],
})

/** What the strategies bought, in contracts, in the order in which they did. */
async function bought(
  legs: readonly PlanLeg[],
  { laterOdds = 0.6, before = null as Partial<BotControl> | null } = {}
): Promise<Record<string, number>> {
  const desk = bench(OPEN + 30_000)
  const trader = desk.trader("a", { series: { updown: "BTC15" } })
  /** Lets time pass with YES at 48 to 50 cents and plenty on offer. */
  const show = async (ms: number): Promise<void> => {
    for (let passed = 0; passed < ms; passed += 2_000) {
      desk.quote(ticker, 48, 50, 50_000)
      await desk.run(2_000)
    }
  }
  desk.list(bitcoin)
  desk.setOdds(ticker, 0.6)
  const plan: Partial<BotControl> = {
    plan: { kind: "set", legs: [...legs] },
    money: MONEY,
  }
  await desk.arm(TAKE, { ...(before ?? plan), limits: PAPER_LIMITS })
  await show(6_000)
  if (before !== null) {
    await desk.control(plan)
    await show(20_000)
  }
  desk.setOdds(ticker, laterOdds)
  await desk.run(OPEN + 300_000 - desk.now)
  await show(6_000)
  return Object.fromEntries(
    Object.entries(trader.state?.parts[ticker] ?? {}).map(([key, { qty }]) => [
      key.slice(key.lastIndexOf("-") + 1),
      qty / CONTRACT,
    ])
  )
}

describe("two strategies that buy the same side of one market", () => {
  it("get one whole stake together in the same look, and the second only what the first left", async () => {
    // The first order is still on its way when the second is sized. $82.60 are for contracts, and the $2.89 of its fee are left.
    expect(await bought([leg("x", TAKE, 1), leg("y", TAKE, 1)])).toEqual({
      x: 165.2,
      y: 5.58,
    })
  })

  it("both get their share when the owner splits the stake", async () => {
    expect(await bought([leg("x", TAKE, 0.5), leg("y", TAKE, 0.5)])).toEqual({
      x: 82.6,
      y: 82.6,
    })
  })

  it("get what better odds add to the stake when the second one buys later", async () => {
    // At 65% the stake is $136.91 of the $997.11 that are left after the fee. $82.60 of it are used up.
    const legs = [leg("x", TAKE, 1), leg("y", LATER, 1)]
    expect(await bought(legs, { laterOdds: 0.65 })).toEqual({
      x: 165.2,
      y: 104.94,
    })
  })

  it("count what no strategy bought, once for all of them", async () => {
    // A run of one rule bought 100 contracts for $50, as a person could by hand. Its fee leaves $998.25, and the stake is $85.34.
    const before: Partial<BotControl> = {
      plan: {
        kind: "rule",
        rule: ruleWith({ size: { kind: "contracts", contracts: 100 } }),
        counted: false,
        checksum: null,
      },
      money: null,
    }
    expect(await bought([leg("x", TAKE, 1)], { before })).toEqual({ x: 68.29 })
  })
})

describe("what one result can take on each side", () => {
  const order = (changes: Partial<Order>): Order => ({
    clientId: "r1-x-BTC15-1-1",
    ticker,
    book: "bid",
    price: 5_000,
    qty: 3 * CONTRACT,
    tif: "gtc",
    postOnly: false,
    reduceOnly: false,
    expiresTs: null,
    reason: "test",
    orderId: null,
    status: "pending",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
    createdTs: 1,
    updatedTs: 1,
    error: null,
    ...changes,
  })
  const holding = (contracts: number, dollars: number) => ({
    ...flatPosition(ticker),
    qty: contracts * CONTRACT,
    cost: dollars * DOLLAR,
  })

  it("is what the account holds, at cost, and nothing on the other side", () => {
    expect(atStake(flatPosition(ticker), [])).toEqual({ yes: null, no: null })
    expect(atStake(holding(2, 1), [])).toEqual({ yes: DOLLAR, no: null })
    expect(atStake(holding(-5, 2), [])).toEqual({ yes: null, no: 2 * DOLLAR })
  })

  it("has what the open orders can still buy, at their limits", () => {
    // Three YES at 50 cents, of which one is filled and is in the account.
    const bid = order({ filledQty: CONTRACT, status: "resting" })
    expect(atStake(holding(1, 0.5), [bid])).toEqual({
      yes: 1.5 * DOLLAR,
      no: null,
    })
    // An order to sell YES at 60 cents buys NO at 40.
    const ask = order({ book: "ask", price: 6_000, qty: 2 * CONTRACT })
    expect(atStake(flatPosition(ticker), [bid, ask])).toEqual({
      yes: DOLLAR,
      no: 0.8 * DOLLAR,
    })
  })

  it("has only what is left when an order first closes the other side", () => {
    // Five of NO for $2. A bid for three closes three of them, and one for eight leaves three of YES at 50 cents.
    expect(atStake(holding(-5, 2), [order({})])).toEqual({
      yes: null,
      no: 2 * DOLLAR,
    })
    expect(atStake(holding(-5, 2), [order({ qty: 8 * CONTRACT })])).toEqual({
      yes: 1.5 * DOLLAR,
      no: 2 * DOLLAR,
    })
  })
})
