/**
 * A strategy that goes by the nightly numbers (`entry.numbers`): what the bot does
 * without a night, with an old one, and what it says about them. That each rule gets the
 * odds of its own numbers is tested in `nightly-odds.test.ts`.
 */
import { CONTRACT } from "@ktrader/core"
import type { BotControl, Rule } from "@ktrader/core"
import { learnedWith } from "@ktrader/core/learning/testing"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { NightlyReading } from "@ktrader/live/nightly-numbers"
import { nightOf } from "@ktrader/live/testing/nights"
import { describe, expect, it } from "vitest"

import { nightNews } from "./nights"
import { bench, market, OPEN, ruleWith } from "./testing/bench"
import type { TraderOptions } from "./trader"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Midnight of the day that the bench is in. */
const TONIGHT = Math.floor(OPEN / DAY) * DAY

const bitcoin = market({ ticker: "KXBTC15M-1", seriesTicker: "KXBTC15M" })
const ether = market({ ticker: "KXETH15M-1", seriesTicker: "KXETH15M" })

const edge = { kind: "edge", minEdge: 5, odds: "blended" } as const
/** Buys once where the odds beat the price, and holds to the result. */
const USUAL = ruleWith({ entry: edge })
const NIGHTLY = ruleWith({ entry: { ...edge, numbers: "nightly" } })

/** Bitcoin at 48 to 50 cents, and usual odds that would buy it: whatever is not bought is not bought for want of a night. */
function setup(options: Partial<TraderOptions> = {}) {
  const desk = bench()
  const trader = desk.trader("a", {
    series: { updown: "KXBTC15M", above: "KXBTCD" },
    ...options,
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
      "There are no nightly numbers for Bitcoin yet, and a strategy that goes by them buys nothing without them. The web app's nights job makes them, and its minute job learns how far to trust them. The bot's server does it when they are hours late. Look at the web app's scheduled jobs."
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

  it("writes into the signal log on which night a trade rests, and nothing for the usual numbers", async () => {
    const bot = setup()
    bot.night(TONIGHT)
    await bot.desk.arm(USUAL, both())
    await bot.pass(3_000)
    const signals = (await bot.desk.signals()).flatMap(({ line }) =>
      line.kind === "signal" ? [line] : []
    )
    expect(signals).toHaveLength(2)
    const [night, usual] = ["night", "usual"].map((leg) =>
      signals.find((line) => line.leg === leg)
    )
    expect(night).toMatchObject({ ticker: bitcoin.ticker, nightTs: TONIGHT })
    expect(usual).toMatchObject({ ticker: ether.ticker })
    expect(usual).not.toHaveProperty("nightTs")
    expect(await bot.desk.checkLog(bot.trader)).toMatchObject({ ok: true })
  })

  it("writes into the signal log how far the trust in its own odds had learned", async () => {
    const [byNight, byUsual] = [OPEN - HOUR, OPEN - 2 * HOUR]
    const bot = setup({
      learnedThrough: (series, numbers) =>
        series === bitcoin.seriesTicker && numbers === "nightly"
          ? byNight
          : series === ether.seriesTicker && numbers === undefined
            ? byUsual
            : undefined,
    })
    bot.night(TONIGHT)
    await bot.desk.arm(USUAL, both())
    await bot.pass(3_000)
    const through = (await bot.desk.signals()).flatMap(({ line }) =>
      line.kind === "signal" ? [[line.leg, line.through]] : []
    )
    expect(Object.fromEntries(through)).toEqual({
      night: byNight,
      usual: byUsual,
    })
    expect(await bot.desk.checkLog(bot.trader)).toMatchObject({ ok: true })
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
      const lines = (await bot.desk.signals()).map(({ line }) => line)
      expect(lines.map(({ kind }) => kind)).toContain("signal")
      const { signals: _, ...said } = status
      const told = JSON.stringify([bot.desk.trail, said, lines])
      reports.push(told.replaceAll(status.runId ?? "", "run"))
    }
    expect(reports[1]).toBe(reports[0])
  })
})

describe("the news about the nightly numbers", () => {
  const NOW = TONIGHT + 11 * HOUR
  const [BITCOIN, ETHER] = ["KXBTC15M", "KXETH15M"] as const
  /** @param nights By coin, midnight of its newest. @param lessons By series, the hours since the last one. */
  const read = (
    nights: Record<string, number>,
    lessons: Record<string, number>,
    untaught = 0
  ): Pick<NightlyReading, "numbers" | "through" | "taughtDay"> => {
    const each = <A, B>(
      all: Record<string, A>,
      of: (one: A, key: string) => B
    ) =>
      Object.fromEntries(
        Object.entries(all).map(([key, one]) => [key, of(one, key)])
      )
    return {
      numbers: {
        nights: each(nights, (ts, coin) => [nightOf(ts, 1, coin)]),
        learned: each(lessons, () => learnedWith(0.5, 0.02, NOW)),
      },
      through: each(lessons, (hours) => NOW - hours * HOUR),
      taughtDay: each(
        lessons,
        (hours) => Math.floor((NOW - hours * HOUR) / DAY) - untaught
      ),
    }
  }
  const lessons = { [BITCOIN]: 1, [ETHER]: 1 }

  it("is none while each coin has last night's, and for a coin that nobody trades by them", () => {
    const fresh = read({ BTC: TONIGHT, ETH: TONIGHT }, lessons)
    expect(nightNews(fresh, [BITCOIN, ETHER], NOW)).toBeNull()
    expect(nightNews(read({}, {}), [], NOW)).toBeNull()
    expect(nightNews(read({ BTC: TONIGHT }, {}), [], NOW)).toBeNull()
  })

  it("names the coins that have none, or whose odds nobody has learned to trust yet", () => {
    const none = nightNews(read({}, {}), [BITCOIN, ETHER], NOW)
    expect(none).toContain(
      "There are no nightly numbers for Bitcoin and Ethereum yet"
    )
    const some = read({ BTC: TONIGHT, ETH: TONIGHT }, { [BITCOIN]: 1 })
    expect(nightNews(some, [BITCOIN, ETHER], NOW)).toContain(
      "There are no nightly numbers for Ethereum yet"
    )
  })

  it("says how old they are once the next night is half a day late", () => {
    const day = (ago: number, now: number) =>
      nightNews(read({ BTC: TONIGHT - ago * DAY }, lessons), [BITCOIN], now)
    expect(day(1, NOW)).toBeNull()
    expect(day(1, TONIGHT + 13 * HOUR)).toBe(
      "The nightly numbers for Bitcoin are one night old: the newest are of 2026-12-27. The bot trades on with them. The web app's nights job makes new ones, and the bot's server does it when that job is hours late. Look at the web app's scheduled jobs."
    )
    expect(day(9, NOW)).toContain("are 9 nights old")
  })

  it("asks for the night alone where a ladder rule trades, and says no word about what is learned there", () => {
    const LADDER = "KXBTCD"
    const night = read({ BTC: TONIGHT }, {})
    expect(nightNews(night, [], NOW, [LADDER])).toBeNull()
    // Any other strategy waits there until the odds of the nights are learned from.
    expect(nightNews(night, [LADDER], NOW)).toContain(
      "There are no nightly numbers for Bitcoin yet"
    )
    expect(nightNews(read({}, {}), [], NOW, [LADDER])).toContain(
      "There are no nightly numbers for Bitcoin yet"
    )
    const learnedLongAgo = read({ BTC: TONIGHT }, { [LADDER]: 900 })
    expect(nightNews(learnedLongAgo, [], NOW, [LADDER])).toBeNull()
  })

  it("says once that a night is old, also when two series of the coin are traded", () => {
    const old = read({ BTC: TONIGHT - 9 * DAY }, lessons)
    const news = nightNews(old, [BITCOIN], NOW, ["KXBTCD"]) ?? ""
    expect(news.split("are 9 nights old")).toHaveLength(2)
  })

  it("says when no market with their odds comes to learn from", () => {
    const untaught = read({ BTC: TONIGHT }, { [BITCOIN]: 1 }, 2)
    expect(nightNews(untaught, [BITCOIN], NOW)).toContain(
      "No finished market has taught anything about KXBTC15M since"
    )
  })

  it("says when nobody learns from their odds any more", () => {
    const old = read({ BTC: TONIGHT }, { [BITCOIN]: 37 })
    expect(nightNews(old, [BITCOIN], NOW)).toContain(
      "Nothing new was learned about KXBTC15M since"
    )
  })
})
