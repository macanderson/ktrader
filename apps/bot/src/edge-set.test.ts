/**
 * The measure of the edge where one bot trades several strategies at once. The
 * numbers are made up: YES is offered at 50 cents, its fee is 1.75 cents, and the
 * rule puts it at 60%.
 */
import type { BotControl, BotMoney } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { openPositions } from "@ktrader/core/risk/account"
import { describe, expect, it } from "vitest"

import { bench, market, OPEN, ruleWith } from "./testing/bench"

type Desk = ReturnType<typeof bench>

/** Buys YES at the price on offer, once in each market, and holds it to the result. It asks until its order leaves. */
const TAKE = ruleWith()
/** The series for a plan that names none, as the real bot has them. */
const SERIES = { updown: "BTC15", above: "BTCHOUR" } as const
const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const ether = market({ ticker: "ETH15-1", seriesTicker: "ETH15" })

/** The bot reads its owner's settings every five seconds. */
const READS_SETTINGS_MS = 6_000

/** Only the trades of this bot count: the tests stand for nothing. */
const MONEY: BotMoney = {
  ...DEFAULT_MONEY,
  edge: { follows: true, priorOrders: 0, halfLifeDays: 30 },
}

/** The owner lets a market lose half a cent at most. A hundredth of a contract can lose 0.5175, so no order leaves. */
const TIGHT = { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR }

const on = (series: string): PlanLeg["markets"] => [{ series, share: 1 }]

/** Bitcoin and Ether side by side, each with a strategy of its own. */
const SET: Partial<BotControl> = {
  plan: {
    kind: "set",
    legs: [
      { id: "btc", rule: TAKE, markets: on("BTC15") },
      { id: "eth", rule: TAKE, markets: on("ETH15") },
    ],
  },
  money: MONEY,
}

/** A bot that is armed with both markets open, and no price shown yet. */
const armed = async (limits = PAPER_LIMITS) => {
  const desk = bench(OPEN + 30_000)
  desk.trader("a", { series: SERIES })
  desk.list(bitcoin, ether)
  desk.setOdds(bitcoin.ticker, 0.6)
  desk.setOdds(ether.ticker, 0.6)
  await desk.arm(TAKE, { ...SET, limits })
  return {
    desk,
    /** Shows YES at 48 to 50 cents on Ether's market, with plenty on offer, and lets the bot look. */
    show: async (): Promise<void> => {
      desk.quote(ether.ticker, 48, 50, 50_000)
      await desk.run(3_000)
    },
    /** Ether's market gets its result, and the bot hears of it. */
    settle: async (result: "yes" | "no"): Promise<void> => {
      desk.list(bitcoin, { ...ether, status: "settled", result })
      await desk.run(3_000)
    },
  }
}

const held = async (desk: Desk): Promise<number> => {
  const positions = (await desk.status())?.positions ?? []
  const position = positions.find((one) => one.ticker === ether.ticker)
  return (position?.qty ?? 0) / CONTRACT
}

/** What the strategy for Ether measured. */
const measured = async (desk: Desk) =>
  (await desk.status())?.legs?.find(({ id }) => id === "eth")?.edge

describe("a strategy of a set that asks until its order leaves", () => {
  it("counts a signal once that a limit kept from leaving and that it bought later", async () => {
    const { desk, show, settle } = await armed(TIGHT)
    await show()
    expect(await held(desk)).toBe(0)
    // The limit goes, the rule asks again, and its order leaves.
    await desk.control({ limits: PAPER_LIMITS })
    await desk.run(READS_SETTINGS_MS)
    await show()
    const bought = await held(desk)
    expect(bought).toBeGreaterThan(1)
    await settle("yes")
    // The order is the signal: one trade of what it bought, and no second one of a single contract.
    const edge = await measured(desk)
    expect(edge?.orders).toBeCloseTo(1, 4)
    expect(edge?.contracts).toBeCloseTo(bought, 2)
  })

  it("counts a signal as one contract when its order never left", async () => {
    const { desk, show, settle } = await armed(TIGHT)
    await show()
    await settle("yes")
    expect(await held(desk)).toBe(0)
    // The rule expected 8.25 cents of the contract, and it would have made 48.25.
    const edge = await measured(desk)
    expect(edge?.orders).toBeCloseTo(1, 4)
    expect(edge?.contracts).toBeCloseTo(1, 4)
    expect(edge?.expected).toBeCloseTo(0.0825 * DOLLAR, 0)
    expect(edge?.made).toBeCloseTo(0.4825 * DOLLAR, 0)
  })
})

describe("two strategies of a set that hold opposite sides of one market", () => {
  it("each get its result when the stream never showed it, although the account holds nothing", async () => {
    const desk = bench(OPEN + 30_000)
    const asked: string[] = []
    const trader = desk.trader("a", {
      series: SERIES,
      timing: { retireMs: 600_000 },
      findResult: ({ ticker }) => {
        asked.push(ticker)
        return Promise.resolve(0)
      },
    })
    const down = ruleWith({ entry: { kind: "always", side: "no" } })
    desk.list(bitcoin)
    desk.setOdds(bitcoin.ticker, 0.6)
    await desk.arm(TAKE, {
      plan: {
        kind: "set",
        legs: [
          { id: "up", rule: TAKE, markets: on("BTC15") },
          { id: "down", rule: down, markets: on("BTC15") },
        ],
      },
    })
    desk.quote(bitcoin.ticker, 48, 50)
    await desk.run(3_000)
    expect(openPositions(trader.state!.account)).toEqual([])
    expect(Object.keys(trader.state!.parts)).toEqual([bitcoin.ticker])
    // The market leaves the list while nobody looks, and its result with it.
    desk.list()
    await desk.run(bitcoin.closeTs - desk.now + 70_000)
    expect(new Set(asked)).toEqual(new Set([bitcoin.ticker]))
    const { edge, parts } = trader.state!
    const made = Object.values(edge.tallies).map((tally) => tally.made)
    // DOWN won: UP lost its 50 cents, and DOWN got a dollar for 52.
    expect(made).toEqual([
      expect.closeTo(-0.5175 * DOLLAR, -4),
      expect.closeTo(0.4625 * DOLLAR, -4),
    ])
    expect(parts).toEqual({})
    await desk.run(700_000)
    expect(trader.state!.markets).toEqual({})
  })
})
