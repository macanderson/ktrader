/** What came of a change, from the runs, fills and signals of a bot in a real database and a store. All of it is made up. */
import { planFor, type SignalEntry, type SignalLine } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { CENT, CONTRACT, DOLLAR } from "@ktrader/core/units"
import {
  appendSignals,
  chainSignal,
  deleteWholeRun,
  NO_SIGNALS,
  saveBotHistory,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, order, outcome, run } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { botStatus, OWNER, type TestTools, testTools } from "../testing/tools"
import { withWhy } from "../testing/invoke"

import { changeResults } from "./change-results"
import { invoke } from "./invoke"

const DAY = 24 * 60 * 60_000
const CHANGE = Date.UTC(2026, 11, 20)
const PAPER = { ...OWNER, side: "paper" } as const
const RULE = findVersion("late-favorite@1")?.rule
if (!RULE) throw new Error("The catalog has no late-favorite@1.")
const PLAN = planFor(RULE)
const BEFORE = newRunId(false, CHANGE - DAY)
const AFTER = newRunId(false, CHANGE + DAY)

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
  tools.clock.now = CHANGE + 2 * DAY
})

interface Trade {
  runId: string
  ts: number
  isWon: boolean
  /** The account in dollars when it was bought. Null for a bot that writes none down. */
  worth: number | null
}

/** Each trade is ten contracts at 50 cents without a fee, so it makes or loses $5. */
async function traded(trades: readonly Trade[]): Promise<void> {
  const entries: SignalEntry[] = []
  for (const [at, { runId, ts, isWon, worth }] of trades.entries()) {
    const ticker = `KXETH15M-W${String(at)}-00`
    const clientId = `${runId}-${ticker}-1`
    const [price, qty] = [50 * CENT, 10 * CONTRACT]
    const line: SignalLine = {
      ...{ kind: "signal", ts: ts - 1, runId, ticker, side: "yes" },
      ...{ closeTs: ts + 60_000, reason: "Cheap." },
      quote: { ts, bid: 49 * CENT, bidQty: qty, ask: price, askQty: qty },
      ...{ book: null, model: null, blended: null, index: null },
      ...(worth !== null && { worth: worth * DOLLAR }),
      order: { clientId, book: "bid", price, qty, expiresTs: ts + 2_000 },
      refused: null,
    }
    entries.push(chainSignal(entries.at(-1) ?? NO_SIGNALS, line))
    await saveBotHistory(database.db, OWNER, {
      run: run({
        ...{ id: runId, plan: PLAN },
        startedTs: runId === BEFORE ? CHANGE - DAY : CHANGE + DAY,
        endedTs: runId === BEFORE ? CHANGE + DAY : CHANGE + 2 * DAY,
      }),
      orders: [order({ clientId, ticker, createdTs: ts })],
      fills: [fill({ id: clientId, clientId, ticker, price, qty, fee: 0, ts })],
    })
    await database.db.insert(outcomes).values({
      ...outcome({
        ticker,
        seriesTicker: "KXETH15M",
        result: isWon ? "yes" : "no",
      }),
      recordedTs: ts + 60_000,
    })
  }
  await appendSignals(tools.store, PAPER, entries)
  const { seq, hash } = entries.at(-1) ?? NO_SIGNALS
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    signals: { seq, hash },
  })
}

const resultOf = async (ts = CHANGE) => {
  const changed = [{ ts, bot: { id: "paper", side: "paper" as const } }]
  const context = { db: database.db, store: tools.store, viewer: OWNER }
  const [one] = await changeResults(changed, { ...context, now: tools.now() })
  return one
}

const HOUR = DAY / 24
const TRADES: Trade[] = [
  // From before the change, so it has nothing to do with it.
  { runId: BEFORE, ts: CHANGE - HOUR, isWon: true, worth: 20 },
  { runId: BEFORE, ts: CHANGE + HOUR, isWon: true, worth: 50 },
  { runId: BEFORE, ts: CHANGE + 2 * HOUR, isWon: true, worth: 55 },
  { runId: BEFORE, ts: CHANGE + 3 * HOUR, isWon: false, worth: 60 },
  { runId: AFTER, ts: CHANGE + DAY + HOUR, isWon: true, worth: 50 },
]

it("is the growth of the account over every run since the change", async () => {
  await traded(TRADES)
  const one = await resultOf()
  // $5 on $50 in each of the two runs: 10%, twice in two days.
  expect(one?.percentADay).toBeCloseTo(10, 6)
  expect(one).toMatchObject({ days: 2, trades: 4 })
})

it("says nothing within a day of the change, and counts a week at most", async () => {
  await traded(TRADES)
  tools.clock.now = CHANGE + DAY - 1
  expect(await resultOf()).toBeNull()
  tools.clock.now = CHANGE + 30 * DAY
  expect(await resultOf()).toMatchObject({ days: 7, trades: 4 })
  // Of a change eight days before, only the trade before `CHANGE` was within its week.
  expect(await resultOf(CHANGE - 7 * DAY)).toMatchObject({ trades: 1 })
})

it("never guesses what an account was worth", async () => {
  await traded([{ runId: BEFORE, ts: CHANGE + HOUR, isWon: true, worth: null }])
  expect(await resultOf()).toBeNull()
})

it("is no growth for a bot that did not trade", async () => {
  expect(await resultOf()).toEqual({ percentADay: 0, days: 2, trades: 0 })
})

it("counts nothing of a run that was deleted", async () => {
  await traded(TRADES)
  await deleteWholeRun(database.db, OWNER, AFTER)
  expect(await resultOf()).toMatchObject({ trades: 3 })
})

it("stands beside what the agent expected, and on no change without an expectation", async () => {
  const asker = {
    viewer: OWNER,
    tools,
    via: "cli",
    conversation: null,
  } as const
  tools.clock.now = CHANGE
  const stop = { bot: "paper", expectedPercentADay: 2 }
  await writeBotStatus(tools.store, PAPER, botStatus("paper"))
  const made = await invoke("bot_stop", withWhy("bot_stop", stop), asker)
  expect(made.ok).toBe(true)
  await traded(TRADES)
  tools.clock.now = CHANGE + 2 * DAY
  const answer = await invoke("changes_list", { most: 50 }, asker)
  const { changes } = (answer.ok ? answer.value.value : {}) as {
    changes: { what: string; since: object | null }[]
  }
  expect(changes.filter(({ since }) => since !== null)).toMatchObject([
    { what: "Stop the bot", expectedPercentADay: 2, since: { trades: 4 } },
  ])
  tools.openDb = () => Promise.reject(new Error("down"))
  expect(await invoke("changes_list", { most: 50 }, asker)).toMatchObject({
    value: {
      value: {
        problems: [expect.stringMatching(/^The database did not answer/)],
      },
    },
  })
})
