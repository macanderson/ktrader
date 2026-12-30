import type { Db, DocumentStore } from "@ktrader/db"
import {
  flushJournal,
  listPredictions,
  memoryStore,
  recordMinute,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { outcome, prediction } from "@ktrader/db/testing/samples"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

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
    "delete from ktrader.predictions; delete from ktrader.outcomes; delete from ktrader.packed_days;"
  )
})

const repair = (
  at: number,
  openDb: () => Promise<Db | null> = () => Promise.resolve(db),
  more: Partial<Parameters<typeof runRepair>[0]> = {}
) =>
  runRepair({
    store,
    clock: clockAt(at),
    deadline: at + 120_000,
    openDb,
    ...more,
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

describe("the old days of the journal", () => {
  const KEEP = 32
  const [FIRST, SECOND, THIRD] = [0, 1, 2].map((n) => CLOSE + n * DAY)
  /** When the second of these days ended 32 days ago. */
  const DUE = Date.UTC(2026, 11, 30) + KEEP * DAY
  const makeRoom = (at: number, more: Parameters<typeof repair>[2] = {}) =>
    repair(at, undefined, { keepDays: KEEP, ...more })
  const left = async (): Promise<string[]> =>
    (
      await test.postgres.query<{ ticker: string }>(
        "select ticker from ktrader.predictions order by ts"
      )
    ).rows.map(({ ticker }) => ticker)
  const inJournal = async (): Promise<string[]> =>
    (await listPredictions(db, store)).rows.map(
      ({ prediction: { ticker } }) => ticker
    )

  beforeEach(async () => {
    for (const [ticker, closeTs] of [
      ["ONE", FIRST],
      ["TWO", SECOND],
      ["THREE", THIRD],
    ] as const)
      await predict(ticker, closeTs)
    await flushJournal(store, THIRD! + MINUTE, () => Promise.resolve(db))
  })

  it("stay in the database until somebody says how many are enough", async () => {
    vi.stubEnv("JOURNAL_KEEP_DAYS", "")
    const { did } = await repair(DUE + 90 * DAY)
    expect(did).toMatchObject({ packed: [], packProblem: null })
    expect(await left()).toEqual(["ONE", "TWO", "THREE"])

    vi.stubEnv("JOURNAL_KEEP_DAYS", String(KEEP))
    expect((await repair(DUE)).did.packed).toEqual(["2026-12-28", "2026-12-29"])
    vi.unstubAllEnvs()
  })

  it("move to file storage when they are old enough, and every reader still has them", async () => {
    const before = await inJournal()
    expect((await makeRoom(DUE - DAY - 1)).did.packed).toEqual([])
    // Nothing is left to look for, and that is no reason to stop here.
    expect((await makeRoom(DUE - 1)).did.packed).toEqual(["2026-12-28"])
    const report = await makeRoom(DUE)
    expect(report).toMatchObject({ left: null, did: { state: "up_to_date" } })
    expect(report.failed).toBeUndefined()
    expect(report.did.packed).toEqual(["2026-12-29"])
    expect(await left()).toEqual(["THREE"])
    expect(await inJournal()).toEqual(before)
  })

  it("wait until their missing results were looked for", async () => {
    // The journal could not be copied: what waits in it is not looked for yet.
    await predict("WAITS", FIRST! + HOUR)
    const waiting = await makeRoom(DUE)
    expect(waiting.did).toMatchObject({ contracts: 1, packed: [] })
    await flushJournal(store, DUE, () => Promise.resolve(db))
    const { did } = await makeRoom(DUE + HOUR)
    expect(did).toMatchObject({
      contracts: 3,
      packed: ["2026-12-28", "2026-12-29"],
    })
  })

  it("go on in the next run when there is no time, and say so", async () => {
    // Enough for the search, and not for another day.
    const report = await makeRoom(DUE, { deadline: DUE + 30_000 })
    expect(report.did).toMatchObject({ state: "up_to_date", packed: [] })
    expect(report.left).toMatch(/^There are more old days to move/)
    expect(await left()).toEqual(["ONE", "TWO", "THREE"])
  })

  it("make the job fail in every run when their space cannot be used again", async () => {
    // A login that may read and write rows, and no more.
    await test.postgres.exec(`
      create role writer;
      grant usage on schema ktrader to writer;
      grant select, insert, update, delete on all tables in schema ktrader to writer;
      set session authorization writer;`)
    try {
      const first = await makeRoom(DUE)
      expect(first.did.packed).toEqual(["2026-12-28", "2026-12-29"])
      // Also in the hours in which there is no day to move.
      const second = await makeRoom(DUE + HOUR)
      expect(second.did.packed).toEqual([])
      for (const { failed, did } of [first, second]) {
        expect(did.packProblem).toContain("to writer")
        expect(failed).toBe(
          `Making room in the database failed. ${did.packProblem}`
        )
      }
      // Without the setting nothing leaves, and nobody has to do anything.
      expect((await makeRoom(DUE + HOUR, { keepDays: null })).failed).toBe(
        undefined
      )
    } finally {
      await test.postgres.exec("set session authorization postgres")
    }
    expect((await makeRoom(DUE + HOUR)).failed).toBeUndefined()
  })

  it("stay where they are when they cannot be saved, and the job has failed", async () => {
    const report = await makeRoom(DUE, {
      store: {
        ...store,
        compareAndSwap: (name, ...rest) =>
          name.startsWith("journal-packed/2026-12-29")
            ? Promise.reject(new Error("No room."))
            : store.compareAndSwap(name, ...rest),
      },
    })
    expect(report.failed).toBe("Making room in the database failed. No room.")
    expect(report.did).toMatchObject({
      state: "up_to_date",
      problem: null,
      packed: ["2026-12-28"],
    })
    expect(await left()).toEqual(["TWO", "THREE"])
  })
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
