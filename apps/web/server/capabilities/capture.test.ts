/** What an agent reads of a day: the runs, fills, turns and signals of a bot from a real database and a store, beside a made-up saved day. */
import { planFor } from "@ktrader/core"
import type { SignalEntry, SignalLine } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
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
import { DATASETS } from "@ktrader/live/jobs/history"
import { keepNewsDays } from "@ktrader/live/news-days"
import { momentOf, windowsOf } from "@ktrader/live/testing/candidate-days"
import { saveDays } from "@ktrader/live/testing/gap-days"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { botStatus, NOW, OWNER, testTools } from "../testing/tools"
import type { TestTools } from "../testing/tools"

import { invoke } from "./invoke"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const PAPER = { ...OWNER, side: "paper" } as const
const VERSION = "late-favorite@1"
const RULE = findVersion(VERSION)?.rule
if (!RULE) throw new Error(`The catalog has no ${VERSION}.`)
/** The made-up day `BEGIN` of the saved days. */
const DAY = new Date(momentOf(0)).toISOString().slice(0, 10)
const RUN = newRunId(false, momentOf(0, -HOUR))
const nameOf = (series: string, closeTs: number): string =>
  `${series}-W${closeTs / MINUTE}-00`
const [ETHER, BITCOIN] = ["KXETH15M", "KXBTC15M"]
/** Even for nine minutes, then a clear favourite for one, and then as good as sure: whoever bought it in its minute has won. `below` is under the offer. */
const column = (below = 0) =>
  Uint16Array.from(
    { length: 15 },
    (_, bar) => ((bar < 9 ? 50 : bar === 9 ? 72 : 96) - below) * CENT
  )
const windows = (series: string) =>
  windowsOf(0, 4, {
    ...{ high: column(), bid: column(1), ask: column() },
  }).map((one) => ({
    ...one,
    ticker: nameOf(series, one.closeTs),
    result: "yes" as const,
  }))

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
  const id = DATASETS.find(({ series }) => series === ETHER)?.id ?? ""
  await saveDays(tools.store, id, [windows(ETHER)])
  // The calendar of that day, without any news. Most published strategies go by it.
  await keepNewsDays(tools.store, momentOf(0, -HOUR), [])
})

/** The bot bought ten contracts of YES at 50 cents in the first window of each series, with $100. Each order left 1,060 ms after the second of its index and was answered 24 ms later. */
async function trade(): Promise<void> {
  const lines: SignalLine[] = []
  for (const series of [ETHER, BITCOIN]) {
    const [first] = windows(series)
    if (!first) throw new Error("There is a window.")
    const { ticker, openTs, closeTs } = first
    const ts = openTs + 5 * MINUTE
    const clientId = `${RUN}-${ticker}-1`
    const [price, qty] = [50 * CENT, 10 * CONTRACT]
    lines.push({
      ...{ kind: "signal", ts, runId: RUN, ticker, closeTs, side: "yes" },
      reason: "Cheap.",
      quote: { ts, bid: 49 * CENT, bidQty: qty, ask: price, askQty: qty },
      ...{ book: null, model: null, blended: null, index: null },
      worth: 100 * DOLLAR,
      order: { clientId, book: "bid", price, qty, expiresTs: ts + 2_000 },
      refused: null,
    })
    const sentTs = ts + 60
    lines.push({
      ...{ kind: "order", ts: sentTs + 30, signal: lines.length, clientId },
      ...{ status: "filled", filledQty: qty, error: null },
      times: {
        ...{ indexTs: ts - 1_000, indexHeardTs: ts - 900 },
        ...{ sentTs, answeredTs: sentTs + 24 },
      },
    })
    await saveBotHistory(database.db, OWNER, {
      run: run({
        ...{ id: RUN, startedTs: momentOf(0, -HOUR), plan: planFor(RULE!) },
        endedTs: momentOf(1),
      }),
      orders: [order({ clientId, ticker, createdTs: ts })],
      fills: [fill({ id: clientId, clientId, ticker, price, qty, fee: 0, ts })],
    })
    await database.db.insert(outcomes).values({
      ...outcome({ ticker, seriesTicker: series, result: "yes" }),
      recordedTs: NOW,
    })
  }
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

const ask = (input: object = {}) =>
  invoke(
    "bot_capture",
    { bot: "paper", ...input },
    { viewer: OWNER, tools, via: "app", conversation: "talk" }
  )
async function captured(input: object = {}): Promise<Record<string, unknown>> {
  const read = await ask(input)
  if (!read.ok || read.value.kind !== "done")
    throw new Error(read.ok ? "No answer." : read.refusal.error)
  return read.value.value as Record<string, unknown>
}

describe("bot_capture", () => {
  it("answers with the growth beside its goal, and with what became of every signal", async () => {
    await trade()
    const found = await captured({ day: DAY })
    // $5 on Ether and $5 on Bitcoin, which close together and are two results, each with $100 before it.
    expect(found.growth).toMatchObject({
      ...{ percentADay: 10.3, results: 2, resultsWithoutAccountValue: 0 },
      ...{ madeDollars: 10, goalLog: 0.486 },
      strategies: [{ results: 2 }],
    })
    const { signals, taken, missed } = found.capture as {
      signals: number
      taken: number
      missed: { signals: number }[]
    }
    expect(taken).toBe(1)
    expect(missed.reduce((sum, one) => sum + one.signals, taken)).toBe(signals)
    expect(found.ownTradesElsewhere).toEqual([
      {
        ...{ series: BITCOIN, why: "sealed", trades: 1, unsettled: 0 },
        madeDollars: 5,
      },
    ])
    expect(JSON.stringify(found)).not.toContain(`${BITCOIN}-`)
    // The sealed series is in no time either.
    const time = (ms: number) => ({
      ...{ orders: 1, middleMs: ms, slowestTenthMs: ms },
    })
    expect(found.capture).toMatchObject({
      orderDelays: {
        taken: {
          ordersTimed: 1,
          indexToOrder: time(1_060),
          ofThatTheBot: time(960),
          orderToAnswer: time(24),
        },
        tooSlow: null,
      },
    })
  })

  it("lists the signals of a cause, and no more than asked for", async () => {
    const cause = "not_watched"
    const found = await captured({ day: DAY, cause, most: 2 })
    // No bot ran, so this is the cause of all.
    expect(found.capture).toMatchObject({ taken: 0, missed: [{ cause }] })
    expect(found.signals).toHaveLength(2)
    expect(found.signalsNotShown).toBeGreaterThan(0)
    expect(found.parts).toMatchObject([{ taken: 0 }, { taken: 0 }])
    expect(await captured({ day: DAY, cause: "no_cash" })).toMatchObject({
      ...{ signals: [], signalsNotShown: 0 },
    })
  })

  it("has nothing of a run that was deleted", async () => {
    const none = await captured({ day: DAY })
    await trade()
    const kept = mergeTurns({ runs: {} }, [
      {
        ...{ runId: RUN, leg: null, ticker: nameOf(ETHER, momentOf(0)) },
        ...{ turn: momentOf(0), outcome: "no_odds" as const },
      },
    ])
    await turnHourOf(PAPER, momentOf(0)).save(tools.store, kept)
    expect(await captured({ day: DAY })).not.toEqual(none)
    expect(await deleteWholeRun(database.db, OWNER, RUN)).toBe(true)
    expect(await captured({ day: DAY })).toEqual(none)
  })

  it("says so when there is no saved day, no such day and no database", async () => {
    expect(await ask()).toMatchObject({
      ...{ ok: false, refusal: { reason: "not_ready" } },
    })
    expect(await ask({ day: "2026-02-31" })).toMatchObject({
      ...{ ok: false, refusal: { reason: "bad_request" } },
    })
    tools = testTools()
    expect(await ask({ day: DAY })).toMatchObject({
      ...{ ok: false, refusal: { reason: "no_database" } },
    })
  })
})
