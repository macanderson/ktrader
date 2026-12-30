/**
 * A strategy that goes by the nightly numbers (`entry.numbers`): what the bot does
 * without a night, with an old one, and what it says about them. That each rule gets the
 * odds of its own numbers is tested in `nightly-odds.test.ts`.
 */
import { CONTRACT } from "@ktrader/core"
import type { BotControl, Rule } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { describe, expect, it } from "vitest"

import { nightNews } from "./nights"
import { bench, market, OPEN, ruleWith } from "./testing/bench"

const DAY = 24 * 3_600_000
/** Midnight of the day that the bench is in. */
const TONIGHT = Math.floor(OPEN / DAY) * DAY

const bitcoin = market({ ticker: "KXBTC15M-1", seriesTicker: "KXBTC15M" })
const ether = market({ ticker: "KXETH15M-1", seriesTicker: "KXETH15M" })

const edge = { kind: "edge", minEdge: 5, odds: "blended" } as const
/** Buys once where the odds beat the price, and holds to the result. */
const USUAL = ruleWith({ entry: edge })
const NIGHTLY = ruleWith({ entry: { ...edge, numbers: "nightly" } })

/** Bitcoin at 48 to 50 cents, and usual odds that would buy it: whatever is not bought is not bought for want of a night. */
function setup() {
  const desk = bench()
  const trader = desk.trader("a", {
    series: { updown: "KXBTC15M", above: "KXBTCD" },
  })
  desk.list(bitcoin, ether)
  for (const { ticker } of [bitcoin, ether]) desk.setOdds(ticker, 0.9)
  return {
    desk,
    trader,
    night: (nightTs: number, { ticker } = bitcoin) => {
      desk.setNight(ticker, { nightTs, model: 0.9 })
    },
    /** Lets time pass with prices that stay fresh. */
    pass: async (ms: number, bid = 48, ask = 50): Promise<void> => {
      for (let passed = 0; passed < ms; passed += 1_000) {
        for (const { ticker } of [bitcoin, ether]) desk.quote(ticker, bid, ask)
        await desk.run(1_000)
      }
    },
    held: ({ ticker } = bitcoin): number =>
      (openPositions(trader.state!.account).find((one) => one.ticker === ticker)
        ?.qty ?? 0) / CONTRACT,
    status: async () => {
      const status = await desk.status()
      if (!status) throw new Error("The bot has not reported.")
      return status
    },
  }
}

/** Two strategies side by side: the nightly numbers on Bitcoin, the usual ones on Ether. */
const both = (nightly: Rule = NIGHTLY): Partial<BotControl> => ({
  plan: {
    kind: "set",
    legs: [
      {
        id: "night",
        rule: nightly,
        markets: [{ series: "KXBTC15M", share: 1 }],
      },
      { id: "usual", rule: USUAL, markets: [{ series: "KXETH15M", share: 1 }] },
    ],
  },
})

describe("a strategy that goes by the nightly numbers", () => {
  it("buys nothing without a night, says so, and buys as soon as there is one", async () => {
    const bot = setup()
    await bot.desk.arm(NIGHTLY)
    await bot.pass(5_000)
    expect(bot.held()).toBe(0)
    const without = await bot.status()
    expect(without.state).toBe("running")
    expect(without.nights).toEqual({ KXBTC15M: null })
    expect(without.problem).toBe(
      "There are no nightly numbers for Bitcoin yet, and a strategy that goes by them buys nothing without them. Look at the web app's scheduled jobs: the nights job makes them, and the minute job learns how far to trust them."
    )

    bot.night(TONIGHT)
    await bot.pass(3_000)
    expect(bot.held()).toBe(1)
    const bought = await bot.status()
    expect(bought.nights).toEqual({ KXBTC15M: TONIGHT })
    expect(bought.problem).toBeNull()
  })

  it("trades on with a night that is old, and the status says which one it is", async () => {
    const bot = setup()
    bot.night(TONIGHT - 9 * DAY)
    await bot.desk.arm(NIGHTLY)
    await bot.pass(3_000)
    expect(bot.held()).toBe(1)
    const { nights, problem } = await bot.status()
    expect(nights).toEqual({ KXBTC15M: TONIGHT - 9 * DAY })
    expect(problem).toBeNull()
  })

  it("sells at its prices when the night is gone, and takes back a bid that waits", async () => {
    const stops = setup()
    stops.night(TONIGHT)
    await stops.desk.arm({ ...NIGHTLY, exit: { ...NIGHTLY.exit, stop: 5 } })
    await stops.pass(3_000)
    expect(stops.held()).toBe(1)
    stops.desk.setNight(bitcoin.ticker, null)
    await stops.pass(3_000, 40, 42)
    expect(stops.held()).toBe(0)

    const waits = setup()
    const waiting = () => openOrders(waits.trader.state!.ledger)
    waits.night(TONIGHT)
    await waits.desk.arm({
      ...NIGHTLY,
      order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
    })
    await waits.pass(3_000)
    expect(waiting()).toMatchObject([{ status: "resting" }])
    waits.desk.setNight(bitcoin.ticker, null)
    await waits.pass(4_000)
    expect(waiting()).toEqual([])
  })

  it("counts a turn without a night as one without odds", async () => {
    const bot = setup()
    await bot.desk.arm({ ...NIGHTLY, every: 60, maxEntries: 13 })
    await bot.pass(65_000)
    expect(bot.held()).toBe(0)
    expect(bot.trader.status?.counts?.run).toMatchObject({ no_odds: 1 })
    bot.night(TONIGHT)
    await bot.pass(60_000)
    expect(bot.held()).toBe(1)
  })

  it("leaves the other strategies of its bot alone, and the status names the series that lacks a night", async () => {
    const bot = setup()
    await bot.desk.arm(USUAL, both())
    await bot.pass(3_000)
    expect([bot.held(bitcoin), bot.held(ether)]).toEqual([0, 1])
    const { nights, problem } = await bot.status()
    expect(nights).toEqual({ KXBTC15M: null })
    // The bot buys, so nothing stands in its way.
    expect(problem).toBeNull()
  })

  it("says nothing about nights once its run is over", async () => {
    const bot = setup()
    await bot.desk.arm(NIGHTLY)
    await bot.pass(3_000)
    await bot.desk.control({ enabled: false })
    await bot.pass(8_000)
    const over = await bot.status()
    expect(over.state).toBe("off")
    expect(over.nights).toBeUndefined()
    expect(over.problem).toBeNull()
    // The next run goes by the usual numbers.
    await bot.desk.arm(USUAL)
    await bot.pass(8_000)
    expect(bot.held()).toBe(1)
    expect((await bot.status()).nights).toBeUndefined()
  })
})

describe("a strategy that goes by the usual numbers", () => {
  it("sends the same orders and reports the same, whatever the nights are", async () => {
    const reports = []
    for (const nightTs of [null, TONIGHT]) {
      const bot = setup()
      if (nightTs !== null)
        for (const one of [bitcoin, ether])
          bot.desk.setNight(one.ticker, { nightTs, model: 0.1 })
      await bot.desk.arm(USUAL)
      await bot.pass(5_000)
      expect(bot.held()).toBe(1)
      const status = await bot.status()
      expect(status).not.toHaveProperty("nights")
      // Every run gets an id of its own.
      const told = JSON.stringify([bot.desk.trail, status])
      reports.push(told.replaceAll(status.runId ?? "", "run"))
    }
    expect(reports[1]).toBe(reports[0])
  })
})
