/** The whole bot beside a process that learns in place of the web app. The process itself is `self-learning-process.test.ts`. */
import type { BookLevel, BotControl, MarketSpec, Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import type { SelfLearningOrder } from "@ktrader/live/jobs/self-learning"
import { readBotStatus } from "@ktrader/db"
import { leaveNightlyTrust, leaveNights } from "@ktrader/live/testing/nights"
import { describe, expect, it } from "vitest"

import type { FiveTimes } from "./order-times"
import {
  FIRST_WAIT_MS,
  GRACE_MS,
  KILL_MS,
  LATE_MS,
  TURN_MS,
} from "./self-learning"
import type { SelfLearningEnd } from "./self-learning-process"
import { EXIT } from "./start"
import type { BotClients } from "./start"
import { market, OPEN, OWNER, ruleWith } from "./testing/bench"
import { BITCOIN, ETHER, processWith, START } from "./testing/bot-process"
import type { Started } from "./testing/bot-process"
import { leaveLearning } from "./testing/learning"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WINDOW_MS = 15 * MINUTE

/** Starts processes that never end, and writes down what they are told. */
function hanging() {
  const orders: SelfLearningOrder[] = []
  const told: string[] = []
  return {
    orders,
    told,
    startSelfLearning: (order: SelfLearningOrder) => {
      orders.push(order)
      return {
        ended: new Promise<SelfLearningEnd>(() => undefined),
        end: () => void told.push("end"),
        kill: () => void told.push("kill"),
      }
    },
  }
}

/** The window of the stream, and after it one more for each quarter of an hour. */
const windowAt = (ts: number): MarketSpec => {
  const openTs = OPEN + Math.floor((ts - OPEN) / WINDOW_MS) * WINDOW_MS
  const nth = (openTs - OPEN) / WINDOW_MS + 1
  return market({
    ticker: `TEST-${nth}`,
    eventTicker: `TEST-${nth}`,
    seriesTicker: BITCOIN,
    openTs,
    closeTs: openTs + WINDOW_MS,
  })
}

/** Lets time pass with a new price of the window every two seconds, up and down. */
async function trade(bot: Started, ms: number): Promise<void> {
  await bot.settle()
  const until = bot.now() + ms
  let listed = ""
  while (bot.now() < until) {
    const ts = bot.now()
    const spec = windowAt(ts)
    const { ticker } = spec
    const bid = 4_800 + 100 * Math.round(5 * Math.sin(ts / 40_000))
    const [best, offer] = [bid, bid + 200].map((price) => ({
      price,
      qty: 100 * CONTRACT,
    })) as [BookLevel, BookLevel]
    const quote = {
      ...{ ticker, ts, last: null },
      ...{ bid: best.price, bidQty: best.qty },
      ...{ ask: offer.price, askQty: offer.qty },
    }
    for (const listener of [...bot.hub.listeners]) {
      if (listed !== ticker) listener({ type: "markets", markets: [spec] })
      listener({ type: "quotes", quotes: [quote] })
      listener({
        type: "book",
        book: { ticker, ts, bids: [best], asks: [offer] },
      })
    }
    listed = ticker
    await bot.wait(2 * SECOND)
  }
}

/** Lets time pass without a price. The bot reads what was learned all the same. */
async function wait(bot: Started, ms: number): Promise<void> {
  await bot.settle()
  for (const until = bot.now() + ms; bot.now() < until;) await bot.wait(MINUTE)
}

/** When every order was decided, saved, sent, and answered. */
const timesOf = (bot: Started): FiveTimes[] =>
  bot.lines.flatMap(({ times }) => times ?? [])

const oneRule = (rule: Rule): BotControl["plan"] => ({
  kind: "rule",
  rule,
  counted: false,
  checksum: null,
})

describe("a bot that learns in place of the web app", () => {
  it("trades at the same looks beside a process that hangs", async () => {
    const process = hanging()
    const { startSelfLearning } = process
    const [alone, beside] = [
      processWith({}),
      processWith({}, { startSelfLearning }),
    ]
    // Buys, sells half a minute later, and starts over a minute after that.
    const rule = ruleWith({ maxEntries: 50, cooldown: 60, exit: { after: 30 } })
    for (const bot of [alone, beside]) {
      await leaveLearning(bot.store, START - 2 * DAY)
      await bot.arm({ plan: oneRule(rule) })
      await trade(
        bot,
        FIRST_WAIT_MS + TURN_MS + GRACE_MS + KILL_MS + 2 * MINUTE
      )
    }
    expect(process.told).toEqual(["end", "kill"])
    const [order] = process.orders
    const since = timesOf(beside).filter(
      ({ sentTs }) => sentTs > (order?.now ?? Infinity)
    )
    expect(since.length).toBeGreaterThan(8)
    expect(timesOf(beside)).toEqual(timesOf(alone))
  })

  it("has only what it trades learned, and starts nothing while that is new", async () => {
    const { orders, startSelfLearning } = hanging()
    const bot = processWith({}, { startSelfLearning })
    const nightly = ruleWith({
      entry: {
        kind: "edge",
        minEdge: 5,
        odds: "blended",
        numbers: "nightly",
      },
    })
    await bot.arm({
      plan: {
        kind: "set",
        legs: [
          {
            id: "btc",
            rule: ruleWith(),
            markets: [{ series: BITCOIN, share: 1 }],
          },
          {
            id: "eth",
            rule: nightly,
            markets: [{ series: ETHER, share: 1 }],
          },
        ],
      },
      armedUntil: START + DAY,
    })
    const midnight = Math.floor(START / DAY) * DAY
    // Another coin's learning has been old for days. Nobody trades that.
    await leaveLearning(bot.store, START - 9 * DAY, undefined, "KXSOL15M")
    const learnAll = async (ts: number): Promise<void> => {
      await leaveLearning(bot.store, ts)
      await leaveNightlyTrust(bot.store, ETHER, ts)
      await leaveNights(bot.store, "ETH", [midnight])
    }
    for (let passed = 0; passed < 5 * HOUR; passed += WINDOW_MS) {
      await learnAll(START + passed)
      await wait(bot, WINDOW_MS)
    }
    expect(orders).toEqual([])
    await wait(bot, LATE_MS + WINDOW_MS)
    expect(orders).toMatchObject([
      { usual: [BITCOIN], nightly: [ETHER], nights: [] },
    ])
  })

  it("has only the nights made where a ladder rule trades", async () => {
    const { orders, startSelfLearning } = hanging()
    const bot = processWith({}, { startSelfLearning })
    await bot.arm({
      plan: {
        kind: "set",
        legs: [
          {
            id: "hour",
            rule: LADDER_ABOVE_98,
            markets: [{ series: "KXBTCD", share: 1 }],
          },
        ],
      },
      armedUntil: START + DAY,
    })
    // How far to trust any odds was learned long ago. This rule goes by its own alone.
    await leaveLearning(bot.store, START - 9 * DAY)
    const midnight = Math.floor(START / DAY) * DAY
    await leaveNights(bot.store, "BTC", [midnight - DAY])
    await wait(bot, FIRST_WAIT_MS + 5 * MINUTE)
    expect(orders).toMatchObject([{ usual: [], nightly: [], nights: ["BTC"] }])
  })

  it("learns until the web app's minute job is back, and says both", async () => {
    let starts = 0
    const stopped = START - 2 * DAY
    const bot = processWith(
      {},
      {
        startSelfLearning: ({ now }) => {
          starts++
          const moved = { usual: { [BITCOIN]: now }, nightly: {}, nights: {} }
          return {
            ended: leaveLearning(
              bot.store,
              now,
              undefined,
              BITCOIN,
              stopped
            ).then(() => ({
              report: {
                state: "up_to_date",
                problem: null,
                moved,
                daysRead: 0,
              },
              detail: "",
            })),
            end: () => undefined,
            kill: () => undefined,
          }
        },
      }
    )
    await leaveLearning(bot.store, stopped)
    await bot.arm({ armedUntil: START + DAY })
    await wait(bot, 6 * HOUR)
    expect(starts).toBe(2)
    const told = (): string[] =>
      bot.lines.flatMap(({ event, message }) =>
        event === "self_learning" ? [message] : []
      )
    expect(told()).toEqual([
      expect.stringMatching(/^The bot's server has learned in place of the/),
      expect.stringMatching(/^The bot's server has learned .* again: about/),
    ])
    for (let passed = 0; passed < 5 * HOUR; passed += WINDOW_MS) {
      await leaveLearning(bot.store, bot.now())
      await wait(bot, WINDOW_MS)
    }
    expect(starts).toBe(2)
    expect(told().slice(2)).toEqual([
      "The web app's scheduled jobs learn again what the bots trade by. The bot's server has stopped doing it.",
    ])
  })

  it("says in its status when memory ran out for the process, until one ends well", async () => {
    let hasMemory = false
    const startSelfLearning: BotClients["startSelfLearning"] = () => ({
      ended: Promise.resolve(
        hasMemory
          ? {
              report: {
                state: "up_to_date",
                problem: null,
                moved: { usual: {}, nightly: {}, nights: {} },
                daysRead: 0,
              },
              detail: "",
            }
          : {
              report: null,
              detail: "It ended with SIGKILL. ",
              isOutOfMemory: true,
            }
      ),
      end: () => undefined,
      kill: () => undefined,
    })
    const bot = processWith({}, { startSelfLearning })
    const status = () => readBotStatus(bot.store, OWNER)
    await leaveLearning(bot.store, START - 2 * DAY)
    await bot.arm({ armedUntil: START + DAY })
    await wait(bot, FIRST_WAIT_MS + 5 * MINUTE)
    const { learnerOutOfMemoryTs = 0 } = (await status()) ?? {}
    expect(learnerOutOfMemoryTs).toBeGreaterThan(START)
    expect(learnerOutOfMemoryTs).toBeLessThanOrEqual(bot.now())
    hasMemory = true
    await wait(bot, 20 * MINUTE)
    expect(await status()).not.toHaveProperty("learnerOutOfMemoryTs")
  })

  it("goes by Kalshi's time only", async () => {
    // By this computer's clock all of it is ten hours old.
    const { orders, startSelfLearning } = hanging()
    const bot = processWith(
      {},
      { startSelfLearning },
      { aheadMs: 10 * HOUR, isCompared: false }
    )
    await bot.arm({ armedUntil: START + DAY })
    await leaveLearning(bot.store, START)
    await wait(bot, HOUR)
    expect(orders).toEqual([])
    bot.compareClocks()
    await wait(bot, HOUR)
    expect(orders).toEqual([])
    await wait(bot, LATE_MS)
    expect(orders).toHaveLength(1)
    expect(orders[0]?.now).toBeGreaterThan(START + LATE_MS)
    expect(orders[0]?.now).toBeLessThanOrEqual(bot.now())
  })

  it("tells the process to end when the bot is told to stop, and does not wait for it", async () => {
    const { orders, told, startSelfLearning } = hanging()
    const bot = processWith({}, { startSelfLearning })
    await leaveLearning(bot.store, START - 2 * DAY)
    await bot.arm()
    // It takes up the run first, and reads what was learned a minute later.
    await wait(bot, FIRST_WAIT_MS + 5 * MINUTE)
    expect(orders).toHaveLength(1)
    bot.signals.emit("SIGTERM")
    expect(told).toEqual(["end"])
    await wait(bot, MINUTE)
    expect(bot.code).toBe(EXIT.done)
  })
})
