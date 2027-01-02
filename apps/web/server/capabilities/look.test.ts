/** What an agent reads of some days of a bot: from a real database and a store, for the bot on paper and the one with real money beside it. */
import { planFor } from "@ktrader/core"
import type { SignalEntry, SignalLine } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import {
  ENTRIES_BY_CHANGE,
  ENTRIES_BY_TURN,
} from "@ktrader/core/rules/pace-test"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { CENT, CONTRACT, DOLLAR } from "@ktrader/core/units"
import {
  appendSignals,
  chainSignal,
  deleteWholeRun,
  mergeTurns,
  NO_SIGNALS,
  saveBotHistory,
  turnHourOf,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import { openTestDatabase, startOver } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { fill, order, outcome, run } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { botStatus, NOW, OWNER, testTools } from "../testing/tools"
import type { TestTools } from "../testing/tools"

import { readLook } from "../../app/api/bot/look"

import { invoke } from "./invoke"

const MINUTE = 60_000
const DAY = 86_400_000
const RULE = findVersion("learned-odds@12")?.rule
if (!RULE) throw new Error("The catalog has no learned-odds@12.")
const TODAY = Math.floor(NOW / DAY) * DAY
/** The run begins two days before today and goes on. */
const BEGAN = TODAY - 2 * DAY
const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)
const [ETHER, BITCOIN] = ["KXETH15M-W1-00", "KXBTC15M-W1-00"]
const [HOURLY, CURRENCY] = ["KXBTCD-W1-T1", "KXEURUSD15M-W1-30"]

let database: TestDatabase
let tools: TestTools
beforeAll(async () => {
  database = await openTestDatabase()
  await ensureSchema(database.db)
})
afterAll(() => database.close())
beforeEach(async () => {
  await startOver(database)
  tools = testTools(OWNER, () => Promise.resolve(database.db))
  tools.clock.now = NOW
  await database.db.insert(outcomes).values(
    [ETHER, BITCOIN].map((ticker) => ({
      ...outcome({
        ...{ ticker, seriesTicker: ticker.slice(0, 8), result: "yes" as const },
      }),
      recordedTs: NOW,
    }))
  )
})

/** Ten contracts of YES on both coins at 80 cents on offer, in the same window, with $100. Each is worth 85 cents three minutes later. */
async function trade(
  side: "paper" | "real",
  cents: number,
  tickers = [ETHER, BITCOIN],
  rule = RULE!
): Promise<string> {
  const id = newRunId(side === "real", BEGAN)
  const entries: SignalEntry[] = []
  const write = (line: SignalLine): number => {
    const entry = chainSignal(entries.at(-1) ?? NO_SIGNALS, line)
    entries.push(entry)
    return entry.seq
  }
  const closeTs = BEGAN + 15 * MINUTE
  const ts = closeTs - 10 * MINUTE
  for (const ticker of tickers) {
    const clientId = `${id}-${ticker}-1`
    const [price, qty] = [cents * CENT, 10 * CONTRACT]
    const signal = write({
      ...{ kind: "signal", ts, runId: id, ticker, closeTs, side: "yes" },
      reason: "Cheap.",
      quote: { ts, bid: 79 * CENT, bidQty: qty, ask: 80 * CENT, askQty: qty },
      book: { ts, bids: [], asks: [[80 * CENT, 6 * CONTRACT]] },
      ...{ model: 0.9, blended: 0.9, index: null, worth: 100 * DOLLAR },
      order: { clientId, book: "bid", price, qty, expiresTs: ts + 2_000 },
      refused: null,
    })
    write({
      ...{ kind: "fill", ts: ts + 300, signal, clientId, price, qty },
      ...{ fee: 0, maker: false, fillTs: ts + 300 },
    })
    write({
      ...{ kind: "quote", ts: ts + 3 * MINUTE, signal, ticker, why: null },
      afterMs: 180_000,
      quote: { ts, bid: 84 * CENT, bidQty: 1, ask: 86 * CENT, askQty: 1 },
    })
    await saveBotHistory(database.db, OWNER, {
      run: run({
        ...{ id, startedTs: BEGAN, endedTs: null, plan: planFor(rule) },
        mode: side === "real" ? "live" : "paper",
      }),
      orders: [order({ clientId, ticker, createdTs: ts })],
      fills: [fill({ id: clientId, clientId, ticker, price, qty, fee: 0, ts })],
    })
  }
  const owner = { ...OWNER, side } as const
  await appendSignals(tools.store, owner, entries)
  const { seq, hash } = entries.at(-1) ?? NO_SIGNALS
  await writeBotStatus(tools.store, owner, {
    ...botStatus(side === "real" ? "live" : "paper"),
    ...{ heartbeatTs: NOW, signals: { seq, hash } },
  })
  return id
}

const ask = (input: object = {}) =>
  invoke(
    "bot_review",
    { bot: "paper", ...input },
    { viewer: OWNER, tools, via: "app", conversation: "talk" }
  )
async function looked(input: object = {}): Promise<Record<string, unknown>> {
  const read = await ask(input)
  if (!read.ok || read.value.kind !== "done")
    throw new Error(read.ok ? "No answer." : read.refusal.error)
  return read.value.value as Record<string, unknown>
}

it("says of a week what the orders paid, what they made and how well luck does", async () => {
  await trade("paper", 81)
  const found = await looked()
  expect(found).toMatchObject({
    ...{ from: dayOf(TODAY - 7 * DAY), to: dayOf(TODAY - DAY), daysTraded: 2 },
    growth: { results: 2, madeDollars: 3.8 },
    tradesWithoutResultYet: 0,
    all: {
      ...{ orders: 2, ordersThatBought: 2, contracts: 20 },
      paidOverTheOfferSeen: { centsAContract: 1, from: 2, momentsOfClose: 1 },
      // Bitcoin waits for its test, so only the price of Ether is told.
      gainAfter3Minutes: { centsAContract: 4, from: 1 },
      priceAfter3Minutes: { bothSidesQuoted: 1, emptySideFilledIn: 0 },
      waitingForATest: 1,
      madeAfterFees: { centsAContract: 19, trades: 2 },
    },
    favoritesFrom70Cents: { orders: 2 },
    strategies: [{ orders: 2 }],
    days: [{ day: dayOf(BEGAN), signals: 2, orders: 2, filled: 2, refused: 0 }],
    takenAtOnce: { contracts: 20, onOfferAtTheSignal: 12 },
    runs: [{ againstTheTests: { profit: { kind: "no_test" } } }],
    noPriceAfterASignalOf: ["KXBTC15M"],
  })
  // Both coins closed together at 81 cents: one throw.
  expect(found.luckDoesAsWellPercent).toBeGreaterThan(79)
  expect(found.luckDoesAsWellPercent).toBeLessThan(83)
  expect(found).not.toHaveProperty("against")
})

it("holds the prices of real money against those of its twin on paper", async () => {
  await trade("paper", 80)
  await trade("real", 81)
  const { against, ...rest } = await looked({ bot: "real", against: "paper" })
  // Neither says itself when it decides, so nobody reads the turns of both.
  expect(rest).not.toHaveProperty("windowByWindow")
  expect(against).toMatchObject({
    paidMoreThanTheOther: { centsAContract: 1, from: 2, days: 1 },
    bothTookAtOnce: { centsAContract: 1, from: 2 },
    waitedPercentOfContracts: { thisBot: 0, theOther: 0 },
    pairsByDay: [{ pairs: 2, moments: 1, sumOfCents: 2 }],
    ...{ atMostCents: 0.3, isWithin: null },
    onlyThisBotMade: { trades: 0 },
    onlyTheOtherMade: { trades: 0 },
  })
})

it("holds the two paces of one rule side by side by the window, also where only one traded", async () => {
  await trade("paper", 80, [ETHER], ENTRIES_BY_TURN)
  await trade("real", 80, [ETHER, BITCOIN], ENTRIES_BY_CHANGE)
  // Both watched four windows, and the slow one a fifth.
  const watched = ["KXSOL15M-W2-00", "KXSOL15M-W3-00", "KXSOL15M-W4-00"]
  const end = BEGAN + 14 * MINUTE
  for (const [side, tickers] of [
    ["real", [ETHER, BITCOIN, ...watched.slice(0, 2)]],
    ["paper", [ETHER, BITCOIN, ...watched]],
  ] as const)
    await turnHourOf({ ...OWNER, side }, end).save(
      tools.store,
      mergeTurns(
        { runs: {} },
        tickers.map((ticker, n) => ({
          ...{ runId: "r", leg: null, ticker, outcome: "fair" },
          turn: end + Math.max(0, n - 1) * 15 * MINUTE,
        }))
      )
    )
  const { windowByWindow } = await looked({ bot: "real", against: "paper" })
  expect(windowByWindow).toMatchObject({
    ...{ windows: 4, momentsOfClose: 3, withoutResultYet: 0, bothBought: 1 },
    onlyThisBotBought: { windows: 1, madeDollars: 2 },
    onlyTheOtherBought: { windows: 0, madeDollars: 0 },
    thisBot: { windowsBought: 2, paidCentsAContract: 80, madeDollars: 4 },
    theOther: { windowsBought: 1, stakeDollarsAWindow: 8, madeDollars: 2 },
    madeMoreThanTheOther: { centsAWindow: 50 },
  })
})

it("holds a rule that waits for its minute against the same one that does not, by the window", async () => {
  const waits = findVersion("learned-odds@14")!.rule
  await trade("paper", 80, [ETHER], RULE)
  await trade("real", 79, [ETHER], waits)
  for (const side of ["real", "paper"] as const)
    await turnHourOf({ ...OWNER, side }, BEGAN + 14 * MINUTE).save(
      tools.store,
      mergeTurns({ runs: {} }, [
        {
          ...{ runId: "r", leg: null, ticker: ETHER, outcome: "fair" },
          turn: BEGAN + 14 * MINUTE,
        },
      ])
    )
  for (const [bot, against, paid] of [
    ["real", "paper", 79],
    ["paper", "real", 80],
  ] as const) {
    const { windowByWindow } = await looked({ bot, against })
    expect(windowByWindow).toMatchObject({
      ...{ windows: 1, bothBought: 1 },
      thisBot: { windowsBought: 1, paidCentsAContract: paid },
    })
  }
})

it("keeps the price after a signal from an agent where it is sealed, and of a series of no coin from everybody", async () => {
  await trade("paper", 81, [HOURLY, BITCOIN, CURRENCY])
  const seen = async (caller: "agent" | "person") => {
    const read = await readLook(
      { ...(await tools.bot("paper")), caller },
      { from: null, to: null, against: null }
    )
    if (!read.ok) throw new Error(read.refusal.error)
    return { told: read.value.all.gain3m?.count, waiting: read.value.waiting }
  }
  expect(await seen("agent")).toEqual({
    ...{ told: 1, waiting: ["KXBTC15M", "KXEURUSD15M"] },
  })
  expect(await seen("person")).toEqual({ told: 2, waiting: ["KXEURUSD15M"] })
})

it("has nothing of other days and nothing of a run that was deleted", async () => {
  const id = await trade("paper", 80)
  const day = dayOf(TODAY - DAY)
  expect(await looked({ from: day, to: day })).toMatchObject({
    ...{ daysTraded: 1, days: [], luckDoesAsWellPercent: null },
    all: { orders: 0 },
  })
  expect(await deleteWholeRun(database.db, OWNER, id)).toBe(true)
  expect(await looked()).toMatchObject({ daysTraded: 0, runs: [], days: [] })
})

it("says so when nobody can look at the days", async () => {
  const bad = { ok: false, refusal: { reason: "bad_request" } }
  expect(await ask({ to: "2026-02-31" })).toMatchObject(bad)
  expect(await ask({ from: "2026-02-03", to: "2026-02-01" })).toMatchObject(bad)
  expect(await ask({ from: "2026-01-01", to: "2026-02-15" })).toMatchObject(bad)
  tools = testTools()
  expect(await ask()).toMatchObject({
    ...{ ok: false, refusal: { reason: "no_database" } },
  })
})
