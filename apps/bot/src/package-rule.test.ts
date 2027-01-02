/**
 * A strategy that goes by a package of contract types, in the trader and in the bot's whole
 * process. Whatever is wrong with the package, that strategy buys nothing and says why, and
 * every other strategy and bot does what it did before there were packages.
 */
import { createRegistry } from "@ktrader/contracts/registry"
import { contracts } from "@ktrader/contracts/sample"
import { SAMPLE_MODEL } from "@ktrader/contracts/sample/names"
import type { BotControl, Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { readBotStatus } from "@ktrader/db"
import { fakeCharts } from "@ktrader/live/testing/underlying-charts"
import { describe, expect, it, vi } from "vitest"

import { OrderTimes } from "./order-times"
import { packageModels } from "./package-models"
import type { PackageNews, PackageWire, SeenOdds } from "./package-odds"
import { bench, market, OWNER, ruleWith } from "./testing/bench"
import {
  BITCOIN,
  ETHER,
  processWith,
  settle,
  WAITS,
} from "./testing/bot-process"

const edge = { kind: "edge", minEdge: 5, odds: "blended" } as const
const usual = ruleWith({ entry: edge })
const packaged = ruleWith({
  entry: { ...edge, numbers: "package", modelVersion: SAMPLE_MODEL },
})

const A = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const B = market({ ticker: "ETH15-1", seriesTicker: "ETH15" })
const on = (series: string) => [{ series, share: 1 }]
const both: Partial<BotControl> = {
  plan: {
    kind: "set",
    legs: [
      { id: "package", rule: packaged, markets: on("BTC15") },
      { id: "usual", rule: usual, markets: on("ETH15") },
    ],
  },
}

const odds = (value: number | null, problem: string | null = null) =>
  ({
    ...{ model: value, blended: value, minuteTs: null, problem },
  }) satisfies SeenOdds

/** A trader whose engine puts YES at 10%, so the usual rule buys NO, and a package that a test sets. */
function desk(isThere = true) {
  const one = bench()
  const asked: string[] = []
  const lines: string[] = []
  let given: SeenOdds | "throws" = odds(0.9)
  const trader = one.trader("a", {
    series: { updown: "BTC15", above: "BTCHOUR" },
    ...(isThere && {
      packageOdds: ({ spec }, modelVersion) => {
        asked.push(`${spec.ticker} ${modelVersion}`)
        if (given === "throws") throw new Error("No wire")
        return given
      },
    }),
    log: (_level, message) => lines.push(message),
  })
  one.list(A, B)
  for (const { ticker } of [A, B]) {
    one.setOdds(ticker, 0.1)
    one.quote(ticker, 48, 50)
  }
  return {
    ...one,
    asked,
    lines,
    give(next: SeenOdds | "throws") {
      given = next
    },
    /** Contracts of YES on both markets. Minus means NO. */
    held: () =>
      [A, B].map(
        ({ ticker }) =>
          (trader.state?.account.positions[ticker]?.qty ?? 0) / CONTRACT
      ),
    waiting: () => openOrders(trader.state?.ledger ?? {}).length,
  }
}

describe("a strategy that goes by a package", () => {
  it("buys by the odds of the package and not by those of the engine", async () => {
    const one = desk()
    await one.arm(packaged)
    await one.run(5_000)
    expect(one.held()).toEqual([1, 0])
    expect(new Set(one.asked)).toEqual(new Set([`BTC15-1 ${SAMPLE_MODEL}`]))
    expect((await one.status())?.problem).toBeNull()
    // No trust of ours is behind those odds, and no night.
    const signal = (await one.signals()).find(
      ({ line }) => line.kind === "signal"
    )
    expect(signal?.line).toMatchObject({ model: 0.9, blended: 0.9 })
    expect(signal?.line).not.toHaveProperty("through")
    expect(signal?.line).not.toHaveProperty("nightTs")
  })

  it("buys nothing without odds and says why, and the other strategies of the run go on", async () => {
    const one = desk()
    one.give(odds(null, "The package is not installed here."))
    await one.arm(usual, both)
    await one.run(5_000)
    expect(one.held()).toEqual([0, -1])
    const said = one.lines.filter((line) => line.includes("not installed"))
    // Once an hour, and not at every look.
    expect(said).toEqual([
      "The odds of the package for BTC15: The package is not installed here.",
    ])
    // The bot as a whole can still buy.
    expect((await one.status())?.problem).toBeNull()
  })

  it("holds up no other strategy when asking itself fails", async () => {
    const one = desk()
    one.give("throws")
    await one.arm(usual, both)
    await one.run(5_000)
    expect(one.held()).toEqual([0, -1])
    expect(one.lines.join(" ")).toContain("cannot be asked for odds. No wire.")
  })

  it("says it in the status when nothing of the run has odds", async () => {
    const one = desk(false)
    await one.arm(packaged)
    await one.run(5_000)
    expect(one.held()).toEqual([0, 0])
    expect((await one.status())?.problem).toContain(
      "cannot ask a package of contract types for odds"
    )
  })

  it("waits at a turn for the odds of the minute that just ended, and does not go by those of the one before", async () => {
    const turns = { ...packaged, every: 60 }
    const minute = Math.floor((A.openTs + 120_000) / 60_000) * 60_000
    // YES looks cheap by the old minute, and NO by the new one. That one comes 2 seconds late.
    const one = desk()
    one.give(odds(null))
    await one.arm(turns)
    await one.run(minute - 1_000 - one.now)
    one.quote(A.ticker, 48, 50)
    one.give({ ...odds(0.9), minuteTs: minute - 60_000 })
    await one.run(2_500)
    expect(one.held()).toEqual([0, 0])
    one.give(odds(null))
    await one.run(500)
    one.give({ ...odds(0.1), minuteTs: minute })
    await one.run(2_000)
    expect(one.held()).toEqual([-1, 0])
  })

  it("still sells what it holds when the odds are gone, and takes back the bid that waits", async () => {
    const sells = { ...packaged, exit: { ...packaged.exit, target: 10 } }
    const one = desk()
    await one.arm(sells)
    await one.run(5_000)
    expect(one.held()).toEqual([1, 0])
    one.give(odds(null, "It failed."))
    one.quote(A.ticker, 75, 77)
    await one.run(5_000)
    expect(one.held()).toEqual([0, 0])

    const waits = desk()
    await waits.arm({ ...WAITS, entry: packaged.entry })
    await waits.run(5_000)
    expect(waits.waiting()).toBe(1)
    waits.give(odds(null))
    await waits.run(2_000)
    expect(waits.waiting()).toBe(0)
  })
})

it("nobody asks a package for a strategy of another kind, and the engine is asked as before", async () => {
  const night = ruleWith({ entry: { ...edge, numbers: "nightly" } })
  const seen: unknown[][] = []
  const one = bench()
  const trader = one.trader("a", {
    series: { updown: "BTC15", above: "BTCHOUR" },
    packageOdds: () => {
      throw new Error("Nobody should ask.")
    },
    engine: {
      view: (...asked) => {
        seen.push(asked.slice(2))
        return null
      },
    },
  })
  one.list(A)
  one.quote(A.ticker, 48, 50)
  await one.arm(usual)
  await one.run(5_000)
  expect(new Set(seen.map((asked) => JSON.stringify(asked)))).toEqual(
    new Set([JSON.stringify([undefined, undefined])])
  )
  seen.length = 0
  await one.arm(night)
  await one.run(5_000)
  expect(seen).toContainEqual(["nightly", undefined])
  expect(trader.status?.problem).toBeNull()
})

/** Pairs of currencies, whose live price no hub has. */
const EURO = "KXEURUSD15M"

/** Both ends of a wire in one thread: whoever posts is heard by the others. */
function wires() {
  const listeners = new Map<object, (news: PackageNews) => void>()
  const open = (): PackageWire => {
    const me = {}
    return {
      post: (news) => {
        for (const [who, hear] of listeners) if (who !== me) hear(news)
      },
      onNews: (listener) => listeners.set(me, listener),
    }
  }
  return open
}

describe("the bot's whole process", () => {
  /** Like the sample's contracts, which are Bitcoin's: the made-up stream has other names. */
  const sample = (fails: boolean) =>
    createRegistry([
      {
        ...contracts,
        strategies: [],
        contractTypes: contracts.contractTypes.map((type) => ({
          ...type,
          readTicker: (ticker: string) =>
            ticker.startsWith(ETHER) || ticker.startsWith(EURO)
              ? {
                  ...{ ticker, eventTicker: ticker },
                  ...{ closeTs: 0, kind: "updown" as const },
                }
              : null,
          createModel(...given: Parameters<typeof type.createModel>) {
            if (fails) throw new Error("Its state is missing")
            return type.createModel(...given)
          },
        })),
      },
    ])

  /** A process whose package answers, fails or never comes, or finds YES worth 90 cents whatever it knows. Counts who opened the way to it. */
  function processOf(kind: "works" | "fails" | "silent" | "rash") {
    const open = wires()
    const opened = { times: 0, asks: 0, charts: 0 }
    /** The prices of an underlying that is no coin, as the package heard them. */
    const heard: number[] = []
    const far = open()
    const models = packageModels(sample(kind === "fails"))
    far.onNews((news) => {
      if (news.kind === "ask" || news.kind === "heard")
        for (const { coin, tick } of news.index)
          if (coin === "EURUSD") heard.push(tick.ts)
      if (news.kind !== "ask") return
      opened.asks++
      if (kind === "silent") return
      const { from: to, now, minuteTs, spec } = news
      const rash = { modelVersion: SAMPLE_MODEL, model: 0.9, blended: 0.9 }
      const says = kind === "rash" ? rash : models.answer(news)
      far.post({
        ...{ kind: "answer", to, now, minuteTs },
        ...{ ticker: spec.ticker, says },
      })
    })
    const chart = { isAway: false }
    const charts = fakeCharts({ now: () => bot.now(), since: 0 })
    const bot = processWith(
      {},
      {
        packageWire: () => {
          opened.times++
          return open()
        },
        underlyingCharts: {
          read: (...given) => {
            opened.charts++
            return chart.isAway
              ? Promise.reject(new Error("Kalshi does not answer."))
              : charts.rest.read(...given)
          },
        },
      }
    )
    return { bot, opened, heard, chart }
  }
  const model = {
    ...packaged,
    entry: { ...packaged.entry, odds: "model" },
  } as Rule
  const set: BotControl["plan"] = {
    kind: "set",
    legs: [
      { id: "package", rule: model, markets: on(ETHER) },
      { id: "waits", rule: WAITS, markets: on(BITCOIN) },
    ],
  }

  it("opens no way to a package while no strategy goes by one", async () => {
    const { bot, opened } = processOf("works")
    await bot.arm()
    await bot.run(5_000)
    expect(opened).toEqual({ times: 0, asks: 0, charts: 0 })
    expect(Object.keys((await bot.state())?.ledger ?? {})).not.toEqual([])
  })

  it("buys by the odds of the package", async () => {
    const { bot, opened } = processOf("works")
    // Above the strike with minutes to go: YES at 50 cents is cheap.
    bot.index.price = 3_010
    await bot.arm({ plan: set })
    await bot.run(5_000)
    expect(opened.times).toBe(1)
    // Its contracts are about a coin, which the stream has anyway.
    expect(opened.charts).toBe(0)
    const state = await bot.state()
    expect(state?.account.positions[`${ETHER}-1`]?.qty).toBeGreaterThan(0)
  })

  const onEuro: BotControl["plan"] = {
    kind: "set",
    legs: [{ id: "package", rule: model, markets: on(EURO) }],
  }
  const boughtOf = async ({ state }: ReturnType<typeof processWith>) =>
    (await state())?.account.positions[`${EURO}-1`]?.qty ?? 0
  const problem =
    "There is no new price of Euro. The bot opens nothing on Euro's contracts until one arrives."

  it("buys on an underlying that is no coin once its live price has come, by the odds that rest on it", async () => {
    const { bot, opened, heard } = processOf("works")
    await bot.arm({ plan: onEuro })
    await bot.run(5_000)
    expect(heard.length).toBeGreaterThan(45 * 60)
    expect(opened.asks).toBeGreaterThan(0)
    // The rate of the chart is above the strike, so YES at 50 cents is cheap.
    expect(await boughtOf(bot)).toBeGreaterThan(0)
    expect((await readBotStatus(bot.store, OWNER))?.problem).toBeNull()
  })

  it("buys nothing on an underlying whose live price never comes, whatever the package says", async () => {
    const { bot, opened, chart } = processOf("rash")
    chart.isAway = true
    await bot.arm({ plan: onEuro })
    await bot.run(3 * 60_000)
    expect(opened.asks).toBeGreaterThan(0)
    expect(opened.charts).toBeGreaterThan(1)
    expect(await boughtOf(bot)).toBe(0)
    expect(bot.lines.map(({ message }) => message).join(" ")).toContain(problem)
  })

  it("buys nothing on an old price of an underlying, and again on the next new one", async () => {
    const { bot, chart } = processOf("rash")
    Object.assign(bot.shown, { bid: 9_300, ask: 9_500 })
    await bot.arm({ plan: onEuro })
    await bot.run(5_000)
    chart.isAway = true
    // The newest price is that of the start until the price of the minute after is late.
    await bot.run(65_000)
    Object.assign(bot.shown, { bid: 4_800, ask: 5_000 })
    await bot.run(30_000)
    expect(await boughtOf(bot)).toBe(0)
    chart.isAway = false
    await bot.run(60_000)
    expect(await boughtOf(bot)).toBeGreaterThan(0)
  })

  it("hands a package every second of an underlying that is no coin, once and in order", async () => {
    const noted = vi.spyOn(OrderTimes.prototype, "hear")
    const { bot, opened, heard } = processOf("works")
    await bot.arm({ plan: onEuro })
    await bot.run(3 * 60_000)
    const [first] = heard
    expect(heard.length).toBeGreaterThan(45 * 60)
    expect(heard).toEqual(heard.map((_, i) => first! + i * 1_000))
    // What the chart has of the time before at the start, and then once a minute, whoever asks how often.
    expect(opened.charts).toBeLessThanOrEqual(5)
    // No order says which of them it went by, and a whole hour of them would hold up the thread that trades.
    const names = noted.mock.calls.map(([event]) =>
      event.type === "index" ? event.coin : undefined
    )
    noted.mockRestore()
    expect(names.length).toBeGreaterThan(0)
    expect(names).not.toContain("EURUSD")
  })

  it.each([
    ["fails", "The model of the package failed: Its state is missing."],
    ["silent", "The package does not answer in time."],
  ] as const)(
    "goes on with everything else when the package %s",
    async (kind, words) => {
      const { bot } = processOf(kind)
      await bot.arm({ plan: set })
      await bot.run(15_000)
      await settle()
      const state = await bot.state()
      expect(state?.account.positions[`${ETHER}-1`]?.qty ?? 0).toBe(0)
      expect(openOrders(state?.ledger ?? {})).toMatchObject([
        { ticker: "TEST-1", status: "resting" },
      ])
      expect(bot.code).toBeNull()
      expect(bot.lines.map(({ message }) => message).join(" ")).toContain(words)
      expect(await readBotStatus(bot.store, OWNER)).toMatchObject({
        ...{ state: "running", problem: null },
      })
    }
  )
})
