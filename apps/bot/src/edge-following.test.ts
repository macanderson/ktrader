/**
 * The paper bot with amounts that are shares of the account, and with stakes
 * that follow the edge its own trades brought in. The numbers are made up, and
 * worked by hand: YES is offered at 50 cents, its fee is 1.75 cents, and the rule puts it at 60%.
 * So the rule expects 8.25 cents of every contract, and half of the Kelly stake is
 * 8.549% of the account.
 */
import type { BotMoney, MarketSpec } from "@ktrader/core"
import {
  CONTRACT,
  DAY_PAUSE,
  DEFAULT_MONEY,
  DOLLAR,
  PAPER_LIMITS,
  PRICE_ONE,
} from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, CASH, market, OPEN, ruleWith } from "./testing/bench"
import type { TraderOptions } from "./trader"

type Desk = ReturnType<typeof bench>

/** Buys YES at the price on offer, once in each market, and holds it to the result. */
const TAKE = ruleWith()
const NAMES = ["TEST-1", "TEST-2", "TEST-3", "TEST-4"] as const
const [A, B, C, D] = NAMES
const CENT = DOLLAR / 100

/** The bot reads its owner's settings every five seconds. */
const READS_SETTINGS_MS = 6_000

/** Only the trades of this bot count: the tests stand for nothing. */
const OWN_TRADES = { follows: true, priorOrders: 0, halfLifeDays: 30 }

const money = (changes: Partial<BotMoney> = {}): BotMoney => ({
  ...DEFAULT_MONEY,
  ...changes,
})

/** A bot that is armed with the four markets open, and no price shown yet. */
const armed = async (
  settings: BotMoney,
  limits = PAPER_LIMITS,
  options: Partial<TraderOptions> = {}
) => {
  const desk = bench(OPEN + 30_000)
  const trader = desk.trader("a", options)
  const results = new Map<string, "yes" | "no">()
  const listed = (): MarketSpec[] =>
    NAMES.map((ticker) => {
      const result = results.get(ticker)
      return market({
        ticker,
        ...(result && { status: "settled" as const, result }),
      })
    })
  desk.list(...listed())
  for (const ticker of NAMES) desk.setOdds(ticker, 0.6)
  await desk.arm(TAKE, { money: settings, limits })
  return {
    desk,
    trader,
    /** Shows YES at 48 to 50 cents on one market, with plenty on offer, and lets the bot look. */
    show: async (ticker: string): Promise<void> => {
      desk.quote(ticker, 48, 50, 50_000)
      await desk.run(3_000)
    },
    /** The market gets its result, and the bot hears of it. */
    settle: async (ticker: string, result: "yes" | "no"): Promise<void> => {
      results.set(ticker, result)
      desk.list(...listed())
      await desk.run(3_000)
    },
  }
}

const held = async (desk: Desk, ticker: string): Promise<number> => {
  const positions = (await desk.status())?.positions ?? []
  return (positions.find((one) => one.ticker === ticker)?.qty ?? 0) / CONTRACT
}

const limitLines = async (desk: Desk) =>
  (await desk.signals()).flatMap(({ line }) =>
    line.kind === "limits" ? [line] : []
  )

describe("the settings a new account starts with", () => {
  it("buy half of the Kelly stake on what the account is worth, with no limit in the way", async () => {
    const { desk, show } = await armed(DEFAULT_MONEY)
    await show(A)
    // 8.549% of $1,000 is $85.49, and a contract costs 51.75 cents.
    expect(await held(desk, A)).toBe(165.2)
    expect(await desk.status()).toMatchObject({
      state: "running",
      shares: true,
      // $82.60 for the contracts are still in the account. The fee of $2.891 is gone.
      worth: CASH - 2_891_000,
      limits: PAPER_LIMITS,
      edge: {
        share: 1,
        orders: 0,
        follows: true,
        sentence:
          "No trade of this strategy has settled yet, so stakes are at 100%.",
      },
    })
  })
})

describe("stakes that follow the measured edge", () => {
  it("hold what a trade made against what the rule expected of it, and size the next stake by that", async () => {
    const { desk, trader, show, settle } = await armed(
      money({ edge: OWN_TRADES })
    )
    await show(A)
    expect(await held(desk, A)).toBe(165.2)
    await settle(A, "no")
    const lost = {
      share: 0,
      orders: 1,
      contracts: 165.2,
      // 165.2 contracts at 8.25 cents.
      expected: 13_629_000,
      // They cost $82.60 and $2.891 of fees, and paid nothing.
      made: -85_491_000,
      follows: true,
      sentence:
        "Trades brought in none of the edge the rule expected, so the bot buys a hundredth of a contract on a signal until they do.",
    }
    expect((await desk.status())?.edge).toMatchObject(lost)
    // The bot does not stop. It buys a hundredth of a contract on the next signal.
    await show(B)
    expect(await held(desk, B)).toBe(0.01)
    expect((await desk.status())?.state).toBe("running")
    // The next process knows what the last one measured.
    desk.kill(trader)
    desk.trader("b")
    await desk.run(120_000)
    expect(await desk.status()).toMatchObject({
      shift: { holder: "b" },
      edge: lost,
    })
  })

  it("forget the trades of a run that was deleted", async () => {
    const deleted: string[] = []
    const { desk, show, settle } = await armed(
      money({ edge: OWN_TRADES }),
      PAPER_LIMITS,
      {
        saveHistory: () => Promise.resolve(),
        deletedRuns: () => Promise.resolve([...deleted]),
      }
    )
    await show(A)
    await settle(A, "no")
    expect((await desk.status())?.edge).toMatchObject({ share: 0, orders: 1 })
    const runId = (await desk.status())!.runId!
    await desk.control({ enabled: false })
    await desk.run(READS_SETTINGS_MS)
    deleted.push(runId)

    // The next run is saved to the history at its start, and the bot asks then.
    await desk.arm(TAKE, {
      money: money({ edge: OWN_TRADES }),
      limits: PAPER_LIMITS,
    })
    await desk.run(READS_SETTINGS_MS)
    expect((await desk.status())?.runId).not.toBe(runId)
    expect((await desk.status())?.edge).toMatchObject({ share: 1, orders: 0 })
    await show(B)
    expect(await held(desk, B)).toBeGreaterThan(100)
  })

  it("come back once hundredths of a contract bring the edge in again", async () => {
    const { desk, show, settle } = await armed(money({ edge: OWN_TRADES }))
    await show(A)
    await settle(A, "no")
    // Each order counts once, whatever its size, in cents a contract: 8.25 expected, 51.75 lost.
    await show(B)
    expect(await held(desk, B)).toBe(0.01)
    await settle(B, "yes")
    // The hundredth cost 0.5175 cents, and the exchange rounds the account down to 0.52. So it made 48 cents a contract.
    // Two orders: 16.5 cents expected, and 48 - 51.75 = -3.75 made. Still nothing arrived.
    const two = (await desk.status())!.edge!
    expect(two.share).toBe(0)
    // The first order has faded for six seconds of its thirty days.
    expect(two.orders).toBeCloseTo(2, 4)
    await show(C)
    expect(await held(desk, C)).toBe(0.01)
    await settle(C, "yes")
    // Three orders: 24.75 cents expected and 44.25 made. All of the edge arrived.
    const three = (await desk.status())!.edge!
    expect(three.orders).toBeCloseTo(3, 4)
    expect(three).toMatchObject({
      share: 1,
      sentence:
        "Trades brought in all of the edge the rule expected, so stakes are at 100%.",
    })
    // The account is worth $1,000 - $85.491 + two times 0.48 cents = $914.5186, and 8.549% of it buys 151.08.
    await show(D)
    expect(await held(desk, D)).toBe(151.08)
  })

  it("come back without money, by the signals that a limit kept from leaving", async () => {
    const settings = money({ edge: OWN_TRADES })
    const { desk, show, settle } = await armed(settings)
    await show(A)
    await settle(A, "no")
    expect((await desk.status())?.edge).toMatchObject({ share: 0, orders: 1 })
    // The owner lets a market lose half a cent at most. A hundredth of a contract can lose 0.5175, so no order leaves.
    const tight = { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR }
    await desk.control({ limits: tight })
    await desk.run(READS_SETTINGS_MS)
    await show(B)
    expect(await held(desk, B)).toBe(0)
    await settle(B, "yes")
    // The signal counts as one contract: 8.25 cents expected, 48.25 made. With the lost order that is still less than nothing.
    const two = (await desk.status())!.edge!
    expect(two.share).toBe(0)
    expect(two.orders).toBeCloseTo(2, 4)
    await show(C)
    expect(await held(desk, C)).toBe(0)
    await settle(C, "yes")
    // Three orders: 24.75 cents expected and 44.75 made.
    const three = (await desk.status())!.edge!
    expect(three.share).toBe(1)
    expect(three.orders).toBeCloseTo(3, 4)
    // The limit goes, and the stake is whole again: 8.549% of the $914.509 in the account buy 151.07.
    await desk.control({ limits: PAPER_LIMITS })
    await desk.run(READS_SETTINGS_MS)
    await show(D)
    expect(await held(desk, D)).toBe(151.07)
  })

  it("keep a signal that waits for its result when the bot's program starts again", async () => {
    // The owner lets a market lose half a cent at most, so no order leaves and the signal counts as one contract.
    const tight = { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR }
    const { desk, trader, show, settle } = await armed(
      money({ edge: OWN_TRADES }),
      tight
    )
    await show(A)
    expect(await held(desk, A)).toBe(0)
    // The next process tidies its books before it has heard of any market.
    desk.kill(trader)
    desk.trader("b")
    await desk.run(120_000)
    expect((await desk.status())?.shift.holder).toBe("b")
    await settle(A, "yes")
    // One contract: 8.25 cents expected, and a dollar for 51.75 cents made.
    expect((await desk.status())?.edge).toMatchObject({
      share: 1,
      orders: 1,
      expected: 82_500,
      made: 482_500,
    })
  })

  it.each([
    { name: "", restart: false },
    { name: ", also in a program that starts after the close", restart: true },
  ])(
    "look up the result of a signal without an order that the stream never showed$name",
    async ({ restart }) => {
      const asked: { ticker: string; eventTicker: string }[] = []
      const options: Partial<TraderOptions> = {
        findResult: ({ ticker, eventTicker }) => {
          asked.push({ ticker, eventTicker })
          // A YES contract paid a dollar.
          return Promise.resolve(PRICE_ONE)
        },
      }
      // No order leaves, so the bot holds nothing there and the signal counts as one contract.
      const tight = { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR }
      const { desk, trader, show } = await armed(
        money({ edge: OWN_TRADES }),
        tight,
        options
      )
      await show(A)
      expect(await held(desk, A)).toBe(0)
      // The exchange lists the market no more before it has a result.
      desk.list()
      if (restart) desk.kill(trader)
      const pastClose = market({ ticker: A }).closeTs - desk.now + 90_000
      if (restart) {
        await desk.run(pastClose)
        desk.trader("b", options)
        await desk.run(120_000)
      } else await desk.run(pastClose)
      expect(asked).toContainEqual({
        ticker: A,
        eventTicker: market({ ticker: A }).eventTicker,
      })
      // One contract: 8.25 cents expected, and a dollar for 51.75 cents made.
      expect((await desk.status())?.edge).toMatchObject({
        share: 1,
        orders: 1,
        expected: 82_500,
        made: 482_500,
      })
    }
  )

  it("forget a signal whose market is long over and never got a result", async () => {
    const tight = { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR }
    const { desk, show, settle } = await armed(
      money({ edge: OWN_TRADES }),
      tight
    )
    await show(A)
    // The market closes, and the exchange lists it no more. An hour after the close nobody waits for it.
    desk.list()
    await desk.run(market({ ticker: A }).closeTs - desk.now + 3_660_000)
    await settle(A, "yes")
    expect((await desk.status())?.edge).toMatchObject({ share: 1, orders: 0 })
  })

  it("do not count a signal that was turned down for another reason than money", async () => {
    // No order may be open at all: that is about the pace, and nobody knows what an order would have got.
    const { desk, show, settle } = await armed(money({ edge: OWN_TRADES }), {
      ...PAPER_LIMITS,
      maxOpenOrders: 0,
    })
    await show(A)
    expect(await held(desk, A)).toBe(0)
    await settle(A, "yes")
    expect((await desk.status())?.edge).toMatchObject({ share: 1, orders: 0 })
  })

  it("leave the stakes alone when the owner turns the following off, and still measure", async () => {
    const { desk, show, settle } = await armed(
      money({ edge: { ...OWN_TRADES, follows: false } })
    )
    await show(A)
    await settle(A, "no")
    expect((await desk.status())?.edge).toMatchObject({
      share: 0,
      follows: false,
      sentence:
        "Trades brought in none of the edge the rule expected. Stakes do not follow it.",
    })
    // 8.549% of the $914.509 that are left buy 151.07.
    await show(B)
    expect(await held(desk, B)).toBe(151.07)
  })

  it("leave a stake that is no Kelly stake as it is", async () => {
    const { desk, show, settle } = await armed(
      money({
        sizing: { kind: "dollars", dollars: 20 * DOLLAR },
        edge: OWN_TRADES,
      })
    )
    await show(A)
    // $20 buy 38.64 contracts.
    expect(await held(desk, A)).toBe(38.64)
    await settle(A, "no")
    expect((await desk.status())?.edge).toMatchObject({
      share: 0,
      follows: false,
    })
    await show(B)
    expect(await held(desk, B)).toBe(38.64)
  })

  it("measure a run that counts with the size in its rule, and say that its stakes do not follow", async () => {
    const desk = bench(OPEN + 30_000)
    desk.trader("a")
    desk.list(market(), market({ ticker: B }))
    desk.setOdds(A, 0.6)
    await desk.arm(TAKE, { money: null })
    desk.quote(A, 48, 50, 50_000)
    await desk.run(3_000)
    desk.list(
      market({ status: "settled", result: "yes" }),
      market({ ticker: B })
    )
    await desk.run(3_000)
    expect((await desk.status())?.edge).toMatchObject({
      orders: 1,
      contracts: 1,
      expected: 8.25 * CENT,
      made: 48.25 * CENT,
      follows: false,
    })
  })
})

describe("an amount that is a share of the account", () => {
  const HUNDRED = { kind: "dollars", dollars: 100 * DOLLAR } as const

  it("bounds a trade by what the account is worth", async () => {
    const { desk, show } = await armed(
      money({ sizing: HUNDRED, shares: { maxTrade: 0.05 } })
    )
    await show(A)
    // 5% of $1,000 is $50, which buys 96.61. The owner's $100 would buy 193.23.
    expect(await held(desk, A)).toBe(96.61)
  })

  it("limits a loss by what the account is worth, and the status says the sum it stands for", async () => {
    const { desk, show } = await armed(
      money({ sizing: HUNDRED, shares: { maxMarketLoss: 0.03 } })
    )
    await show(A)
    // 3% of $1,000 is $30. The order is made smaller to fit: 57.95 contracts cost $29.9892 with their fee.
    expect(await held(desk, A)).toBe(57.95)
    const status = (await desk.status())!
    // The fee of 57.95 contracts is $1.0142, so the account is worth $998.9858 now.
    expect(status.worth).toBe(CASH - 1_014_200)
    expect(status.limits.maxMarketLoss).toBe(
      Math.round((CASH - 1_014_200) * 0.03)
    )
    // The owner's own sums are as they were.
    expect(
      (await desk.signals()).flatMap(({ line }) =>
        line.kind === "run" ? [line.limits.maxMarketLoss] : []
      )
    ).toEqual([30 * DOLLAR])
  })

  it("writes a change of limits down when the owner makes one, and not when the account moves", async () => {
    const settings = money({
      sizing: HUNDRED,
      shares: { maxMarketLoss: 0.03 },
    })
    const { desk, show, settle } = await armed(settings)
    await show(A)
    await settle(A, "no")
    // The account lost $29.9892, so the share stands for less. Nobody changed a limit.
    expect(await limitLines(desk)).toEqual([])
    await desk.control({
      money: { ...settings, shares: { maxMarketLoss: 0.05 } },
    })
    await desk.run(READS_SETTINGS_MS)
    const worth = (await desk.status())!.worth!
    expect(worth).toBe(CASH - 29_989_200)
    expect(await limitLines(desk)).toMatchObject([
      { limits: { maxMarketLoss: Math.round(worth * 0.05) } },
    ])
    // And once only.
    await show(B)
    expect(await limitLines(desk)).toHaveLength(1)
  })

  it("counts the day's loss against what the account was worth when the day began", async () => {
    const { desk, show, settle } = await armed(
      money({ sizing: HUNDRED, shares: { maxDailyLoss: 0.05 } })
    )
    await show(A)
    // 5% of $1,000 is $50. The order is made smaller to fit: 96.59 contracts cost $49.9854 with their fee.
    expect(await held(desk, A)).toBe(96.59)
    await settle(A, "no")
    const status = (await desk.status())!
    expect(status.pnlToday).toBe(-49_985_400)
    // Still 5% of the $1,000 that the day began with, and not of the $950.0146 that are left.
    expect(status.limits.maxDailyLoss).toBe(50 * DOLLAR)
    // 1.46 cents are left of the day, and they buy two hundredths of a contract for 1.04.
    await show(B)
    expect(await held(desk, B)).toBe(0.02)
    await settle(B, "no")
    // The 0.42 cents that are left then buy none.
    await show(C)
    expect(await held(desk, C)).toBe(0)
    expect((await desk.status())?.state).toBe("running")
  })

  it("pauses new trades when the day's loss has reached the owner's share", async () => {
    const settings = money({ sizing: HUNDRED })
    const { desk, show, settle } = await armed(settings)
    await show(A)
    expect(await held(desk, A)).toBe(193.23)
    await settle(A, "no")
    // 193.23 contracts and their fee: $99.9966 are lost. A tenth of the $1,000 the day began with is $100.
    await desk.control({
      money: { ...settings, shares: { maxDailyLoss: 0.1 } },
    })
    await desk.run(READS_SETTINGS_MS)
    expect(await desk.status()).toMatchObject({
      state: "running",
      pnlToday: -99_996_600,
      problem: null,
      limits: { maxDailyLoss: 100 * DOLLAR },
    })
    // 9% of it is $90, and the loss is past that.
    await desk.control({
      money: { ...settings, shares: { maxDailyLoss: 0.09 } },
    })
    await desk.run(READS_SETTINGS_MS)
    // The status calls a pause "halted", with the pause as its problem. The bot goes on by itself.
    expect(await desk.status()).toMatchObject({
      state: "halted",
      problem: DAY_PAUSE,
      limits: { maxDailyLoss: 90 * DOLLAR },
    })
    await show(B)
    expect(await held(desk, B)).toBe(0)
  })
})
