/**
 * Kalshi can raise the fee of a series at any time. The bot goes on buying then, with
 * the stake, the cash, and the edge counted at the new fee. The numbers are made up:
 * YES is on offer at 50 cents, and the rule puts it at 60%. A contract costs 51.75
 * cents at the usual fee, and 53.5 cents at twice that fee.
 */
import type { BotControl, BotMoney, FeeSchedule } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { describe, expect, it } from "vitest"

import { bench, market, NO_TRADE_KEY, OPEN, ruleWith } from "./testing/bench"
import { venueOpener } from "./venues"

type Desk = ReturnType<typeof bench>

const USUAL: FeeSchedule = { kind: "quadratic", multiplier: 1 }
const TWICE: FeeSchedule = { kind: "quadratic", multiplier: 2 }

/** Buys YES at the price on offer, once in each market, and holds it to the result. */
const TAKE = ruleWith()

/** Only the trades of this bot count: the tests stand for nothing. */
const MONEY: BotMoney = {
  ...DEFAULT_MONEY,
  edge: { follows: true, priorOrders: 0, halfLifeDays: 30 },
}

/** Shows YES at 48 to 50 cents, with plenty on offer, and lets the bot look. */
const show = async (desk: Desk, ...tickers: string[]): Promise<void> => {
  for (const ticker of tickers) desk.quote(ticker, 48, 50, 50_000)
  await desk.run(3_000)
}

const refusals = async (desk: Desk): Promise<string[]> =>
  (await desk.signals()).flatMap(({ line }) =>
    line.kind === "signal" && line.refused !== null ? [line.refused] : []
  )

/** What the bot holds of a market, in contracts. */
const held = async (desk: Desk, ticker = "TEST-1"): Promise<number> => {
  const positions = (await desk.status())?.positions ?? []
  const position = positions.find((one) => one.ticker === ticker)
  return (position?.qty ?? 0) / CONTRACT
}

describe("a market whose fee is raised", () => {
  const armed = async (fees: FeeSchedule, money = MONEY) => {
    const desk = bench()
    desk.trader("a")
    desk.list(market({ fees }))
    desk.setOdds("TEST-1", 0.6)
    await desk.arm(TAKE, { money, limits: PAPER_LIMITS })
    return desk
  }

  it.each([
    // Half of the Kelly stake on $1,000: (60 - 51.75) / (100 - 51.75) / 2, which is $85.49 at 51.75 cents each.
    ["the usual fee", USUAL, 165.2],
    // (60 - 53.5) / (100 - 53.5) / 2, which is $69.89 at 53.5 cents each.
    ["twice the usual fee", TWICE, 130.64],
  ])("is bought with a stake that fits %s", async (_name, fees, contracts) => {
    const desk = await armed(fees)
    await show(desk, "TEST-1")
    expect(await held(desk)).toBe(contracts)
    expect(await refusals(desk)).toEqual([])
  })

  it("is bought with all of the cash when the owner stakes all of it, and the cash pays for the fee", async () => {
    const desk = await armed(TWICE, {
      ...MONEY,
      sizing: { kind: "percent", percent: 100 },
    })
    await show(desk, "TEST-1")
    // $999.99 by 53.5 cents. The other cent is kept for rounding.
    expect(await held(desk)).toBe(1_869.14)
    const status = await desk.status()
    expect(status?.cash).toBeGreaterThanOrEqual(0)
    expect(status?.cash).toBeLessThan(0.02 * DOLLAR)
  })

  it("counts in the measured edge with the fee that was paid", async () => {
    const desk = await armed(TWICE)
    await show(desk, "TEST-1")
    desk.list(market({ fees: TWICE, status: "settled", result: "yes" }))
    await desk.run(3_000)
    // The rule expected 6.5 cents of each of the 130.64 contracts, and each made 46.5.
    const edge = (await desk.status())?.edge
    expect(edge?.contracts).toBeCloseTo(130.64, 2)
    expect((edge?.expected ?? 0) / DOLLAR).toBeCloseTo(130.64 * 0.065, 3)
    expect((edge?.made ?? 0) / DOLLAR).toBeCloseTo(130.64 * 0.465, 3)
  })

  it("is bought at the new fee from the next turn on when Kalshi raises it while the window is open", async () => {
    // Ten contracts in every minute from 14 minutes before the close.
    const turns = ruleWith({
      every: 60,
      maxEntries: 13,
      filters: { secondsLeft: { min: 120, max: 840 } },
    })
    const desk = bench(OPEN + 30_000)
    desk.trader("a")
    desk.list(market({ fees: USUAL }))
    await desk.arm(turns, {
      money: { ...MONEY, sizing: { kind: "dollars", dollars: 10 * DOLLAR } },
      limits: PAPER_LIMITS,
    })
    const minute = async (): Promise<void> => {
      for (let passed = 0; passed < 60; passed += 5) {
        desk.quote("TEST-1", 48, 50, 50_000)
        await desk.run(5_000)
      }
    }
    await minute()
    // $10 by 51.75 cents.
    expect(await held(desk)).toBe(19.32)
    desk.list(market({ fees: TWICE }))
    await minute()
    // And $10 by 53.5 cents.
    expect(await held(desk)).toBeCloseTo(19.32 + 18.69, 6)
    expect(await refusals(desk)).toEqual([])
  })
})

describe("an order that waits on a market whose fee is raised", () => {
  it("counts with that fee, also when the newest list does not have the market", async () => {
    const desk = bench()
    const open = venueOpener({
      switches: { allowDemo: false },
      holder: "a",
      demoKey: null,
      tradeKey: NO_TRADE_KEY,
    })
    // The order leaves, and no answer and no news ever comes back.
    desk.trader("a", {
      open(...args) {
        const venue = open(...args)
        venue.gateway.place = () => new Promise(() => undefined)
        return venue
      },
    })
    desk.list(market({ fees: TWICE }))
    await desk.arm(TAKE)
    await show(desk, "TEST-1")
    // One contract at 50 cents, its fee of 3.5 cents, and a cent for rounding.
    expect((await desk.status())?.atRisk).toBe(545_000)
    // The books know what the market charges, so its order counts the same.
    desk.list(market({ ticker: "TEST-2" }))
    await show(desk, "TEST-2")
    expect((await desk.status())?.openOrders).toMatchObject([
      { ticker: "TEST-1" },
      { ticker: "TEST-2" },
    ])
    expect((await desk.status())?.atRisk).toBe(545_000 + 527_500)
  })
})

describe("two strategies that buy at the same moment, each on a market whose fee is raised", () => {
  const bitcoin = market({
    ticker: "BTC15-1",
    seriesTicker: "BTC15",
    fees: TWICE,
  })
  const ether = market({
    ticker: "ETH15-1",
    seriesTicker: "ETH15",
    fees: TWICE,
  })
  const on = (series: string): PlanLeg["markets"] => [{ series, share: 1 }]
  const SET: Partial<BotControl> = {
    plan: {
      kind: "set",
      legs: [
        { id: "btc", rule: TAKE, markets: on("BTC15") },
        { id: "eth", rule: TAKE, markets: on("ETH15") },
      ],
    },
    money: { ...MONEY, sizing: { kind: "percent", percent: 60 } },
    limits: PAPER_LIMITS,
  }

  it("share the cash, so that it pays for both orders and their fees", async () => {
    const desk = bench()
    desk.trader("a", { series: { updown: "BTC15", above: "BTCHOUR" } })
    desk.list(bitcoin, ether)
    await desk.arm(TAKE, SET)
    await show(desk, bitcoin.ticker, ether.ticker)
    // $600 by 53.5 cents, and what is left of the $1,000 but for a cent of each order.
    expect(await held(desk, bitcoin.ticker)).toBe(1_121.49)
    expect(await held(desk, ether.ticker)).toBe(747.63)
    const status = await desk.status()
    expect(status?.cash).toBeGreaterThanOrEqual(0)
    expect(status?.cash).toBeLessThan(0.03 * DOLLAR)
    expect(await refusals(desk)).toEqual([])
  })
})
