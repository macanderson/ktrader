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
  studyFileOf,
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

import { strategyName } from "../../app/bot/words"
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
const hashOf = (id: string): string => {
  const hash = findVersion(id)?.hash
  if (hash === undefined) throw new Error(`The catalog has no ${id}.`)
  return hash
}
const LATE_FAVORITE = strategyName(hashOf(VERSION))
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

/** The bot bought ten contracts of YES at 50 cents in the first window of each series, with $100. The times of each order are made up. */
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
    const sentTs = ts + 200
    lines.push({
      ...{ kind: "order", ts: sentTs + 90, signal: lines.length, clientId },
      ...{ status: "filled", filledQty: qty, error: null },
      times: {
        ...{ indexTs: ts - 500, indexHeardTs: ts - 200 },
        ...{ sentTs, answeredTs: sentTs + 80 },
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
          indexToOrder: time(700),
          ofThatTheBot: time(400),
          orderToAnswer: time(80),
        },
        tooSlow: null,
      },
    })
  })

  it("says why a strategy without turns bought nothing, by what the bot saw in that minute", async () => {
    const markets = [{ series: ETHER, share: 1 }]
    const leg = { id: "a", rule: RULE!, markets }
    await saveBotHistory(database.db, OWNER, {
      run: run({
        ...{ id: RUN, startedTs: momentOf(0, -HOUR), endedTs: momentOf(1) },
        plan: { kind: "set", legs: [leg] },
      }),
      ...{ orders: [], fills: [] },
    })
    type Missed = { cause: string; signals: number; assumed: number }
    const missedOf = async (): Promise<Missed[]> => {
      const { parts } = await captured({ day: DAY })
      const own = (parts as { strategy: string; missed: Missed[] }[]).find(
        ({ strategy }) => strategy === LATE_FAVORITE
      )
      return own?.missed ?? []
    }
    // A bot from before it kept such looks.
    const before = await missedOf()
    expect(before).toMatchObject([{ cause: "filtered_out" }])
    expect(before[0]?.assumed).toBe(before[0]?.signals)
    expect(before[0]?.signals).toBeGreaterThan(0)
    // One look a minute at each window, in all of which no price of the coin could be vouched for.
    const notes = windows(ETHER).flatMap(({ ticker, openTs }) =>
      Array.from({ length: 15 }, (_, minute) => ({
        ...{ kind: "turn", ts: openTs + minute * MINUTE + 400, runId: RUN },
        ...{ leg: leg.id, ticker, outcome: null, words: "no_odds" },
        reading: { why: "no signal", needed: null, sides: [] },
        input: { entries: 0, heldQty: 0, openOrders: 0 },
      }))
    )
    await tools.store.write(
      studyFileOf(PAPER, momentOf(0, HOUR)),
      notes.map((note) => JSON.stringify(note)).join("\n")
    )
    expect(await missedOf()).toMatchObject([
      { cause: "no_model", signals: before[0]?.signals, assumed: 0 },
    ])
  })

  it("has the strategies that no bar a minute can answer, says why, and counts only tested odds", async () => {
    const found = await captured({ day: DAY })
    const named = found.strategiesNotReplayed as Record<string, unknown>[]
    const of = (id: string) =>
      named.find(({ strategy }) => strategy === strategyName(hashOf(id)))
    for (const id of ["follow-bitcoin@1", "both-sides@1"])
      expect(of(id)).toMatchObject({
        why: expect.stringContaining("one price every 60 seconds") as string,
        ...{ signalsTheBotWroteDown: 0, taken: 0, takenDollars: 0 },
      })
    expect(of("big-orders@1")?.why).toContain("how large orders were")
    // Nobody has learned anything in this store, so no market counts as priced.
    expect(found.coverage).toMatchObject({
      ...{ marketsWithTrades: 4, marketsPriced: 0, percent: 0 },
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
