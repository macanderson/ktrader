/**
 * What `bot_status` and `bot_history` say for one kind of contract, for several and for all,
 * and that the page's history says the same. The bot of these tests trades one strategy on
 * Bitcoin and on the euro and another on Bitcoin alone. Before that it traded a series that
 * the list of series does not have.
 */
import { readRunLedger } from "../../app/api/bots/runs"
import { readRecord } from "../../app/api/bot/service"
import { CAPABILITIES } from "@ktrader/capabilities/registry"
import type { SignalEntry, SignalLine } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { orderPrefix, type SetPlan } from "@ktrader/core/plan-legs"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { findVersion } from "@ktrader/core/strategy/catalog"
import {
  appendSignals,
  assignSet,
  chainSignal,
  NO_SIGNALS,
  saveBotHistory,
  saveOwnTrade,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, order, outcome, run } from "@ktrader/db/testing/samples"
import { choiceOf, type ChoiceParams } from "@ktrader/kalshi/contract-choice"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { readPeriodReport } from "../../app/api/bot/period"
import { NO_STRATEGY } from "../../app/bots/against-words"
import { readHistory } from "../../app/api/bot/service"
import { botStatus, NOW, OWNER, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const PAPER = { ...OWNER, side: "paper" } as const

const ruleOf = (id: string) => {
  const version = findVersion(id)
  if (!version) throw new Error(`The catalog has no ${id}.`)
  return version.rule
}
const PLAN: SetPlan = {
  kind: "set",
  legs: [
    {
      id: "a",
      rule: ruleOf("learned-odds@5"),
      markets: [
        { series: "KXBTC15M", share: 0.5 },
        { series: "KXEURUSD15M", share: 0.25 },
      ],
    },
    {
      id: "b",
      rule: ruleOf("learned-odds@4"),
      markets: [{ series: "KXBTC15M", share: 0.4 }],
    },
  ],
}

const BITCOIN = "KXBTC15M-26DEC281330-30"
const BITCOIN_TOO = "KXBTC15M-26DEC281345-45"
const BITCOIN_OTHER = "KXBTC15M-26DEC281400-00"
const EURO = "KXEURUSD15M-26DEC281345-45"
const EURO_OPEN = "KXEURUSD15M-26DEC281430-30"
const BITCOIN_OPEN = "KXBTC15M-26DEC281430-30"
const UNLISTED = "KXHIGHNY-26DEC27-B53.5"
/** Every purchase: its run and strategy, its market, contracts in hundredths, price, fee and result. Nothing of it is a round sum. */
const BOUGHT = [
  ["now", "a", BITCOIN, 300, 6_100, 70_013, "yes"],
  ["now", "b", BITCOIN_TOO, 700, 5_500, 120_007, "no"],
  ["now", "a", EURO, 500, 4_100, 110_011, "yes"],
  ["now", "a", EURO_OPEN, 100, 4_000, 20_000, null],
  ["before", "a", UNLISTED, 900, 3_300, 130_017, "yes"],
  // A strategy that the plan of its run does not name.
  ["before", "z", BITCOIN, 200, 2_900, 30_001, "yes"],
] as const
/** Profit and fees that the bot booked for all contracts of a run, in micro-dollars. */
const BOOKED: Readonly<Record<string, { pnl: number; fees: number }>> = {
  now: { pnl: 53_000_019, fees: 320_031 },
  before: { pnl: -7_000_023, fees: 160_018 },
}

const signal = (
  ticker: string,
  order: Extract<SignalLine, { kind: "signal" }>["order"] = null
): SignalLine => ({
  ...{ kind: "signal", ts: NOW - HOUR, runId: "now", ticker, side: "yes" },
  ...{ closeTs: NOW, reason: "Cheap", book: null, model: 0.6, blended: 0.6 },
  quote: { ts: NOW - HOUR, bid: 5_200, bidQty: 100, ask: 5_400, askQty: 100 },
  ...{ index: null, order, refused: order ? null : "Held back." },
})
const ended = (of: number, filledQty = 0): SignalLine => ({
  ...{ kind: "order", ts: NOW - HOUR, signal: of, clientId: "x", filledQty },
  ...{ status: filledQty > 0 ? "filled" : "canceled", error: null },
})
const chained = (lines: readonly SignalLine[]): SignalEntry[] => {
  const entries: SignalEntry[] = []
  for (const line of lines)
    entries.push(chainSignal(entries.at(-1) ?? NO_SIGNALS, line))
  return entries
}

let database: TestDatabase
let asker: Asker
let bot: Awaited<ReturnType<Asker["tools"]["bot"]>>

beforeAll(async () => {
  database = await openTestDatabase()
  await ensureSchema(database.db)
  const tools = testTools(OWNER, () => Promise.resolve(database.db))
  bot = await tools.bot("paper")
  asker = {
    viewer: OWNER,
    tools,
    via: "mcp",
    conversation: null,
  }
  await assignSet(tools.store, PAPER, NOW - HOUR, PLAN.legs)
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    runId: "now",
    // The account also holds a euro contract that a person bought by hand.
    positions: [EURO_OPEN, UNLISTED, EURO].map((ticker) => ({
      ...{ ticker, qty: 100, cost: 400_000, realized: 0, fees: 20_000 },
    })),
    ownPositions: [EURO_OPEN, UNLISTED].map((ticker) => ({
      ...{ ticker, qty: 100, cost: 400_000, realized: 0, fees: 20_000 },
    })),
    openOrders: [BITCOIN_OPEN, EURO_OPEN].map((ticker) =>
      order({ ticker, clientId: ticker, status: "resting" })
    ),
  })
  for (const id of ["before", "now"]) {
    const own = BOUGHT.flatMap(([of, leg, ticker, ...rest], n) =>
      of === id
        ? [
            {
              clientId: newClientId(orderPrefix(id, leg), ticker, n),
              ticker,
              n,
              rest,
            },
          ]
        : []
    )
    await saveBotHistory(database.db, PAPER, {
      run: run({
        ...{ id, mode: "paper", plan: PLAN, updatedTs: NOW, ...BOOKED[id] },
        startedTs: id === "now" ? NOW - HOUR : NOW - 30 * HOUR,
      }),
      orders: own.map(({ clientId, ticker, n, rest: [qty, price, fees] }) =>
        order({
          ...{ clientId, ticker, qty, price, fees, filledQty: qty },
          ...{ status: "filled", createdTs: NOW - HOUR + n * MINUTE },
        })
      ),
      fills: own.map(({ clientId, ticker, n, rest: [qty, price, fee] }) =>
        fill({
          ...{ id: `fill-${n}`, clientId, ticker, qty, price, fee },
          ...{ book: "bid", ts: NOW - HOUR + n * MINUTE },
        })
      ),
    })
  }
  // Another bot of the list, whose newer run counts in no number of this one.
  const otherRun = newRunId(false, NOW - MINUTE, "b00001")
  const other = {
    clientId: newClientId(orderPrefix(otherRun, "a"), BITCOIN_OTHER, 99),
    ...{ ticker: BITCOIN_OTHER, qty: 900, price: 2_000, fees: 50_000 },
  }
  await saveBotHistory(database.db, PAPER, {
    run: run({
      ...{ id: otherRun, mode: "paper" },
      ...{ plan: PLAN, updatedTs: NOW, startedTs: NOW - MINUTE },
    }),
    orders: [
      order({
        ...{ ...other, filledQty: 900, status: "filled" },
        createdTs: NOW - MINUTE,
      }),
    ],
    fills: [
      fill({ ...other, id: "fill-99", fee: 50_000, book: "bid", ts: NOW }),
    ],
  })
  const results = new Map(
    BOUGHT.flatMap(([, , ticker, , , , result]) =>
      result === null ? [] : [[ticker, result] as const]
    )
  )
  await database.db.insert(outcomes).values(
    Array.from(results, ([ticker, result]) => ({
      ...outcome({ ticker, result }),
      recordedTs: NOW,
    }))
  )
  await appendSignals(
    tools.store,
    PAPER,
    chained([signal(BITCOIN), signal(EURO), ended(1), ended(2)])
  )
  for (const ticker of [BITCOIN, EURO])
    await saveOwnTrade(tools.store, PAPER, {
      ...{ ticker, side: "yes", price: 5_000, ts: NOW },
    })
})
afterAll(() => database.close())

interface Sums {
  trades: {
    settled: number
    wins: number
    waitingForResult: number
    profitDollars: number
    feesDollars: number
  }
  orders: { sent: number }
}
interface Row {
  strategy: string
  contracts: string
  class: string
  asset: string
  kind: string
  series: string
  sharePercent: number | null
  trades: number
  profitDollars: number
  feesDollars: number
}
interface Contracts {
  contracts: string
  allRuns: Sums
  everyContract: { allRuns: Sums; newestRun: Sums | null } | null
}
interface Status {
  tradesByContract: Contracts & { rows: Row[] }
  bot: { positions: { ticker: string }[]; openOrders: { ticker: string }[] }
}
interface History {
  orders: {
    orders: { ticker: string }[]
    profitNowDollars: number
    runs: { id: string; profitDollars: number; feesDollars: number }[]
  }
  record: Contracts & {
    newestRun: Sums
    runs: {
      id: string
      markets: number
      ordersSent: number
      ordersFilled: number
      contracts: number
      profitDollars: number
    }[]
  }
  signals: { title: string; detail: string; line: number }[]
  olderLine: number | null
  pricesYouNoted: { ticker: string }[]
}

async function read<T>(
  name: string,
  choice: object,
  from: Asker = asker
): Promise<T> {
  const answer = await invoke(name, { bot: "paper", ...choice }, from)
  if (!answer.ok) throw new Error(answer.refusal.error)
  if (answer.value.kind !== "done") throw new Error("It asked first.")
  return answer.value.value as T
}
const statusOf = (choice: object = {}) => read<Status>("bot_status", choice)
const historyOf = (choice: object = {}) => read<History>("bot_history", choice)
/** Dollars as whole micro-dollars, so that a sum is exact. */
const micros = (dollars: number): number => Math.round(dollars * 1e6)
const total = <T>(list: readonly T[], of: (one: T) => number): number =>
  list.reduce((sum, one) => sum + of(one), 0)

describe("a bot's trades for a choice of contracts", () => {
  it("counts no trade, order or run of another bot on the list", async () => {
    const { allRuns, runs } = (await historyOf()).record
    expect(allRuns.orders.sent).toBe(BOUGHT.length)
    expect(allRuns.trades).toMatchObject({ settled: 4, waitingForResult: 1 })
    expect(runs.map(({ id }) => id)).toEqual(["now", "before"])
    const { tradesByContract } = await statusOf({ asset: "BTC" })
    expect(tradesByContract.allRuns.trades.waitingForResult).toBe(0)
  })

  it("has a row for each strategy on each series, and they add up to the whole", async () => {
    const { rows, allRuns, contracts, everyContract } = (await statusOf())
      .tradesByContract
    expect(
      rows.map((one) => [one.contracts, one.sharePercent, one.trades])
    ).toEqual([
      ["Bitcoin, 15-minute up or down", 50, 1],
      ["Euro, 15-minute up or down", 25, 1],
      ["Bitcoin, 15-minute up or down", 40, 1],
      ["KXHIGHNY, Other", null, 1],
      // Bought by a strategy that nobody can name.
      ["Bitcoin, 15-minute up or down", null, 0],
    ])
    expect(contracts).toBe("All contracts")
    expect(everyContract).toBeNull()
    for (const key of ["profitDollars", "feesDollars"] as const)
      expect(total(rows, (row) => micros(row[key]))).toBe(
        micros(allRuns.trades[key])
      )
  })

  it("shows a series that is not in the list by its ticker, and never as Bitcoin's", async () => {
    const { rows } = (await statusOf()).tradesByContract
    expect(rows.find(({ series }) => series === "KXHIGHNY")).toMatchObject({
      ...{ class: "other", asset: "KXHIGHNY", kind: "other" },
      profitDollars: (900 * 6_700 - 130_017) / 1e6,
    })
    const bitcoin = (await historyOf({ asset: "BTC" })).record
    const other = (await historyOf({ class: "other" })).record
    expect(bitcoin.runs.find(({ id }) => id === "before")?.markets).toBe(1)
    expect(other.allRuns.trades).toMatchObject({ settled: 1, wins: 1 })
    expect(other.allRuns.orders.sent).toBe(1)
    const { orders } = await historyOf({ class: "other", run: "before" })
    expect(orders.orders.map(({ ticker }) => ticker)).toEqual([UNLISTED])
  })

  it.each([
    [["crypto", "currencies", "other"].map((id) => ({ class: id }))],
    [["BTC", "EURUSD", "KXHIGHNY"].map((id) => ({ asset: id }))],
    [["updown-15", "other"].map((id) => ({ kind: id }))],
    [[{ class: "crypto,other" }, { class: "currencies" }]],
  ])("adds up to the whole, part by part: %j", async (choices) => {
    const whole = (await historyOf()).record
    const parts = await Promise.all(
      choices.map(async (one) => (await historyOf(one)).record)
    )
    for (const of of ["allRuns", "newestRun"] as const) {
      for (const key of [
        ...(["settled", "wins", "waitingForResult"] as const),
        ...(["profitDollars", "feesDollars"] as const),
      ])
        expect(
          total(parts, (one) => micros(one[of].trades[key])),
          key
        ).toBe(micros(whole[of].trades[key]))
      expect(total(parts, (one) => one[of].orders.sent)).toBe(
        whole[of].orders.sent
      )
      // The sum of all stands beside each part.
      for (const { everyContract } of parts)
        expect(everyContract?.[of]).toEqual({
          trades: whole[of].trades,
          orders: whole[of].orders,
        })
    }
  })

  it("gives the same numbers in the status, in the history and to the page", async () => {
    const choice = { class: "currencies" }
    const { tradesByContract, bot: told } = await statusOf(choice)
    const { record, orders, signals, pricesYouNoted } = await historyOf(choice)
    const profit = (500 * 5_900 - 110_011) / 1e6
    expect(record.contracts).toBe("Currencies")
    expect(record.allRuns.trades).toMatchObject({
      ...{ settled: 1, waitingForResult: 1, profitDollars: profit },
    })
    const { rows, ...sums } = tradesByContract
    expect(record).toMatchObject({ ...sums, allRuns: sums.allRuns })
    expect(rows.map(({ series }) => series)).toEqual(["KXEURUSD15M"])
    expect(told.positions.map(({ ticker }) => ticker)).toEqual([EURO_OPEN])
    expect(told.openOrders.map(({ ticker }) => ticker)).toEqual([EURO_OPEN])
    expect(orders.orders.map(({ ticker }) => ticker)).toEqual([EURO_OPEN, EURO])
    expect(orders.profitNowDollars).toBe(profit)
    expect(pricesYouNoted.map(({ ticker }) => ticker)).toEqual([EURO])
    // The signal of the euro and the end of its order.
    expect(signals).toHaveLength(2)

    const page = await pageOf(choice)
    if (page.record?.state !== "ready" || page.orders.state !== "ready")
      throw new Error("The database was not read.")
    expect(page.record.all.trades.net).toBe(micros(profit))
    expect(page.record.all.parts).toMatchObject([
      { series: "KXEURUSD15M", market: { share: 0.25 }, net: micros(profit) },
    ])
    expect(page.record.every.all.trades.net).toBe(
      micros(record.everyContract?.allRuns.trades.profitDollars ?? NaN)
    )
    // From nothing to the profit of the choice, when its market ended.
    expect(page.orders.equity).toEqual([
      { ts: NOW - HOUR, pnl: 0 },
      { ts: Date.UTC(2026, 11, 28, 18, 45), pnl: micros(profit) },
    ])
  })

  it("draws every trade of a run, however many markets it had", async () => {
    // A cut at the newest 5,000 markets would leave out the oldest, the only one that won.
    const long = await openTestDatabase()
    try {
      await ensureSchema(long.db)
      const markets = Array.from({ length: 5_001 }, (_, n) => `KXBTC15M-${n}`)
      await saveBotHistory(long.db, PAPER, {
        run: run({
          ...{ id: "long", mode: "paper", plan: PLAN, updatedTs: NOW },
          startedTs: NOW - HOUR,
        }),
        fills: markets.map((ticker, n) =>
          fill({
            ...{ id: `fill-${n}`, ticker, qty: 100, price: 4_000, fee: 0 },
            ...{ book: "bid", ts: NOW - HOUR + n },
          })
        ),
      })
      const results = markets.map((ticker, n) => ({
        ...outcome({ ticker, result: n === 0 ? "yes" : "no" }),
        recordedTs: NOW,
      }))
      while (results.length > 0)
        await long.db.insert(outcomes).values(results.splice(0, 1_000))
      const tools = testTools(OWNER, () => Promise.resolve(long.db))
      const { record, orders } = await read<History>(
        "bot_history",
        { asset: "BTC" },
        { ...asker, tools }
      )
      const profit = (100 * 6_000 - 5_000 * 100 * 4_000) / 1e6
      expect(record.runs[0]).toMatchObject({
        ...{ id: "long", markets: 5_001, profitDollars: profit },
      })
      expect(orders.profitNowDollars).toBe(profit)
    } finally {
      await long.close()
    }
  })

  it("goes on to older lines of the log with the same choice", async () => {
    // Lines 1 and 2 are the signals of Bitcoin and the euro, 3 and 4 the ends of their orders.
    const linesOf = async (beforeLine?: number) => {
      const asked = { asset: "BTC", beforeLine }
      const { signals, olderLine } = await historyOf(asked)
      return { lines: signals.map(({ line }) => line), olderLine }
    }
    expect(await linesOf()).toEqual({ lines: [3, 1], olderLine: null })
    expect(await linesOf(3)).toEqual({ lines: [1], olderLine: null })
  })

  it("keeps what became of an order whose signal is the last line of the page before", async () => {
    // An answer has 40 lines. So of these 60 the newest begins with line 21, a fill of the signal in line 20.
    const order = {
      clientId: "x",
      book: "bid" as const,
      price: 5_500,
      qty: 100,
      expiresTs: null,
    }
    const filled: SignalLine = {
      ...{ kind: "fill", ts: NOW - HOUR, fillTs: NOW - HOUR, signal: 20 },
      ...{ clientId: "x", price: 5_500, qty: 100, fee: 0, maker: false },
    }
    const lines = Array.from({ length: 60 }, () => signal(EURO))
    lines.splice(19, 3, signal(BITCOIN, order), filled, ended(20, 100))
    const entries = chained(lines)
    const tools = testTools()
    await appendSignals(tools.store, PAPER, entries)
    await writeBotStatus(tools.store, PAPER, {
      ...botStatus("paper"),
      signals: { seq: 60, hash: entries.at(-1)?.hash ?? "" },
    })
    const pageOfLog = async (choice: object) => {
      const from = { ...asker, tools }
      const answer = await read<History>("bot_history", choice, from)
      const { signals, olderLine } = answer
      return { signals, lines: signals.map(({ line }) => line), olderLine }
    }
    const newest = await pageOfLog({ asset: "BTC" })
    expect(newest).toMatchObject({ lines: [22, 21], olderLine: 21 })
    const before = await pageOfLog({ asset: "BTC", beforeLine: 21 })
    expect(before).toMatchObject({ lines: [20], olderLine: null })
    // The fill on the page after it says what the signal cost.
    expect(before.signals[0]?.detail).toContain("It paid 55.0¢ a contract")

    // The choices together have every line of the page, and each of them once.
    const of = await Promise.all(
      ["BTC", "EURUSD"].map((asset) => pageOfLog({ asset }))
    )
    expect(of.flatMap((one) => one.lines).sort((a, b) => b - a)).toEqual(
      (await pageOfLog({})).lines
    )
  })

  it("shows each run with its own profit, and draws only the run that is asked for", async () => {
    // Both runs bought Bitcoin's contracts.
    const first = 300 * 3_900 - 70_013
    const now = first - 700 * 5_500 - 120_007
    const before = 200 * 7_100 - 30_001
    const { record, orders } = await historyOf({ asset: "BTC" })
    expect(record.allRuns.trades.profitDollars).toBe((now + before) / 1e6)
    expect(record.newestRun.trades.profitDollars).toBe(now / 1e6)
    expect(
      Object.fromEntries(record.runs.map((one) => [one.id, one]))
    ).toMatchObject({
      now: {
        ...{ markets: 2, ordersSent: 2, ordersFilled: 2, contracts: 10 },
        profitDollars: now / 1e6,
      },
      before: {
        ...{ markets: 1, ordersSent: 1, ordersFilled: 1, contracts: 2 },
        profitDollars: before / 1e6,
      },
    })
    expect(orders.profitNowDollars).toBe(now / 1e6)
    const earlier = await historyOf({ asset: "BTC", run: "before" })
    expect(earlier.orders.profitNowDollars).toBe(before / 1e6)

    const curveOf = async (run: string | null) => {
      const page = await pageOf({ asset: "BTC" }, run)
      return page.orders.state === "ready" ? page.orders.equity : null
    }
    const half = Date.UTC(2026, 11, 28, 18, 30)
    expect(await curveOf(null)).toEqual([
      { ts: NOW - HOUR, pnl: 0 },
      { ts: half, pnl: first },
      { ts: half + 15 * MINUTE, pnl: now },
    ])
    expect(await curveOf("before")).toEqual([
      { ts: NOW - 30 * HOUR, pnl: 0 },
      { ts: half, pnl: before },
    ])
  })

  it("lists whole runs beside the orders whatever is chosen, and tells an agent so", async () => {
    const booked = (id: string) => ({
      profitDollars: (BOOKED[id]?.pnl ?? NaN) / 1e6,
      feesDollars: (BOOKED[id]?.fees ?? NaN) / 1e6,
    })
    const { orders, record } = await historyOf({ asset: "EURUSD" })
    expect(orders.runs).toEqual((await historyOf()).orders.runs)
    expect(orders.runs).toMatchObject([
      { id: "now", ...booked("now") },
      { id: "before", ...booked("before") },
    ])
    // The same run in the record: what the euro alone made in it.
    expect(record.runs.find(({ id }) => id === "now")?.profitDollars).toBe(
      (500 * 5_900 - 110_011) / 1e6
    )
    const { description } = CAPABILITIES.bot_history
    expect(description).toContain(
      "orders.runs has the profit and fees of whole runs, and record.runs what the chosen contracts made in each."
    )
    expect(description).not.toContain("all but")
  })

  it.each([
    [
      "bot_status",
      "Bitcoin",
      /There is no asset "Bitcoin"\. These are: BTC, ETH/,
    ],
    [
      "bot_history",
      "Bitcoin",
      /There is no asset "Bitcoin"\. These are: BTC, ETH/,
    ],
    // A row of the answer has this ticker beside its asset.
    ["bot_status", "KXBTC15M", /asset "BTC" with kind "updown-15"/],
    ["bot_history", "KXBTC15M", /asset "BTC" with kind "updown-15"/],
  ])(
    "refuses in %s the asset %s, which no contract has, and says what there is",
    async (name, asset, says) => {
      const answer = await invoke(name, { bot: "paper", asset }, asker)
      expect(answer).toMatchObject({
        ok: false,
        status: 400,
        refusal: { error: expect.stringMatching(says) as string },
      })
    }
  )
})

async function pageOf(params: ChoiceParams, run: string | null = null) {
  const answer = await readHistory(bot, {
    ...{ check: false, run, before: null },
    choice: choiceOf(params),
  })
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}

interface Report {
  contracts: string
  trades: Sums["trades"]
  largestFall: { dollars: number; fromTime: string | null } | null
  bySide: Record<"yes" | "no" | "both", { trades: number }>
  byStrategy: Row[]
  byDay: { day: string; trades: number; profitDollars: number }[]
  earlierDaysNotShown: number
}
const reportOf = (choice: object = {}) => read<Report>("bot_report", choice)

describe("the report of a period", () => {
  it("has the sums of the record without days, and its parts add up to them", async () => {
    for (const choice of [{}, { asset: "BTC" }]) {
      const report = await reportOf(choice)
      const { record } = await historyOf(choice)
      expect(report.contracts).toBe(record.contracts)
      expect(report.trades).toEqual(record.allRuns.trades)
      const { profitDollars, feesDollars, settled } = report.trades
      const profit = ({ profitDollars: one }: { profitDollars: number }) =>
        micros(one)
      expect(total(report.byDay, profit)).toBe(micros(profitDollars))
      expect(total(report.byDay, ({ trades }) => trades)).toBe(settled)
      expect(total(report.byStrategy, profit)).toBe(micros(profitDollars))
      expect(total(report.byStrategy, (one) => micros(one.feesDollars))).toBe(
        micros(feesDollars)
      )
      expect(total(Object.values(report.bySide), ({ trades }) => trades)).toBe(
        settled
      )
      expect(report.earlierDaysNotShown).toBe(0)
    }
  })

  it("has the numbers that the Bot page shows for the same days and contracts", async () => {
    for (const { from, asset } of [
      { from: null, asset: null },
      { from: "2026-12-28", asset: "BTC" },
    ]) {
      const page = await readPeriodReport(
        bot,
        { from, to: null },
        choiceOf({ asset: asset ?? [] })
      )
      if (!page.ok) throw new Error(page.refusal.error)
      const { trades, days, parts, fall, series } = page.value
      const told = await reportOf({
        ...(from && { from }),
        ...(asset && { asset }),
      })
      expect(micros(told.trades.profitDollars)).toBe(trades.net)
      expect(told.trades.settled).toBe(trades.settled)
      expect(told.byDay.map((one) => micros(one.profitDollars))).toEqual(
        days.map(({ net }) => net)
      )
      expect(told.byStrategy.map((one) => micros(one.profitDollars))).toEqual(
        parts.map(({ net }) => net)
      )
      expect(told.largestFall && micros(told.largestFall.dollars)).toBe(
        fall && fall.amount
      )
      // What can be chosen does not shrink with the choice.
      expect(series.length).toBeGreaterThan(1)
    }
  })

  it("is about the days asked for, both of them included", async () => {
    const [first] = (await reportOf()).byDay
    if (!first) throw new Error("The bot of these tests has no day.")
    const { day } = first
    const inside = await reportOf({ from: day, to: day })
    expect(inside.trades.settled).toBe(first.trades)
    expect(inside.byDay).toEqual([first])
    const before = await reportOf({ to: "2026-12-01" })
    expect(before).toMatchObject({ byDay: [], byStrategy: [] })
    expect(before.trades).toMatchObject({ settled: 0, profitDollars: 0 })
    expect(before.largestFall).toBeNull()
  })

  it("says how far the profit fell on the way", async () => {
    const { largestFall } = await reportOf()
    // The one trade that lost: 7 contracts at 55 cents and its fee.
    expect(largestFall).toMatchObject({ dollars: 3.970007 })
    // The market that won before it was bought once more after it, so the loss comes first.
    expect(largestFall?.fromTime).toBeNull()
  })

  it.each([
    [{ from: "2026-02-31" }, "There is no day 2026-02-31."],
    [{ from: "2026-12-30", to: "2026-12-01" }, /first day.*after the last/],
  ])("refuses %o", async (days, words) => {
    await expect(reportOf(days)).rejects.toThrow(words)
  })
})

interface Ledger {
  contracts: string
  seriesToChooseFrom: string[]
  run: {
    profitDollars: number
    everyContract: { profitDollars: number } | null
    trades: { ticker: string }[]
  }
}

describe("what the Bot page reads of a choice", () => {
  const ledgerOf = async (params: ChoiceParams) => {
    const answer = await readRunLedger(bot, null, choiceOf(params))
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value
  }
  const SERIES = ["KXBTC15M", "KXEURUSD15M", "KXHIGHNY"]

  it("offers every series of the record, whatever is chosen", async () => {
    const read = await readRecord(bot, choiceOf({ class: "currencies" }))
    expect(read).toMatchObject({ state: "ready", series: SERIES })
  })

  it("narrows the run to the chosen contracts, beside all of them", async () => {
    const all = await ledgerOf({})
    const [crypto, euro] = await Promise.all(
      ["crypto", "currencies"].map((id) => ledgerOf({ class: id }))
    )
    expect(euro?.series).toEqual(SERIES)
    expect(euro?.run?.trades.map(({ ticker }) => ticker).sort()).toEqual([
      EURO,
      EURO_OPEN,
    ])
    // The parts add up to the whole, to the micro-dollar.
    const whole = all.run?.totals.stats
    expect(euro?.run?.every?.stats).toEqual(whole)
    for (const key of ["net", "fees", "settled"] as const)
      expect(
        (crypto?.run?.totals.stats[key] ?? 0) +
          (euro?.run?.totals.stats[key] ?? 0)
      ).toBe(whole?.[key])
    expect(euro?.run?.curve.at(-1)?.pnl).toBe(euro?.run?.totals.stats.net)
    expect(euro?.runs[0]?.totals).toEqual(euro?.run?.totals)
    expect(euro?.run?.parts.map(({ series }) => series)).toEqual([
      "KXEURUSD15M",
    ])
  })

  it("holds nothing against the tests for contracts that the run has no strategy for", async () => {
    const { run } = await ledgerOf({ asset: "ETH" })
    expect(run).toMatchObject({
      trades: [],
      parts: [],
      against: "no_strategy",
      months: null,
    })
  })

  it("says the same of that run in the list of runs, and to a program", async () => {
    const { runs } = await ledgerOf({ asset: "ETH" })
    expect(runs.map(({ against }) => against)).toEqual(
      runs.map(() => "no_strategy")
    )
    const told = await read<Ledger>("bot_ledger", { asset: "ETH" })
    expect(told.run).toMatchObject({
      againstTheTests: { nothingToCompare: NO_STRATEGY },
      monthsAgainstTheProjection: { nothingProjected: NO_STRATEGY },
    })
  })

  it("narrows a run for a program as for the page", async () => {
    const page = await ledgerOf({ class: "currencies" })
    const told = await read<Ledger>("bot_ledger", { class: "currencies" })
    expect(told.contracts).toBe("Currencies")
    expect(told.seriesToChooseFrom).toEqual(SERIES)
    expect(told.run.trades.map(({ ticker }) => ticker)).toEqual(
      page.run?.trades.map(({ ticker }) => ticker)
    )
    expect(micros(told.run.profitDollars)).toBe(page.run?.totals.stats.net)
    expect(micros(told.run.everyContract?.profitDollars ?? 0)).toBe(
      page.run?.every?.stats.net
    )
    const whole = await read<Ledger>("bot_ledger", {})
    expect(whole.contracts).toBe("All contracts")
    expect(whole.run.everyContract).toBeNull()
    const wrong = await invoke(
      "bot_ledger",
      { bot: "paper", asset: "Bitcoin" },
      asker
    )
    expect(wrong).toMatchObject({ ok: false, status: 400 })
  })
})
