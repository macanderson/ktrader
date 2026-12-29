import type { Db, DocumentStore } from "@ktrader/db"
import { flushJournal, memoryStore, recordMinute } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { outcome, prediction } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { runRepair } from "./repair"
import { readResultsState } from "./results"
import { blobLike } from "./testing/market"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** When the contracts of these tests closed. */
const CLOSE = Date.UTC(2026, 11, 28, 17, 15)

const clockAt = (ts: number): Clock => ({ ...systemClock, now: () => ts })

let test: TestDatabase
let db: Db
let store: DocumentStore
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(async () => {
  store = blobLike()
  await test.postgres.exec(
    "delete from ktrader.predictions; delete from ktrader.outcomes;"
  )
})

const repair = (
  at: number,
  openDb: () => Promise<Db | null> = () => Promise.resolve(db)
) =>
  runRepair({
    store,
    clock: clockAt(at),
    deadline: at + 120_000,
    openDb,
  })

/** One prediction five minutes before the close, in the journal. */
const predict = (ticker: string, closeTs = CLOSE): Promise<unknown> =>
  recordMinute(store, closeTs - 5 * MINUTE, {
    predictions: [
      prediction({
        ticker,
        eventTicker: `${ticker}-E`,
        ts: closeTs - 5 * MINUTE,
        closeTs,
      }),
    ],
  })

describe("runRepair", () => {
  it("puts contracts without a result back on the minute job's list, once", async () => {
    await predict("LOST")
    await predict("FOUND")
    await recordMinute(store, CLOSE, {
      outcomes: [outcome({ ticker: "FOUND", closeTs: CLOSE })],
    })
    await flushJournal(store, CLOSE + MINUTE, () => Promise.resolve(db))

    // Within the first day the minute job is still at it.
    const early = await repair(CLOSE + DAY - 1)
    expect(early.did).toMatchObject({ state: "up_to_date", contracts: 0 })
    expect((await readResultsState(store)).events).toEqual([])

    const at = CLOSE + DAY
    const report = await repair(at)
    expect(report).toMatchObject({
      job: "repair",
      missing: [],
      left: null,
      did: {
        state: "up_to_date",
        through: CLOSE,
        events: 1,
        contracts: 1,
        problem: null,
      },
    })
    expect(report.failed).toBeUndefined()
    expect((await readResultsState(store)).events).toEqual([
      {
        eventTicker: "LOST-E",
        closeTs: CLOSE,
        open: ["LOST"],
        average: [],
        tapes: [],
        nextTs: at,
      },
    ])

    // Every contract gets one more chance, not one an hour for ever.
    expect((await repair(at + HOUR)).did).toMatchObject({ contracts: 0 })
  })

  it("does not pass over predictions that are not in the database yet", async () => {
    await predict("LATE")
    // The journal could not be copied for more than a day.
    const waiting = await repair(CLOSE + 2 * DAY)
    expect(waiting.did).toMatchObject({
      state: "up_to_date",
      through: CLOSE - 5 * MINUTE,
      contracts: 0,
    })
    await flushJournal(store, CLOSE + 2 * DAY, () => Promise.resolve(db))
    const copied = await repair(CLOSE + 2 * DAY + HOUR)
    expect(copied.did).toMatchObject({ events: 1, contracts: 1 })
  })

  it("has failed when the database does not answer, and tries the same days again", async () => {
    await predict("LOST")
    await flushJournal(store, CLOSE + MINUTE, () => Promise.resolve(db))
    const report = await repair(CLOSE + DAY, () =>
      Promise.reject(new Error("No connection."))
    )
    expect(report.did.state).toBe("behind")
    expect(report.failed).toBe(
      "Missing results could not be looked for. No connection."
    )
    expect((await repair(CLOSE + DAY + HOUR)).did.contracts).toBe(1)
  })

  it("says what is missing when nothing is connected", async () => {
    const without = await repair(CLOSE + DAY, () => Promise.resolve(null))
    expect(without).toMatchObject({
      missing: ["database"],
      did: { state: "no_database" },
    })
    store = memoryStore()
    expect((await repair(CLOSE + DAY)).did.state).toBe("no_file_storage")
  })
})
