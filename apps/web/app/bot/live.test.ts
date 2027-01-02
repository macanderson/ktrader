import {
  type BotControl,
  type BotPlan,
  type BotStatus,
  type BotStatusDetails,
  type BotTurn,
  DEFAULT_LIMITS,
  defaultPlan,
  type Order,
  planFor,
  type Quote,
  type SignalLine,
} from "@ktrader/core"
import { market } from "@ktrader/core/flow/testing"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { readingNow } from "@ktrader/core/sim/turn-reading"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { upDownOf } from "@ktrader/kalshi/coins"
import { currentWindow } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import type { BotHistory, BotReading } from "./api"
import { buysNow, createBuyWatch, livePartsOf, liveView, NO_PART } from "./live"
import type { LiveView } from "./live"
import {
  botWords,
  buyNews,
  comparedWords,
  contractWords,
  goalWords,
  liveWords,
  minuteWords,
  nextWords,
  noCallWords,
  partWords,
} from "./live-words"
import { readingOf } from "./reading"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** 2:22:30 PM in New York. The contract runs from 2:15 to 2:30. */
const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)
const need = (series: string) => {
  const found = upDownOf(series)
  if (found === null) throw new Error("This series is followed.")
  return found
}
const listed = currentWindow(NOW)
if (listed === null) throw new Error("A contract trades at this time.")
const { ticker: TICKER, openTs: OPEN, closeTs: CLOSE } = listed
/** The prices below are in the middle, where the rule of every minute buys and the favorites do not. */
const rule = EVERY_MINUTE
const spec = market({ ticker: TICKER, openTs: OPEN, closeTs: CLOSE })
const ZEROS = "0".repeat(64)

/** What the rule makes of these prices, by the bot's own code. */
const seen = (ts: number, bid: number, ask: number, chance: number | null) =>
  readingNow(rule, {
    ts,
    spec,
    bid,
    ask,
    bidQty: 10_000,
    askQty: 10_000,
    quoteAgeMs: 0,
    model: chance,
    blended: chance,
    lastWindowSd: null,
    newsWindow: false,
    past: { mid: () => null, index: () => null, bigNet: () => null },
  })

/** The bot's turn `n` minutes after the open. */
const turnAt = (
  n: number,
  chance: number,
  refused: string | null = null
): BotTurn => ({
  ...seen(OPEN + n * MINUTE + SECOND, 5_300, 5_500, chance),
  turn: OPEN + n * MINUTE,
  qty: 10_000,
  refused,
})

const quote = (ts: number, bid: number, ask: number): Quote => ({
  ticker: TICKER,
  ts,
  bid,
  bidQty: 10_000,
  ask,
  askQty: 10_000,
  last: null,
})

function readingWith(
  status: Partial<BotStatus & BotStatusDetails> | null = {},
  control: Partial<BotControl> = {}
): BotReading {
  return readingOf({
    sample: null,
    now: NOW,
    storage: "blob",
    commit: null,
    control: {
      revision: 1,
      updatedTs: 0,
      enabled: true,
      mode: "paper",
      plan: planFor(rule),
      limits: DEFAULT_LIMITS,
      money: null,
      armedTs: OPEN,
      armedUntil: NOW + 60 * MINUTE,
      flattenOnStop: false,
      clearedOrders: [],
      ...control,
    },
    controlProblem: null,
    status: status && {
      runId: "run-1",
      heartbeatTs: NOW - 3 * SECOND,
      revision: 1,
      mode: "paper",
      state: "running",
      stopReason: null,
      note: "",
      limits: DEFAULT_LIMITS,
      cash: 1_000_000_000,
      atRisk: 0,
      pnlToday: 0,
      pnlTotal: 0,
      feesTotal: 0,
      drawdown: 0,
      openOrders: [],
      positions: [],
      armedUntil: NOW + 60 * MINUTE,
      rule: null,
      shift: { holder: "s", startedTs: OPEN, endsTs: null, leaseUntil: NOW },
      signals: { seq: 0, hash: ZEROS },
      problem: null,
      turns: [],
      ...status,
    },
    statusUnreachable: false,
  })
}

const historyWith = (
  lines: SignalLine[],
  own: BotHistory["own"] = null
): BotHistory => ({
  now: NOW,
  check: null,
  log: {
    state: "ready",
    entries: lines
      .map((line, i) => ({ seq: i + 1, prev: ZEROS, hash: ZEROS, line }))
      .reverse(),
    costs: [],
  },
  orders: { state: "no_database" },
  record: { state: "no_database" },
  commands: { state: "ready", entries: [] },
  own,
  books: null,
})

const BOUGHT_DOWN: SignalLine[] = [
  {
    kind: "signal",
    ts: OPEN + 2 * MINUTE + 700,
    runId: "run-1",
    ticker: TICKER,
    closeTs: CLOSE,
    side: "no",
    reason: "",
    quote: { ts: OPEN, bid: 6_300, bidQty: 1, ask: 6_500, askQty: 1 },
    book: null,
    model: 0.58,
    blended: 0.598,
    index: null,
    order: {
      clientId: "a",
      book: "ask",
      price: 6_300,
      qty: 1_000,
      expiresTs: null,
    },
    refused: null,
  },
  {
    kind: "fill",
    ts: OPEN + 2 * MINUTE + 900,
    signal: 1,
    clientId: "a",
    price: 6_300,
    qty: 1_000,
    fee: 170_000,
    maker: false,
    fillTs: OPEN + 2 * MINUTE + 900,
  },
]

/** The one that the page shows first. */
const firstPart = (reading: BotReading) => livePartsOf(reading)[0] ?? NO_PART

const viewWith = (parts: Partial<Parameters<typeof liveView>[0]> = {}) =>
  liveView({
    reading: readingWith(),
    part: firstPart(parts.reading ?? readingWith()),
    history: null,
    current: null,
    call: null,
    now: NOW,
    clock: NOW,
    ...parts,
  })

describe("the call on the contract that trades now", () => {
  it("says to buy while the rule buys at a fresh price", () => {
    const view = viewWith({ call: seen(NOW, 5_300, 5_500, 0.63) })
    expect(view.call).toEqual({ kind: "buy", side: "yes", price: 5_500 })
    expect(view.nextTs).toBe(OPEN + 8 * MINUTE)
    expect(liveWords(view)).toMatch(/^The rule buys at the price of this/)
    expect(nextWords(view, NOW)).toBe(
      "The bot decides next at 2:23 PM, in 00:30."
    )
    expect(botWords(view)).toBe("The bot has not decided on this contract yet.")
  })

  it("does not say to buy at a price that is old or has stopped", () => {
    const call = seen(NOW, 5_300, 5_500, 0.63)
    for (const parts of [
      { call: { ...call, ageMs: 2_001 } },
      { call: { ...call, ageMs: null } },
      { call, clock: NOW + 6 * SECOND },
    ]) {
      const view = viewWith(parts)
      expect(view.call).toEqual({ kind: "none", isOver: false })
      expect(liveWords(view)).toBe(
        "The newest price is too old for this page to judge."
      )
    }
  })

  it("says why the rule would not buy", () => {
    const view = viewWith({ call: seen(NOW, 5_300, 5_500, 0.54) })
    expect(view.call).toEqual({ kind: "none", isOver: false })
    expect(liveWords(view)).toBe(
      "Right now the rule would not buy: neither side is cheap enough."
    )
  })

  it("never mixes in prices of another contract, as practice prices are", () => {
    const other = { ...seen(NOW, 5_300, 5_500, 0.63), ticker: "OTHER" }
    const view = viewWith({
      call: other,
      current: {
        spec: { ...spec, ticker: "OTHER" },
        quote: { ...quote(NOW, 5_300, 5_500), ticker: "OTHER" },
      },
    })
    expect(view.live).toBeNull()
    expect(view.target).toBeNull()
    expect(view.call.kind).toBe("none")
  })

  it("says that a strategy on nightly numbers has no odds while the page has no night", () => {
    // Such a reading comes from the worker while `nightTs` is null (`onNight`).
    const view = viewWith({ call: seen(NOW, 5_300, 5_500, null) })
    expect(view.call.kind).not.toBe("buy")
    expect(liveWords(view)).toBe(
      "Right now the rule would not buy: there are no odds or no price."
    )
  })

  it("keeps the bot's own buy up once the price has gone", () => {
    const turns = [turnAt(1, 0.54), turnAt(2, 0.63), turnAt(3, 0.54)]
    const view = viewWith({
      reading: readingWith({ turns }),
      call: seen(NOW, 6_000, 6_200, 0.6),
    })
    expect(view.call).toMatchObject({ kind: "called", side: "yes" })
    expect(botWords(view)).toMatch(
      /^At 2:17 PM the bot called UP: buy 100 at 55¢ or better\.$/
    )
    expect(view.last?.outcome).toBe("passed")
  })

  it("reads the buy of an older bot from the log, with what was filled", () => {
    const reading = readingWith({ turns: undefined })
    const view = viewWith({ reading, history: historyWith(BOUGHT_DOWN) })
    expect(view.tellsTurns).toBe(false)
    expect(view.call).toMatchObject({ kind: "called", side: "no" })
    expect(botWords(view)).toBe(
      "At 2:17 PM the bot called DOWN: buy 10 at 37¢ or better. 10 filled at 37¢."
    )
  })

  it("says that the time for a call is over in the last two minutes", () => {
    const now = CLOSE - 90 * SECOND
    const reading = readingWith({ heartbeatTs: now - SECOND })
    const view = viewWith({ reading, now, clock: now })
    expect(view.call).toEqual({ kind: "none", isOver: true })
    expect(view.nextTs).toBeNull()
    expect(nextWords(view, now)).toBe(
      "The bot makes no more decisions on this contract."
    )
  })

  it("does not promise a decision of a bot that is off or silent", () => {
    for (const reading of [
      readingWith({ state: "off" }),
      readingWith({ heartbeatTs: NOW - 10 * MINUTE }),
      readingWith(null),
    ]) {
      const view = viewWith({ reading })
      expect(view.isDeciding).toBe(false)
      expect(view.nextTs).toBeNull()
      expect(botWords(view)).toBe(
        "The bot is not running, so it makes no call on this contract."
      )
    }
  })

  it("says when the run under way trades another strategy than the one assigned", () => {
    const [first, second] = STRATEGY_VERSIONS
    if (!first || !second) throw new Error("There are two versions or more.")
    const plan = planFor(first.rule)
    const isOther = (strategy: string) =>
      viewWith({ reading: readingWith({ strategy }, { plan }) }).isOtherRule
    expect(isOther(first.hash)).toBe(false)
    expect(isOther(second.hash)).toBe(true)
  })
})

describe("every decision on the contract", () => {
  it("has a place for each of the thirteen, in the order of time", () => {
    const now = OPEN + 5 * MINUTE + 4 * SECOND
    const turns = [
      turnAt(1, 0.54),
      turnAt(2, 0.63),
      turnAt(3, 0.63, "Too much is at risk."),
    ]
    const reading = readingWith({ turns, heartbeatTs: now - SECOND })
    const view = viewWith({ reading, now, clock: now })
    expect(view.cells).toHaveLength(13)
    expect(view.cells.slice(0, 6).map(({ state }) => state)).toEqual([
      "passed",
      "bought",
      "held_back",
      "unknown",
      "deciding",
      "ahead",
    ])
    expect(view.cells[0]?.minutesLeft).toBe(14)
    expect(view.cells.at(-1)?.minutesLeft).toBe(2)
  })
})

describe("what is held and what waits", () => {
  const position = {
    ticker: TICKER,
    qty: -1_000,
    cost: 3_700_000,
    realized: 0,
    fees: 170_000,
  }
  const waiting: Order = {
    clientId: "b",
    orderId: "b",
    ticker: TICKER,
    book: "bid",
    price: 5_500,
    qty: 1_000,
    tif: "gtc",
    postOnly: true,
    reduceOnly: false,
    expiresTs: null,
    reason: "",
    status: "resting",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
    createdTs: NOW,
    updatedTs: NOW,
    error: null,
  }

  it("says what a position is worth by the price of the moment", () => {
    const reading = readingWith({ positions: [position] })
    const current = { spec, quote: quote(NOW, 5_300, 5_500) }
    const [held] = viewWith({ reading, current }).holdings
    expect(held).toMatchObject({ kind: "updown", isOver: false })
    // DOWN sells for what UP is offered below a dollar: 45 cents.
    expect(held?.worth).toMatchObject({ side: "no", entry: 3_700, exit: 4_500 })
    expect(held?.worth.ifSold).toBeGreaterThan(0)
    // The prices that it went by come with it, for the table of both sides.
    expect(held?.quote).toEqual({ bid: 5_300, ask: 5_500 })
    expect(held && goalWords(held)).toBe(
      "Pays $1 a contract if Bitcoin ends below $50,000.00."
    )
  })

  it("says a target with the decimals of its own market", () => {
    const reading = readingWith({ positions: [position] })
    // A coin that costs little settles on four decimals, and its market says so.
    const cheap = { ...spec, floorStrike: 2.1234, decimals: 4 }
    const view = viewWith({
      reading,
      current: { spec: cheap, quote: quote(NOW, 5_300, 5_500) },
    })
    expect(view).toMatchObject({ target: 2.1234, decimals: 4 })
    const [held] = view.holdings
    expect(held).toMatchObject({ target: 2.1234, decimals: 4 })
    expect(held && goalWords(held)).toContain("ends below $2.1234.")
    // Two decimals would say another level than the one that decides.
    expect(held && goalWords({ ...held, decimals: undefined })).toContain(
      "ends below $2.12."
    )
    // A target is a price that was read, so nothing is added to one that ends in 99.
    expect(
      held && goalWords({ ...held, target: 1.9899, decimals: 4 })
    ).toContain("ends below $1.9899.")
  })

  it("names no price for selling when the newest one is old", () => {
    const reading = readingWith({ positions: [position] })
    const current = { spec, quote: quote(NOW - 11 * SECOND, 5_300, 5_500) }
    const [held] = viewWith({ reading, current }).holdings
    expect(held?.worth).toMatchObject({ exit: null, ifSold: null })
    expect(held?.quote).toBeNull()
  })

  it("puts the open contract before one that waits for its result", () => {
    const closed = currentWindow(NOW - 15 * MINUTE)
    const reading = readingWith({
      positions: [{ ...position, ticker: closed?.ticker ?? "" }, position],
    })
    const { holdings } = viewWith({ reading })
    expect(holdings.map(({ isOver }) => isOver)).toEqual([false, true])
  })

  it("shows the bot's own contracts, without those that a person bought by hand", () => {
    const own = { ...position, qty: position.qty / 2, cost: position.cost / 2 }
    const both = readingWith({ positions: [position], ownPositions: [own] })
    expect(viewWith({ reading: both }).holdings).toMatchObject([
      { worth: { qty: Math.abs(own.qty), entry: 3_700 } },
    ])
    const byHand = readingWith({ positions: [position], ownPositions: [] })
    expect(viewWith({ reading: byHand }).holdings).toEqual([])
  })

  it("tells an order that closes from one that opens", () => {
    const openOrders = [waiting]
    const closes = readingWith({ positions: [position], openOrders })
    expect(viewWith({ reading: closes }).waiting).toMatchObject([
      { verb: "Sell", side: "no", price: 4_500 },
    ])
    const opens = readingWith({ openOrders })
    expect(viewWith({ reading: opens }).waiting).toMatchObject([
      { verb: "Buy", side: "yes", price: 5_500 },
    ])
  })

  it("finds the owner's own price for the side that the bot bought", () => {
    const mine = { ticker: TICKER, side: "no" as const, price: 3_850, ts: NOW }
    const history = historyWith(BOUGHT_DOWN, {
      state: "ready",
      trades: [{ ...mine, side: "yes" }, mine],
    })
    const { own } = viewWith({ history })
    expect(own).toEqual(mine)
    expect(comparedWords(mine, { side: "no", price: 3_700 })).toBe(
      "1.5¢ more than the bot"
    )
    expect(comparedWords(mine, { side: "no", price: 3_855 })).toBe(
      "the same as the bot"
    )
    expect(comparedWords(mine, { side: "both", price: 3_700 })).toBeNull()
  })
})

describe("the alert of a buy", () => {
  it("hears of a buy that the history on the page is narrowed away from, also from a bot that tells no turns", () => {
    const whole = historyWith(BOUGHT_DOWN)
    if (whole.log.state !== "ready") throw new Error("The log was read.")
    const narrowed: BotHistory = {
      ...whole,
      log: { ...whole.log, entries: [], orderLines: whole.log.entries },
    }
    const reading = readingWith({ turns: undefined })
    expect(buysNow(reading, whole, NOW)).toHaveLength(1)
    expect(buysNow(reading, narrowed, NOW)).toEqual(
      buysNow(reading, whole, NOW)
    )
  })
})

/** An open page of a bot with this plan: which strategies it alerts to when the bot tells these turns. */
function alertsOf(plan: BotPlan) {
  const newBuys = createBuyWatch()
  newBuys([], NOW)
  return (turns: BotTurn[]) =>
    newBuys(buysNow(readingWith({ turns }, { plan }), null, NOW), NOW).map(
      (buy) => buyNews(buy)?.leg
    )
}

describe("a bot that trades several strategies", () => {
  const ETHER = currentWindow(NOW, need("KXETH15M"))
  if (ETHER === null) throw new Error("A contract trades at this time.")
  const plan: BotPlan = {
    kind: "set",
    legs: [
      { id: "btc", rule, markets: [{ series: "KXBTC15M", share: 1 }] },
      { id: "btc2", rule, markets: [{ series: "KXBTC15M", share: 0.5 }] },
      { id: "eth", rule, markets: [{ series: "KXETH15M", share: 0.25 }] },
    ],
  }
  const reading = readingWith(
    {
      turns: [
        { ...turnAt(5, 0.63), leg: "btc" },
        { ...turnAt(5, 0.54), leg: "btc2" },
        { ...turnAt(6, 0.54), leg: "btc" },
        { ...turnAt(6, 0.63), leg: "eth", ticker: ETHER.ticker },
        { ...turnAt(7, 0.54), leg: "eth", ticker: ETHER.ticker },
      ],
    },
    { plan }
  )
  const shown = (leg: string) => {
    const part = livePartsOf(reading).find((one) => one.leg === leg)
    if (part === undefined) throw new Error("The plan has this strategy.")
    return viewWith({ reading, part })
  }

  it("stands beside a plan without a strategy, which nothing writes", () => {
    const empty = readingWith({}, { plan: { kind: "set", legs: [] } })
    expect(livePartsOf(empty)).toEqual([])
    expect(viewWith({ reading: empty })).toMatchObject({
      part: NO_PART,
      parts: [],
      calls: [],
      window: { market: TICKER },
    })
  })

  it("shows no contract for a series that nobody here knows, and not Bitcoin's", () => {
    const strange = readingWith(
      {},
      {
        plan: {
          kind: "set",
          legs: [
            { id: "oil", rule, markets: [{ series: "KXOIL15M", share: 1 }] },
          ],
        },
      }
    )
    const [part] = livePartsOf(strange)
    const view = viewWith({ reading: strange, part })
    expect(view).toMatchObject({
      window: null,
      pause: null,
      readsPrices: false,
      cells: [],
    })
    expect(botWords(view)).toBe("ktrader does not know these contracts.")
  })

  it("tells a price that is closed from Kalshi's weekly maintenance", () => {
    // Thursday, 4 AM in New York.
    const night = viewWith({ now: Date.parse("2026-12-10T09:00:00Z") })
    expect(night).toMatchObject({ window: null, pause: { why: "maintenance" } })
    expect(botWords(night)).toBe("Kalshi is closed for its weekly maintenance.")

    const closed: LiveView = {
      ...night,
      part: { ...night.part, series: "KXETH15M" },
      pause: { why: "closed", until: 0 },
    }
    expect(botWords(closed)).toBe("Ethereum is closed now.")
  })

  it("says what each of them did on its own contract", () => {
    const { parts, calls } = shown("btc")
    expect(
      parts.map(({ part, ...did }) => [part.leg, part.series, partWords(did)])
    ).toEqual([
      ["btc", "KXBTC15M", "bought at 2:20 PM for 55¢"],
      ["btc2", "KXBTC15M", "No buy at 2:20 PM"],
      ["eth", "KXETH15M", "bought at 2:21 PM for 55¢"],
    ])
    // The newest buy first, whichever strategy is shown.
    expect(calls.map(({ ticker }) => ticker)).toEqual([ETHER.ticker, TICKER])
    expect(shown("btc2").calls).toEqual(calls)
  })

  it("shows the decisions of one strategy and not of its neighbor on the same contract", () => {
    const outcomes = (leg: string) =>
      shown(leg)
        .cells.filter(({ decision }) => decision !== null)
        .map(({ minutesLeft, state }) => [minutesLeft, state])
    expect(outcomes("btc")).toEqual([
      [10, "bought"],
      [9, "passed"],
    ])
    expect(outcomes("btc2")).toEqual([[10, "passed"]])
    expect(outcomes("eth")).toEqual([
      [9, "bought"],
      [8, "passed"],
    ])
  })

  it("shows what the bot saw where this browser reads no prices", () => {
    const view = shown("eth")
    expect(view.window?.market).toBe(ETHER.ticker)
    expect(view.readsPrices).toBe(false)
    expect(view.live).toBeNull()
    expect(view.told?.turn).toBe(OPEN + 7 * MINUTE)
    expect(liveWords(view)).toMatch(/^This page reads live prices of Bitcoin/)
    expect(shown("btc").readsPrices).toBe(true)
  })

  it("tells of the buys of every strategy", () => {
    expect(
      buysNow(reading, null, NOW).map(({ leg, ticker }) => [leg, ticker])
    ).toEqual([
      ["btc", TICKER],
      ["eth", ETHER.ticker],
    ])
  })

  it("alerts to each of two strategies that buy one contract in the same minute", () => {
    const [mine, neighbor] = ["btc", "btc2"].map((leg) => ({
      ...turnAt(7, 0.63),
      leg,
    }))
    if (!mine || !neighbor) throw new Error("There are two.")
    const alerts = alertsOf(plan)
    expect(alerts([mine])).toEqual(["btc"])
    expect(alerts([mine, neighbor])).toEqual(["btc2"])
    expect(alerts([mine, neighbor])).toEqual([])
    expect(alertsOf(plan)([mine, neighbor])).toEqual(["btc", "btc2"])
  })

  it("alerts once to a buy that names no strategy, under a plan that has two on the contract", () => {
    // The run under way began with one rule, and the owner has chosen a set since.
    const alerts = alertsOf(plan)
    expect(alerts([turnAt(7, 0.63)])).toEqual([null])
    expect(alerts([turnAt(7, 0.63)])).toEqual([])
  })

  it("alerts once to each buy of a set that one rule has just replaced", () => {
    // The run of the set goes on for a moment, and the plan names no strategy any more.
    const [mine, neighbor] = ["btc", "btc2"].map((leg) => ({
      ...turnAt(7, 0.63),
      leg,
    }))
    if (!mine || !neighbor) throw new Error("There are two.")
    const alerts = alertsOf(defaultPlan())
    expect(alerts([mine])).toEqual(["btc"])
    expect(alerts([mine, neighbor])).toEqual(["btc2"])
    expect(alerts([mine, neighbor])).toEqual([])
  })
})

describe("a bot that trades whole hours", () => {
  /** 3 PM in New York. The rule looks from 2:46 on. */
  const HOUR = Date.UTC(2026, 11, 28, 20)
  const QUARTER = HOUR - 15 * MINUTE
  const EVENT = "KXBTCD-26DEC2815"
  const levelAt = (floor: number) => `${EVENT}-T${floor}`

  /** The look `n` minutes into the last quarter, when this level was the best one. Its YES costs 99 cents. */
  const lookAt = (
    n: number,
    floor: number,
    chance: number,
    more: Partial<BotTurn> = {}
  ): BotTurn => {
    const turn = QUARTER + n * MINUTE
    const strike = market({
      ticker: levelAt(floor),
      kind: "above",
      floorStrike: floor,
      openTs: HOUR - 60 * MINUTE,
      closeTs: HOUR,
    })
    const reading = readingNow(LADDER_ABOVE_98, {
      ts: turn + SECOND,
      spec: strike,
      ...{ bid: 9_800, ask: 9_900, bidQty: 10_000, askQty: 10_000 },
      ...{ quoteAgeMs: 0, model: chance, blended: chance },
      ...{ lastWindowSd: null, newsWindow: false },
      past: { mid: () => null, index: () => null, bigNet: () => null },
    })
    return { ...reading, turn, qty: 2_500, refused: null, ...more }
  }
  const plan: BotPlan = {
    kind: "set",
    legs: [
      { id: "btc", rule, markets: [{ series: "KXBTC15M", share: 1 }] },
      {
        id: "hour",
        rule: LADDER_ABOVE_98,
        markets: [{ series: "KXBTCD", share: 0.25, grows: true }],
      },
    ],
  }
  /** The page at `now` with the part of the hour open. */
  const hourAt = (now: number, turns: BotTurn[]) => {
    const reading = {
      ...readingWith({ turns, heartbeatTs: now - SECOND }, { plan }),
      now,
    }
    const part = livePartsOf(reading).find(({ leg }) => leg === "hour")
    if (part === undefined) throw new Error("The plan has this strategy.")
    const view = viewWith({ reading, part, now, clock: now })
    return { reading, view }
  }

  it("waits for the last quarter of the hour that is on", () => {
    // 2:22 PM. The bot looked at the hour before, which is over.
    const old = { ...lookAt(5, 50_099.99, 0.999), leg: "hour" }
    const before = {
      ...old,
      ticker: "KXBTCD-26DEC2814-T50099.99",
      turn: old.turn - 60 * MINUTE,
    }
    const { view } = hourAt(NOW, [before])
    expect(view.window).toEqual({
      market: EVENT,
      openTs: QUARTER,
      closeTs: HOUR,
    })
    expect(view.contract).toBeNull()
    expect(view.cells).toHaveLength(13)
    expect(view.cells.every(({ state }) => state === "ahead")).toBe(true)
    expect(contractWords(view)).toBe(
      "Hourly levels of 3 PM, traded 2:45 – 3:00 PM"
    )
    expect(botWords(view)).toBe("The bot has not decided on this hour yet.")
    expect(nextWords(view, NOW)).toBe(
      "The bot decides next at 2:46 PM, in 23:30."
    )
  })

  it("trades the hour that ends at 5 PM like any other", () => {
    const now = Date.UTC(2026, 11, 28, 21, 50)
    expect(hourAt(now, []).view.window).toEqual({
      market: "KXBTCD-26DEC2817",
      openTs: now - 5 * MINUTE,
      closeTs: now + 10 * MINUTE,
    })
  })

  it("puts the looks at every level into one hour, and stays with the level that it bought", () => {
    const now = QUARTER + 4 * MINUTE + 30 * SECOND
    const passed = { ...lookAt(1, 50_099.99, 0.99), leg: "hour" }
    const buy = { ...lookAt(2, 49_999.99, 0.999), leg: "hour" }
    const later = {
      ...lookAt(3, 50_199.99, 0.95, { why: "paused" }),
      leg: "hour",
    }
    const looking = hourAt(now, [passed]).view
    expect(looking.contract).toBe(levelAt(50_099.99))
    expect(looking.call).toEqual({ kind: "none", isOver: false })
    expect(botWords(looking)).toBe(
      "At 2:46 PM the bot passed: neither side is cheap enough."
    )
    const { view } = hourAt(now, [passed, buy, later])
    // Oldest first. Nobody wrote down the look at 2:49.
    expect(view.cells.slice(0, 5).map(({ state }) => state)).toEqual([
      "passed",
      "bought",
      "passed",
      "unknown",
      "ahead",
    ])
    expect(view.call).toMatchObject({ kind: "called", side: "yes" })
    // The numbers of the card are those of the level that was bought, not of the last one looked at.
    expect(view.contract).toBe(levelAt(49_999.99))
    expect(view.told?.ticker).toBe(levelAt(49_999.99))
    expect(contractWords(view)).toBe(
      "Hourly levels of 3 PM, traded 2:45 – 3:00 PM. YES wins at $50,000 or above"
    )
    expect(botWords(view)).toBe(
      "At 2:47 PM the bot called YES on Bitcoin, 3 PM above $50,000: buy 25 at 99¢ or better."
    )
    expect(minuteWords(view)).toEqual({
      title: "Every decision on this hour",
      description:
        "The bot looks at four levels once a minute. Each box shows the best of them, with its better side, its odds, its price and its edge after the fee, which has to reach 0.25¢",
    })
    const told = view.told && { ...view.told, neededBelow: 100 }
    expect(minuteWords({ ...view, told }).description).toMatch(
      /, which has to reach 0\.25¢ and stay below 1¢$/
    )
  })

  it("says that this page reads no prices of the levels", () => {
    const { view } = hourAt(NOW, [])
    expect(view.readsPrices).toBe(false)
    expect(view.kind).toBe("above")
    expect(liveWords(view)).toBe(
      "This page reads live prices of Bitcoin's 15-minute windows only. The numbers here are the ones that the bot itself saw."
    )
  })

  it("is told apart from the 15-minute window that closes with the hour", () => {
    const now = QUARTER + 3 * MINUTE + 30 * SECOND
    const contract = currentWindow(now)
    if (contract === null) throw new Error("A contract trades at this time.")
    const { reading, view } = hourAt(now, [
      {
        ...turnAt(5, 0.63),
        leg: "btc",
        turn: QUARTER + MINUTE,
        ticker: contract.ticker,
      },
      { ...lookAt(2, 49_999.99, 0.999), leg: "hour" },
    ])
    expect(
      view.parts.map(({ part, ...did }) => [part.leg, partWords(did)])
    ).toEqual([
      ["btc", "bought at 2:46 PM for 55¢"],
      ["hour", "bought at 2:47 PM for 99¢"],
    ])
    const [, hourly] = buysNow(reading, null, now)
    expect(hourly && buyNews(hourly)).toEqual({
      ticker: levelAt(49_999.99),
      leg: "hour",
      side: "yes",
      title: "The bot called YES",
      detail: "Bitcoin, 3 PM above $50,000: buy 25 at 99¢ or better.",
    })
  })

  it("says that the time for a call is over in the last two minutes of the hour", () => {
    const now = HOUR - 90 * SECOND
    const { view } = hourAt(now, [])
    expect(view.call).toEqual({ kind: "none", isOver: true })
    expect(noCallWords(view)).toEqual({
      title: "No call on this hour",
      note: "Decides no more on this hour",
    })
    expect(nextWords(view, now)).toBe(
      "The bot makes no more decisions on this hour."
    )
  })
})

describe("telling of new buys", () => {
  it("tells of each one once, and of none that stood there at the start", () => {
    const newBuys = createBuyWatch()
    const before = readingWith({ turns: [turnAt(6, 0.63)] })
    expect(newBuys(buysNow(before, null, NOW), NOW)).toEqual([])
    const now = OPEN + 8 * MINUTE + 3 * SECOND
    const after = readingWith({
      turns: [turnAt(6, 0.63), turnAt(7, 0.54), turnAt(8, 0.63)],
    })
    const told = newBuys(buysNow(after, null, now), now)
    expect(told.map(({ turn }) => turn)).toEqual([OPEN + 8 * MINUTE])
    expect(newBuys(buysNow(after, null, now), now)).toEqual([])
    const [first] = told
    expect(first && buyNews(first)).toEqual({
      ticker: TICKER,
      leg: null,
      side: "yes",
      title: "The bot called UP",
      detail: "Bitcoin, 2:15 – 2:30 PM: buy 100 at 55¢ or better.",
    })
  })

  it("keeps quiet about a buy that it hears of late", () => {
    const newBuys = createBuyWatch()
    newBuys([], NOW)
    const late = readingWith({ turns: [turnAt(5, 0.63)] })
    expect(newBuys(buysNow(late, null, NOW), NOW)).toEqual([])
  })
})
