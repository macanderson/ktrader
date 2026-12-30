/**
 * The measured edge of a very small order, all the way through the bot. For each fill
 * the exchange rounds the balance against us by up to a hundredth of a cent. On a
 * hundredth of a contract that is up to a cent for each contract. The account pays it,
 * and the measure of the edge leaves it out. The numbers are made up: YES is on offer
 * at 99 cents with a fee of 0.0693 cents, and the rule puts it at 99.6%.
 */
import type { BotControl, BotMoney } from "@ktrader/core"
import { DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, CASH, market, ruleWith } from "./testing/bench"

/** Buys YES at the price on offer, also a dear one, and holds it to the result. */
const TAKE = ruleWith({ filters: { price: { min: 10, max: 99.5 } } })

/** A cent buys a hundredth of a contract. Only the trades of this bot count: the tests stand for nothing. */
const MONEY: BotMoney = {
  ...DEFAULT_MONEY,
  sizing: { kind: "dollars", dollars: 0.01 * DOLLAR },
  edge: { follows: true, priorOrders: 0, halfLifeDays: 30 },
}

/** The status after a bot bought a hundredth of a contract at 99 cents and its market got this result. */
const after = async (result: "yes" | "no") => {
  const desk = bench()
  desk.trader("a")
  desk.list(market())
  desk.setOdds("TEST-1", 0.996)
  await desk.arm(TAKE, { money: MONEY, limits: PAPER_LIMITS })
  desk.quote("TEST-1", 98, 99)
  await desk.run(3_000)
  expect((await desk.status())?.positions).toMatchObject([{ qty: 1 }])
  desk.list(market({ status: "settled", result }))
  await desk.run(3_000)
  return desk.status()
}

/** Two strategies that buy the same market, and an owner who has the bot sell everything when it stops. */
const PAIR: Partial<BotControl> = {
  plan: {
    kind: "set",
    legs: ["one", "two"].map((id) => ({
      id,
      rule: TAKE,
      markets: [{ series: "BTC15", share: 1 }],
    })),
  },
  money: MONEY,
  limits: PAPER_LIMITS,
  flattenOnStop: true,
}

describe("the measured edge of a hundredth of a contract", () => {
  it("has the whole profit of a win in it, although the account got nothing", async () => {
    const status = await after("yes")
    // The account paid a cent and got a cent back.
    expect(status?.cash).toBe(CASH)
    expect(status?.pnlTotal).toBe(0)
    // A contract costs 99.0693 cents: the rule expected 0.5307 cents of it, and it made 0.9307. A hundredth of that, in millionths of a dollar.
    expect(status?.edge).toMatchObject({
      share: 1,
      orders: 1,
      contracts: 0.01,
      expected: 53,
      made: 93,
    })
  })

  it("has the price and the fee of a loss in it, and not the cent that the account lost", async () => {
    const status = await after("no")
    expect(status?.pnlTotal).toBe(-10_000)
    expect(status?.edge).toMatchObject({
      share: 0,
      orders: 1,
      expected: 53,
      made: -9_907,
    })
  })

  it("leaves rounding out for each strategy when one order sells what two of them hold", async () => {
    const desk = bench()
    desk.trader("a", { series: { updown: "BTC15", above: "BTCHOUR" } })
    const shared = { ticker: "BTC15-1", seriesTicker: "BTC15" }
    desk.list(market(shared))
    desk.setOdds(shared.ticker, 0.6)
    await desk.arm(TAKE, PAIR)
    desk.quote(shared.ticker, 48, 50)
    await desk.run(3_000)
    expect((await desk.status())?.positions).toMatchObject([{ qty: 2 }])
    await desk.control({ enabled: false })
    await desk.run(6_000)
    desk.quote(shared.ticker, 48, 50)
    await desk.run(6_000)
    expect((await desk.status())?.positions).toEqual([])
    desk.list(market({ ...shared, status: "settled", result: "yes" }))
    await desk.run(3_000)
    // Bought at 50 cents and sold at 48, with fees of 1.75 and 1.7472 cents: a contract lost 5.4972 cents.
    const edge = { orders: 1, contracts: 0.01, made: -550 }
    expect((await desk.status())?.legs).toMatchObject([
      { id: "one", edge },
      { id: "two", edge },
    ])
  })
})
