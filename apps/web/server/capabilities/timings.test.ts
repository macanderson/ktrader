/** How old the bot's numbers were at each decision: what an agent reads is what the bot wrote down. */
import type { SignalEntry, SignalLine } from "@ktrader/core"
import { signalCosts } from "@ktrader/core"
import {
  appendSignals,
  chainSignal,
  hourOfTurn,
  mergeTurns,
  NO_SIGNALS,
  turnHourOf,
  writeBotStatus,
} from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"

import { readDelays } from "../../app/api/bot/delays"
import { invoke } from "./invoke"
import { signalTiming } from "./timings"

const TICKER = "KXBTC15M-26DEC301800-00"
const TURN = NOW - 60_000
const DECISION = {
  ticker: TICKER,
  openTs: TURN - 60_000,
  closeTs: TURN + 840_000,
  turn: TURN,
  ts: TURN + 26,
  ageMs: 40,
  side: null,
  why: null,
  qty: null,
  limit: null,
  highest: null,
  needed: 100,
  sides: [],
  leg: "btc",
  refused: null,
  indexDelayMs: 980,
  minuteAgeMs: 59_000,
}

let tools: TestTools
beforeEach(async () => {
  tools = testTools()
  const { indexDelayMs: _, minuteAgeMs: __, ...unknown } = DECISION
  await writeBotStatus(
    tools.store,
    { ...OWNER, side: "paper" },
    {
      ...botStatus("paper"),
      turns: [DECISION, { ...unknown, ageMs: null, why: "missed" }],
      speed: {
        sinceTs: NOW - 3_600_000,
        day: { index: { count: 12, middleMs: 1_000, slowMs: 1_900 } },
      },
    }
  )
})

const status = async (input: object): Promise<Record<string, unknown>> => {
  const read = await invoke(
    "bot_status",
    { bot: "paper", ...input },
    { viewer: OWNER, tools, via: "app", conversation: "talk" }
  )
  if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
  return read.value.value as Record<string, unknown>
}

it("gives the age of the index at each decision, and null where nobody can tell", async () => {
  const { timings } = await status({ timings: true })
  expect(timings).toMatchObject({
    speed: {
      last24Hours: [
        {
          step: "Index behind the price",
          times: 12,
          middleMs: 1_000,
          slowestTenthMs: 1_900,
        },
      ],
    },
    decisions: [
      {
        strategy: "btc",
        ticker: TICKER,
        decidedAfterMs: 26,
        priceAgeMs: 40,
        indexBehindPriceMs: 980,
        indexAgeMs: 1_020,
        newestMinuteBehindIndexMs: 59_000,
      },
      { priceAgeMs: null, indexBehindPriceMs: null, indexAgeMs: null },
    ],
  })
})

it("leaves them out unless they are asked for", async () => {
  expect(await status({})).not.toHaveProperty("timings")
})

it("puts the age and the price seen beside a signal, also one that bought nothing", () => {
  const line: SignalLine = {
    kind: "signal",
    ts: NOW,
    runId: "r1",
    ticker: TICKER,
    closeTs: NOW + 60_000,
    side: "no",
    reason: "The odds beat the price",
    quote: { ts: NOW - 40, bid: 2_200, bidQty: 100, ask: 2_300, askQty: 100 },
    book: null,
    model: 0.2,
    blended: 0.2,
    index: 50_000,
    indexDelayMs: 980,
    order: {
      clientId: "r1-btc-1",
      book: "ask",
      price: 2_300,
      qty: 100,
      expiresTs: null,
    },
    refused: null,
  }
  const entry = { seq: 7, line, prev: "", hash: "" }
  expect(signalTiming(entry, signalCosts([entry])[0])).toEqual({
    clientId: "r1-btc-1",
    sawCents: 78,
    priceAgeMs: 40,
    indexBehindPriceMs: 980,
    newestMinuteBehindIndexMs: null,
  })
  const over: SignalLine = {
    kind: "order",
    ts: NOW,
    signal: 7,
    clientId: "r1-btc-1",
    status: "canceled",
    filledQty: 0,
    error: null,
  }
  expect(signalTiming({ ...entry, line: over })).toEqual({})
  const times = { indexTs: NOW - 1_100, indexHeardTs: NOW - 400, sentTs: NOW }
  expect(signalTiming({ ...entry, line: { ...over, times } })).toEqual({
    clientId: "r1-btc-1",
    indexToOrderMs: 1_100,
    ofThatTheBotMs: 400,
    orderToAnswerMs: null,
  })
})

describe("bot_delays", () => {
  const DAY = 86_400_000
  const PAPER = { ...OWNER, side: "paper" } as const

  /** The end of an order that left `daysAgo` days ago, `tickMs` after the second of its index. */
  const ended = (daysAgo: number, tickMs: number, n = 0): SignalLine => {
    const sentTs = NOW - daysAgo * DAY
    return {
      ...{ kind: "order", ts: sentTs + 90, signal: 1, clientId: `r1-a-${n}` },
      ...{ status: "filled", filledQty: 100, error: null },
      times: {
        ...{ indexTs: sentTs - tickMs, indexHeardTs: sentTs - 300 },
        ...{ sentTs, answeredTs: sentTs + 80 },
      },
    }
  }
  const leave = async (lines: readonly SignalLine[]): Promise<void> => {
    const entries: SignalEntry[] = []
    for (const line of lines)
      entries.push(chainSignal(entries.at(-1) ?? NO_SIGNALS, line))
    await appendSignals(tools.store, PAPER, entries)
    const { seq, hash } = entries.at(-1) ?? NO_SIGNALS
    await writeBotStatus(tools.store, PAPER, {
      ...botStatus("paper"),
      signals: { seq, hash },
    })
  }
  const delays = async (days: number): Promise<unknown> => {
    const read = await invoke(
      "bot_delays",
      { bot: "paper", days },
      { viewer: OWNER, tools, via: "app", conversation: "talk" }
    )
    if (!read.ok || read.value.kind !== "done") throw new Error("No answer.")
    return read.value.value
  }

  it("gives the middle and the slowest tenth of every day that was asked for", async () => {
    // More lines than are read at once, so that the oldest day is on another page.
    const many = Array.from({ length: 1_100 }, (_, n) => ended(1, 1_500, n))
    await leave([ended(9, 9_000), ended(2, 2_000), ...many, ended(0, 1_100)])
    const day = (orders: number, tickMs: number) => ({
      ordersTimed: orders,
      indexToOrder: { orders, middleMs: tickMs, slowestTenthMs: tickMs },
      ofThatTheBot: { orders, middleMs: 300, slowestTenthMs: 300 },
      orderToAnswer: { orders, middleMs: 80, slowestTenthMs: 80 },
    })
    const lately = [day(1, 1_100), day(1_100, 1_500), day(1, 2_000)]
    expect(await delays(7)).toMatchObject({
      days: lately,
      readToTheFirstDay: true,
    })
    expect(await delays(30)).toMatchObject({
      days: [...lately, day(1, 9_000)],
      readToTheFirstDay: true,
    })
  })

  it("counts days by the date, also on the days of 25 and of 23 hours", async () => {
    const at = (iso: string): SignalLine => {
      const sentTs = Date.parse(iso)
      return {
        ...{ kind: "order", ts: sentTs, signal: 1, clientId: `r1-${iso}` },
        ...{ status: "filled", filledQty: 100, error: null },
        times: { sentTs },
      }
    }
    const daysAt = async (iso: string): Promise<unknown> => {
      const paper = { ...tools, viewer: PAPER }
      const read = await readDelays(paper, 2, Date.parse(iso))
      return read.ok && read.value.days.map(({ day }) => day)
    }
    await leave([
      ...["2026-10-31T16:00:00Z", "2026-11-01T16:00:00Z"].map(at),
      ...["2027-03-13T17:00:00Z", "2027-03-14T17:00:00Z"].map(at),
      at("2027-03-15T04:10:00Z"),
    ])
    // Half past midnight after the short day.
    expect(await daysAt("2027-03-15T04:30:00Z")).toEqual([
      "2027-03-15",
      "2027-03-14",
    ])
    await leave(["2026-10-31T16:00:00Z", "2026-11-01T16:00:00Z"].map(at))
    // Half past eleven at night on the long day.
    expect(await daysAt("2026-11-02T04:30:00Z")).toEqual([
      "2026-11-01",
      "2026-10-31",
    ])
  })

  it("says how fast the bot follows the market now, and nothing for one that does not measure it", async () => {
    await leave([])
    expect(await delays(7)).toMatchObject({ engine: null })
    await writeBotStatus(tools.store, PAPER, {
      ...botStatus("paper"),
      engineSpeed: {
        ...{ sinceTs: NOW - 60_000, forMs: 60_000, events: 12_000, looks: 900 },
        ...{ joined: 11_100, capped: 3, threadBusy: 0.123, cpu: 1.5 },
        memory: 300 * 1_048_576,
        eventToDecision: { count: 900, middleMs: 1.234_5, slowMs: 20.4 },
        decisionToOrder: null,
      },
    })
    expect(await delays(7)).toMatchObject({
      engine: {
        ...{ seconds: 60, eventsASecond: 200, looksASecond: 15 },
        ...{ eventsJoinedIntoALaterLook: 11_100, buysHeldBackByTheCap: 3 },
        eventToDecision: { times: 900, middleMs: 1.23, slowestTenthMs: 20.4 },
        decisionToOrder: null,
        ...{ threadBusyPercent: 12.3, processorsOfTheProcess: 1.5 },
        memoryOfTheProcessMb: 300,
      },
    })
  })

  /** Saves prices that were timed `daysAgo`, each of which would have got a look after 15 ms. */
  const time = async (daysAgo: number, count: number): Promise<void> => {
    const hour = hourOfTurn(NOW - daysAgo * DAY)
    const frames = Array.from({ length: count }, (_, n) => ({
      ...{ ts: hour + n, lateMs: n % 2, waitMs: 15, clockGapMs: -2 },
    }))
    await turnHourOf(PAPER, hour).save(
      tools.store,
      mergeTurns({ runs: {} }, [], frames)
    )
  }
  /** The end of an order that took 30 ms from its look and 12 ms more to Kalshi. */
  const reached = (daysAgo: number, n: number): SignalLine => {
    const line = ended(daysAgo, 1_000, n)
    if (line.kind !== "order" || !line.times) throw new Error("No times.")
    const { sentTs } = line.times
    const more = { lookTs: sentTs - 30, exchangeTs: sentTs + 12 }
    return { ...line, times: { ...line.times, ...more } }
  }
  const many = (count: number, daysAgo = 1): SignalLine[] =>
    Array.from({ length: count }, (_, n) => reached(daysAgo, n))

  it("says how fast the bot would react to an exchange's price, with the parts and the limits", async () => {
    await time(1, 20)
    await leave(many(20))
    expect(await delays(7)).toMatchObject({
      reaction: {
        ...{ state: "measured", pricesTimed: 20, ordersTimed: 20 },
        ...{ middleMs: 57, slowestTenthMs: 58 },
        atLeast: { middleMs: 45, slowestTenthMs: 46 },
        atMost: { middleMs: 125, slowestTenthMs: 126 },
        parts: {
          threadBusy: { times: 20, middleMs: 0, slowestTenthMs: 1 },
          waitForLook: { times: 20, middleMs: 15, slowestTenthMs: 15 },
          lookToOrder: { times: 20, middleMs: 30, slowestTenthMs: 30 },
          orderToKalshi: { times: 20, middleMs: 12, slowestTenthMs: 12 },
        },
        ordersWithATimeThatCannotBe: 0,
        kalshiClockAheadOfServerMs: -2,
      },
    })
  })

  it("says not enough yet below 20 of either, and goes back seven days at most", async () => {
    const few = {
      reaction: { state: "not enough yet", pricesTimed: 20, ordersTimed: 19 },
    }
    await time(1, 20)
    await time(8, 20)
    await leave([...many(5, 8), ...many(19)])
    for (const days of [7, 30]) {
      const answer = await delays(days)
      expect(answer).toMatchObject(few)
      expect(answer).not.toHaveProperty("reaction.middleMs")
    }
  })

  it("counts no order of a bot from before that for the reaction time", async () => {
    await leave([ended(0, 1_000)])
    expect(await delays(1)).toMatchObject({
      reaction: {
        ...{ state: "not enough yet", ordersTimed: 0 },
        parts: { lookToOrder: null, orderToKalshi: null },
      },
    })
  })

  it("has no day for a bot whose orders name no times", async () => {
    const { times: _, ...untimed } = ended(0, 1_000) as Extract<
      SignalLine,
      { kind: "order" }
    >
    await leave([untimed])
    expect(await delays(7)).toMatchObject({ days: [], readToTheFirstDay: true })
  })
})
