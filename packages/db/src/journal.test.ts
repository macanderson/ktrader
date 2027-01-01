import { readFileSync } from "node:fs"

import type { Prediction, SavedPick } from "@ktrader/core"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import { type Db, ensureSchema } from "./client"
import {
  flushJournal,
  isNearlyFull,
  journalLimit,
  listUnresolved,
  type Minute,
  oldestUncopied,
  readArchivedHour,
  readJournalState,
  readMinutes,
  recordMinute,
  spaceInWords,
} from "./journal"
import {
  type Around,
  openTestDatabase,
  type TestDatabase,
} from "./testing/database"
import {
  newsItem,
  NOW,
  outcome,
  prediction,
  tierResult,
  whaleOrder,
} from "./testing/samples"

const MINUTE = 60_000
const QUARTER = 15 * MINUTE
const HOUR = 60 * MINUTE

const anyNumber = expect.any(Number) as unknown

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})

const EMPTY: Minute = {
  predictions: [],
  outcomes: [],
  tierResults: [],
  whaleOrders: [],
  news: [],
}

const PICK: SavedPick = {
  finish: "yes",
  side: "no",
  buyUpTo: 4_000,
  sellFrom: 4_700,
  confidence: "margin",
}

const names = async (prefix = "") =>
  (await store.list(prefix)).documents.map((document) => document.name)

describe("recordMinute", () => {
  const minute: Partial<Minute> = {
    predictions: [prediction(), prediction({ ticker: "TEST-B" })],
    outcomes: [outcome({ ticker: "TEST-0" })],
    tierResults: [tierResult("whale"), tierResult("retail")],
    whaleOrders: [whaleOrder()],
    news: [newsItem()],
  }

  it("keeps everything and gives it back", async () => {
    expect(await recordMinute(store, NOW + 59_999, minute)).toEqual({
      rejected: [],
    })
    expect(await names()).toEqual(["journal/2026-12-28/13-15.json"])
    expect(await readMinutes(store, NOW, NOW)).toEqual(minute)
  })

  it("changes nothing the second time, and never edits a prediction", async () => {
    await recordMinute(store, NOW, minute)
    const before = await store.read("journal/2026-12-28/13-15.json")
    await recordMinute(store, NOW, minute)
    const edited = prediction({ model: 0.99, modelVersion: "later" })
    await recordMinute(store, NOW, { predictions: [edited] })
    expect(await store.read("journal/2026-12-28/13-15.json")).toEqual(before)

    const third = prediction({ ticker: "TEST-C" })
    await recordMinute(store, NOW, { predictions: [edited, third] })
    expect((await readMinutes(store, NOW, NOW)).predictions).toEqual([
      ...(minute.predictions ?? []),
      third,
    ])
  })

  it("keeps both when two jobs write the same minute at once", async () => {
    const predictions = ["A", "B", "C", "D", "E"].map((ticker) =>
      prediction({ ticker })
    )
    await Promise.all(
      predictions.map((row) => recordMinute(store, NOW, { predictions: [row] }))
    )
    const saved = await readMinutes(store, NOW, NOW)
    expect(saved.predictions.map((row) => row.ticker).sort()).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
    ])
  })

  it("never stores a reading of the licensed index", async () => {
    await recordMinute(store, NOW, {
      predictions: [
        prediction({ index: 51_234.56, indexSource: "official" }),
        prediction({ ticker: "TEST-B", index: 50_987.65 }),
      ],
    })
    const [name = ""] = await names()
    const saved = Buffer.from((await store.read(name))?.body ?? []).toString()
    expect(saved).toContain("50987.65")
    expect(saved).not.toContain("51234.56")
    const { predictions } = await readMinutes(store, NOW, NOW)
    expect(predictions.map((row) => row.index)).toEqual([null, 50_987.65])
  })

  it("reads a minute from before spot prices were saved as one without, never as zero", async () => {
    const { spot: _spot, ...old } = prediction()
    const later = prediction({ ticker: "TEST-B" })
    const saved = { ...EMPTY, predictions: [old, later] }
    await store.write("journal/2026-12-28/13-15.json", JSON.stringify(saved))
    const { predictions } = await readMinutes(store, NOW, NOW)
    expect(predictions).toEqual([prediction({ spot: null }), later])
  })

  it("keeps a prediction of a series that ktrader has no odds for", async () => {
    const row = prediction({ model: null, blended: null, pick: null })
    await recordMinute(store, NOW, { predictions: [row] })
    expect((await readMinutes(store, NOW, NOW)).predictions).toEqual([row])
  })

  it("leaves out broken rows and saves the rest", async () => {
    const broken: Partial<Prediction>[] = [
      { model: NaN },
      { model: 1.2 },
      { spot: { price: NaN, venue: "kraken", ts: NOW } },
      { features: [1, Infinity] },
      { features: [NaN] },
      { bid: 56.5 },
      { bid: 10_001 },
      { ticker: "" },
      { ticker: "A\0" },
      { closeTs: NaN },
      { featureVersion: 2 ** 31 },
      { verdict: { kind: "wait", reason: "bored" as "closing" } },
      { id: "TEST-A@1" },
      { pick: { ...PICK, buyUpTo: 10_001 } },
      { pick: { ...PICK, confidence: "sure" as "backed" } },
    ]
    const rows = broken.map((row, i) =>
      prediction({ ticker: `BAD-${i}`, ...row })
    )
    const { rejected } = await recordMinute(store, NOW, {
      predictions: [prediction(), ...rows],
      outcomes: [outcome({ volume: NaN }), outcome({ ticker: "TEST-0" })],
      tierResults: [tierResult("mid", { yes: 0.5 }), tierResult("mega")],
      whaleOrders: [whaleOrder({ id: "bad", qty: 2 ** 53 }), whaleOrder()],
      news: [newsItem({ id: "bad", title: "\0" }), newsItem()],
    })
    expect(rejected).toEqual([
      ...rows.map((row) => row.id),
      "TEST-A",
      "TEST-A mid",
      "bad",
      "bad",
    ])
    expect(await readMinutes(store, NOW, NOW)).toEqual({
      predictions: [prediction()],
      outcomes: [outcome({ ticker: "TEST-0" })],
      tierResults: [tierResult("mega")],
      whaleOrders: [whaleOrder()],
      news: [newsItem()],
    })
  })

  it("writes nothing when there is nothing to write", async () => {
    await recordMinute(store, NOW, {})
    await recordMinute(store, NOW, { predictions: [prediction({ model: 2 })] })
    expect(await names()).toEqual([])
  })

  it("reads a minute from before picks were saved as one without picks", async () => {
    const { pick: _pick, ...old } = prediction()
    const saved = { ...EMPTY, predictions: [old] }
    await store.write("journal/2026-12-28/13-15.json", JSON.stringify(saved))
    const { predictions } = await readMinutes(store, NOW, NOW)
    expect(predictions).toEqual([prediction({ pick: null })])

    // Adding to it does not lose it either.
    const later = prediction({ ticker: "TEST-B", pick: PICK })
    await recordMinute(store, NOW, { predictions: [later] })
    expect((await readMinutes(store, NOW, NOW)).predictions).toEqual([
      prediction({ pick: null }),
      later,
    ])
  })

  it("goes on after a damaged document", async () => {
    await store.write("journal/2026-12-28/13-15.json", '{"predictions":[{}]}')
    await recordMinute(store, NOW, minute)
    expect(await readMinutes(store, NOW, NOW)).toEqual(minute)
  })
})

describe("readMinutes", () => {
  it("joins the minutes asked for, both ends included, and skips gaps", async () => {
    for (const at of [-1, 0, 7, 30, 31])
      await recordMinute(store, NOW + at * MINUTE, {
        predictions: [prediction({ ts: NOW + at * MINUTE })],
        news: [newsItem()],
      })
    const found = await readMinutes(store, NOW + 30_000, NOW + 30 * MINUTE)
    expect(found.predictions.map(({ ts }) => (ts - NOW) / MINUTE)).toEqual([
      0, 7, 30,
    ])
    expect(found.news).toEqual([newsItem()])
  })

  it("finds nothing in an empty store or a span that ends before it starts", async () => {
    expect(await readMinutes(store, NOW, NOW + HOUR)).toEqual(EMPTY)
    expect(await readMinutes(store, NOW + HOUR, NOW)).toEqual(EMPTY)
  })
})

describe("the journal's limit", () => {
  // Turbo keeps a variable that it does not name from the tasks that it starts.
  it("reaches what turbo starts", () => {
    const turbo = readFileSync(
      new URL("../../../turbo.json", import.meta.url),
      "utf8"
    )
    const { globalPassThroughEnv } = JSON.parse(turbo) as {
      globalPassThroughEnv: string[]
    }
    expect(globalPassThroughEnv).toContain("JOURNAL_LIMIT_MB")
  })

  it("is a setting, and 900 MB without a usable one", () => {
    expect(journalLimit({ JOURNAL_LIMIT_MB: "8000" })).toBe(8_000_000_000)
    for (const JOURNAL_LIMIT_MB of [undefined, "", " ", "0", "-5", "lots"])
      expect(journalLimit({ JOURNAL_LIMIT_MB })).toBe(900_000_000)
  })

  it("is worth a word from 70% on", () => {
    const at = (usedBytes: number) => ({
      usedBytes,
      limitBytes: 1_000_000_000,
      ts: NOW,
    })
    expect(isNearlyFull(at(699_999_999))).toBe(false)
    expect(isNearlyFull(at(700_000_000))).toBe(true)
    expect(spaceInWords(at(700_000_000))).toBe(
      "The database holds 700 MB of the 1000 MB the journal may fill (70%). At 100% nothing more is copied into it. docs/jobs.md says how to make room."
    )
  })
})

describe("flushJournal", () => {
  let test: TestDatabase
  /** Replaced by the tests that break something. */
  let around: Around = (work) => work()

  beforeAll(async () => {
    test = await openTestDatabase((work) => around(work))
    await ensureSchema(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    around = (work) => work()
    await empty()
  })

  const TABLES = {
    predictions: "ticker, minute",
    outcomes: "ticker",
    tier_results: "ticker, tier",
    whale_orders: "id",
    news_items: "id",
  }
  // Much faster than TRUNCATE for a handful of rows.
  const empty = () =>
    test.postgres.exec(
      Object.keys(TABLES)
        .map((table) => `delete from ktrader.${table};`)
        .join("")
    )
  const open = (): Promise<Db> => Promise.resolve(test.db)
  const count = async (table: string): Promise<number> =>
    (
      await test.postgres.query<{ n: number }>(
        `select count(*)::int as n from ktrader.${table}`
      )
    ).rows[0]?.n ?? 0

  /** Everything in the journal's tables, in a fixed order. */
  const contents = async (): Promise<unknown[][]> =>
    (
      await test.postgres.exec(
        Object.entries(TABLES)
          .map(
            ([table, key]) => `select * from ktrader.${table} order by ${key};`
          )
          .join("")
      )
    ).map(({ rows }) => rows)

  it("does its work once per quarter of an hour and otherwise stays away from the database", async () => {
    const openDb = vi.fn(open)
    const statuses = []
    for (const at of [0, 1, 14, 15, 16]) {
      const now = NOW + at * MINUTE
      await recordMinute(store, now, {
        predictions: [prediction({ ts: now })],
      })
      const { status, copied } = await flushJournal(store, now, openDb)
      statuses.push(`${status} ${copied}`)
    }
    expect(statuses).toEqual([
      "done 1",
      "not_due 0",
      "not_due 0",
      "done 3",
      "not_due 0",
    ])
    expect(openDb).toHaveBeenCalledTimes(2)
    expect(await count("predictions")).toBe(4)
  })

  it("does not wake the database for nothing", async () => {
    const openDb = vi.fn(open)
    await recordMinute(store, NOW, { news: [newsItem()] })
    await flushJournal(store, NOW, openDb)
    const report = await flushJournal(store, NOW + QUARTER, openDb)
    expect(report).toEqual({
      status: "done",
      copied: 0,
      waiting: 0,
      damaged: [],
      space: null,
    })
    expect(openDb).toHaveBeenCalledTimes(1)
  })

  it("lets one of several functions do the work", async () => {
    await recordMinute(store, NOW, { predictions: [prediction()] })
    const openDb = vi.fn(open)
    const reports = await Promise.all(
      [1, 2, 3, 4].map(() => flushJournal(store, NOW, openDb))
    )
    expect(reports.map((report) => report.status).sort()).toEqual([
      "done",
      "not_due",
      "not_due",
      "not_due",
    ])
    expect(openDb).toHaveBeenCalledTimes(1)
  })

  it("copies a document again when rows were added to it later", async () => {
    await recordMinute(store, NOW, { predictions: [prediction()] })
    await flushJournal(store, NOW, open)
    await recordMinute(store, NOW, {
      predictions: [prediction({ ticker: "TEST-B" })],
    })
    const report = await flushJournal(store, NOW + QUARTER, open)
    expect(report.copied).toBe(1)
    expect(await count("predictions")).toBe(2)
  })

  it("lets a later result replace an earlier one, never the reverse", async () => {
    const result = async () =>
      (
        await test.postgres.query(
          "select o.result, t.profit::int from ktrader.outcomes o join ktrader.tier_results t using (ticker)"
        )
      ).rows
    const rows = (yes: boolean): Partial<Minute> => ({
      outcomes: [outcome({ result: yes ? "yes" : "no" })],
      tierResults: [tierResult("whale", { profit: yes ? 1 : -1 })],
    })
    await recordMinute(store, NOW, rows(true))
    await recordMinute(store, NOW + MINUTE, rows(false))
    await flushJournal(store, NOW, open)
    expect(await result()).toEqual([{ result: "no", profit: -1 }])

    // All marks are lost, so the older document is copied again after the newer one.
    await store.remove(["journal-progress.json"])
    await store.remove(["journal/2026-12-28/13-16.json"])
    await flushJournal(store, NOW, open)
    expect(await result()).toEqual([{ result: "no", profit: -1 }])
  })

  it("keeps everything while no database is connected, and copies it later", async () => {
    store = { ...store, kind: "blob" }
    for (let at = 0; at < 40; at++)
      await recordMinute(store, NOW + at * MINUTE, {
        predictions: [prediction({ ts: NOW + at * MINUTE })],
      })
    const later = NOW + 48 * HOUR
    const none = () => Promise.resolve(null)
    expect(await flushJournal(store, later, none)).toEqual({
      status: "no_database",
      copied: 0,
      waiting: 40,
      damaged: [],
      space: null,
    })
    expect(await names("journal/")).toHaveLength(40)

    expect(await flushJournal(store, later + QUARTER, open)).toMatchObject({
      status: "done",
      copied: 40,
      waiting: 0,
    })
    expect(await count("predictions")).toBe(40)
  })

  it("does not fill the memory while nothing can be saved for good", async () => {
    const none = () => Promise.resolve(null)
    for (let at = 0; at < 12 * 60; at++) {
      const now = NOW + at * MINUTE
      await recordMinute(store, now, { predictions: [prediction({ ts: now })] })
      await flushJournal(store, now, none)
    }
    const kept = await names("journal/")
    expect(kept.length).toBeGreaterThanOrEqual(8 * 60)
    expect(kept.length).toBeLessThanOrEqual(8 * 60 + 15)
    expect(kept.at(-1)).toBe("journal/2026-12-29/01-14.json")
  })

  it("tries a database that is down once per quarter, and loses nothing", async () => {
    const openDb = vi.fn(() => Promise.reject(new Error("no connection")))
    const outcomes: string[] = []
    for (let at = 0; at < 30; at++) {
      const now = NOW + at * MINUTE
      await recordMinute(store, now, { predictions: [prediction({ ts: now })] })
      outcomes.push(
        await flushJournal(store, now, openDb).then(
          ({ status }) => status,
          () => "failed"
        )
      )
    }
    expect(openDb).toHaveBeenCalledTimes(2)
    expect(outcomes.filter((outcome) => outcome === "failed")).toHaveLength(2)
    await flushJournal(store, NOW + 30 * MINUTE, open)
    expect(await count("predictions")).toBe(30)
  })

  it("fills a database that came back without its last hours, once its progress is removed", async () => {
    for (let at = 0; at < 3; at++) {
      const now = NOW + at * MINUTE
      await recordMinute(store, now, { predictions: [prediction({ ts: now })] })
    }
    await flushJournal(store, NOW + 15 * MINUTE, open)
    await test.postgres.exec(
      "delete from ktrader.predictions where minute > (select min(minute) from ktrader.predictions)"
    )
    // It takes them for copied.
    await flushJournal(store, NOW + 30 * MINUTE, open)
    expect(await count("predictions")).toBe(1)
    await store.remove(["journal-progress.json"])
    await flushJournal(store, NOW + 31 * MINUTE, open)
    expect(await count("predictions")).toBe(3)
  })

  it("wakes the database at most 96 times on a full day", async () => {
    const openDb = vi.fn(open)
    const midnight = NOW - (NOW % (24 * HOUR))
    let largest = 0
    for (let at = 0; at < 24 * 60; at++) {
      const now = midnight + at * MINUTE + 1_234
      if (at % 15 === 7)
        await recordMinute(store, now, {
          predictions: [prediction({ ts: now })],
        })
      await flushJournal(store, now, openDb)
      largest = Math.max(largest, (await names("journal/")).length)
    }
    // Nothing to copy yet at the very first minute.
    expect(openDb).toHaveBeenCalledTimes(95)
    // Eight hours, and what came in since the last run.
    expect(largest).toBe(8 * 4 + 1)
    await flushJournal(store, midnight + 24 * HOUR, openDb)
    expect(await count("predictions")).toBe(96)
    const saved = await store.read("journal-progress.json")
    const { done } = JSON.parse(Buffer.from(saved?.body ?? []).toString()) as {
      done: object
    }
    expect(Object.keys(done).length).toBeLessThanOrEqual(largest)
  })

  it("moves aside what cannot be used, and carries on", async () => {
    const good = (at: number) =>
      recordMinute(store, NOW + at * MINUTE, {
        predictions: [prediction({ ts: NOW + at * MINUTE })],
      })
    await good(0)
    // Damaged, fine on its own but refused by Postgres, and not one of ours.
    await store.write("journal/2026-12-28/13-16.json", '{"predictions":')
    const twice = { ...outcome(), result: "no" }
    await store.write(
      "journal/2026-12-28/13-17.json",
      JSON.stringify({
        predictions: [prediction({ ticker: "HALF" })],
        outcomes: [outcome(), twice],
        tierResults: [],
        whaleOrders: [],
        news: [],
      })
    )
    await store.write("journal/notes.txt", "hello")
    await good(3)

    const report = await flushJournal(store, NOW + 4 * MINUTE, open)
    expect(report).toEqual({
      status: "done",
      copied: 2,
      waiting: 0,
      damaged: [
        "journal/2026-12-28/13-16.json",
        "journal/2026-12-28/13-17.json",
        "journal/notes.txt",
      ],
      space: { usedBytes: anyNumber, limitBytes: 900_000_000, ts: anyNumber },
    })
    expect(await count("predictions")).toBe(2)
    expect(await count("outcomes")).toBe(0)
    expect(await names("journal-damaged/")).toEqual([
      "journal-damaged/2026-12-28/13-16.json",
      "journal-damaged/2026-12-28/13-17.json",
      "journal-damaged/notes.txt",
    ])
    // Postgres refused this one, but it can be read. So it outlives the folder above.
    const { predictions } = await readArchivedHour(store, NOW)
    expect(predictions.map(({ ticker }) => ticker)).toEqual(["HALF"])
  })

  /** Runs `work` with a database that says it is this big. */
  async function pretending(bytes: number, work: () => Promise<void>) {
    await test.postgres.exec(`
      create schema pretend;
      create function pretend.pg_database_size(name) returns bigint
        language sql as 'select ${bytes}::bigint';
      set search_path = pretend, pg_catalog, public`)
    try {
      await work()
    } finally {
      await test.postgres.exec(
        "set search_path = public; drop schema pretend cascade"
      )
    }
  }

  it("stops writing before the free plan is full", async () => {
    await recordMinute(store, NOW, { predictions: [prediction()] })
    const space = { usedBytes: 900_000_001, limitBytes: 900_000_000, ts: NOW }
    await pretending(space.usedBytes, async () => {
      expect(await flushJournal(store, NOW, open)).toEqual({
        status: "database_full",
        copied: 0,
        waiting: 1,
        damaged: [],
        space,
      })
    })
    expect(await readJournalState(store)).toEqual({ space, copiedTs: null })
    expect(await count("predictions")).toBe(0)
    expect(await flushJournal(store, NOW + QUARTER, open)).toMatchObject({
      status: "done",
      copied: 1,
    })
    expect((await readJournalState(store)).copiedTs).toBe(NOW + QUARTER)
  })

  it("goes by the limit it is given, and remembers how full it was", async () => {
    await recordMinute(store, NOW, { predictions: [prediction()] })
    await pretending(900_000_001, async () => {
      expect(await flushJournal(store, NOW, open, 5_000_000_000)).toMatchObject(
        { status: "done", copied: 1, waiting: 0 }
      )
    })
    expect(await readJournalState(store)).toEqual({
      space: { usedBytes: 900_000_001, limitBytes: 5_000_000_000, ts: NOW },
      copiedTs: NOW,
    })
  })

  it("goes on from progress that was saved without the size", async () => {
    await recordMinute(store, NOW, { predictions: [prediction()] })
    await flushJournal(store, NOW, open)
    const [saved] = (await store.list("journal/")).documents
    await store.write(
      "journal-progress.json",
      JSON.stringify({ window: 0, done: { [saved!.name]: saved!.etag } })
    )
    expect(await readJournalState(store)).toEqual({
      space: null,
      copiedTs: null,
    })
    // What was marked as copied still is.
    expect(await flushJournal(store, NOW + QUARTER, open)).toMatchObject({
      copied: 0,
      waiting: 0,
    })
  })

  describe("oldestUncopied", () => {
    it("is the first minute that is not in the database", async () => {
      expect(await oldestUncopied(store)).toBeNull()
      await recordMinute(store, NOW, { predictions: [prediction()] })
      expect(await oldestUncopied(store)).toBe(NOW)
      await flushJournal(store, NOW, open)
      expect(await oldestUncopied(store)).toBeNull()
      const later = NOW + 3 * MINUTE
      await recordMinute(store, later, {
        predictions: [prediction({ ts: later })],
      })
      expect(await oldestUncopied(store)).toBe(later)
    })
  })

  describe("listUnresolved", () => {
    const closing = (ticker: string, closeTs: number): Prediction =>
      prediction({ ticker, eventTicker: `${ticker}-E`, closeTs })

    it("moves on when one moment closes more contracts than one read holds", async () => {
      const closeTs = NOW + 10 * MINUTE
      const tickers = Array.from(
        { length: 1_001 },
        (_, i) => `T${String(i).padStart(4, "0")}`
      )
      await recordMinute(store, NOW, {
        predictions: tickers.map((ticker) =>
          prediction({ ticker, eventTicker: "BIG-E", closeTs })
        ),
      })
      await flushJournal(store, NOW + 2 * MINUTE, open)
      const page = await listUnresolved(test.db, NOW, closeTs + MINUTE)
      expect(page.through).toBeGreaterThanOrEqual(closeTs)
      expect(page.events.flatMap((event) => event.tickers)).toEqual(tickers)
    })

    it("names every contract with a prediction and no result, once", async () => {
      await recordMinute(store, NOW, {
        predictions: [
          closing("A", NOW + 10 * MINUTE),
          closing("B", NOW + 20 * MINUTE),
          closing("C", NOW + 30 * MINUTE),
          closing("D", NOW + 40 * MINUTE),
        ],
        outcomes: [outcome({ ticker: "B" })],
      })
      await recordMinute(store, NOW + MINUTE, {
        predictions: [
          prediction({
            ticker: "C",
            eventTicker: "C-E",
            closeTs: NOW + 30 * MINUTE,
            ts: NOW + MINUTE,
          }),
        ],
      })
      await flushJournal(store, NOW + 2 * MINUTE, open)
      // After the first moment, and up to and including the last.
      const to = NOW + 30 * MINUTE
      expect(await listUnresolved(test.db, NOW, to)).toEqual({
        events: [
          { eventTicker: "A-E", closeTs: NOW + 10 * MINUTE, tickers: ["A"] },
          { eventTicker: "C-E", closeTs: to, tickers: ["C"] },
        ],
        through: to,
      })
      expect(
        (await listUnresolved(test.db, NOW + 10 * MINUTE, to)).events
      ).toMatchObject([{ eventTicker: "C-E" }])
    })

    it("ends a page that is too full between two closes", async () => {
      const many = (name: string, count: number, closeTs: number) =>
        Array.from({ length: count }, (_, i) =>
          prediction({ ticker: `${name}-${i}`, eventTicker: name, closeTs })
        )
      await recordMinute(store, NOW, {
        predictions: [
          ...many("A", 600, NOW + 10 * MINUTE),
          ...many("B", 600, NOW + 20 * MINUTE),
        ],
      })
      await flushJournal(store, NOW, open)
      const to = NOW + HOUR
      const first = await listUnresolved(test.db, NOW, to)
      expect(first.through).toBe(NOW + 10 * MINUTE)
      expect(first.events).toMatchObject([{ eventTicker: "A" }])
      expect(first.events[0]?.tickers).toHaveLength(600)
      const second = await listUnresolved(test.db, first.through, to)
      expect(second.through).toBe(to)
      expect(second.events[0]?.tickers).toHaveLength(600)
    })
  })

  it("catches up in steps, and deletes no old document before it was copied", async () => {
    for (let at = 0; at < 230; at++)
      await recordMinute(store, NOW + at * MINUTE, {
        predictions: [prediction({ ts: NOW + at * MINUTE })],
      })
    const now = NOW + 48 * HOUR
    const { status, copied, waiting } = await flushJournal(store, now, open)
    expect([status, copied, waiting]).toEqual(["done", 200, 30])
    expect(await names("journal/")).toHaveLength(30)
    expect((await flushJournal(store, now + QUARTER, open)).copied).toBe(30)
    expect(await names("journal/")).toEqual([])
    expect(await count("predictions")).toBe(230)
  })

  it("copies of the many contracts of an hour only the predictions a page reads", async () => {
    const closeTs = NOW + 30 * MINUTE
    const level = (at: number, changes: Partial<Prediction> = {}) =>
      prediction({ kind: "above", ts: NOW + at * MINUTE, closeTs, ...changes })
    const buy: Prediction["verdict"] = {
      kind: "trade",
      side: "yes",
      price: 5_700,
      maxPrice: 5_800,
      edge: 0.05,
      contracts: 3,
    }
    const every: Prediction[] = []
    for (let at = 0; at < 30; at++) {
      const rows = [
        level(at),
        level(at, { ticker: "RANGE", kind: "range" }),
        level(at, { ticker: "WINDOW", kind: "updown" }),
        ...(at === 3 ? [level(at, { ticker: "CALL", verdict: buy })] : []),
      ]
      every.push(...rows)
      await recordMinute(store, NOW + at * MINUTE, { predictions: rows })
    }
    await flushJournal(store, NOW + 30 * MINUTE, open)
    const { rows } = await test.postgres.query<{ ticker: string; at: number }>(
      `select ticker, (minute - ${NOW / MINUTE})::int as at
       from ktrader.predictions where ticker <> 'WINDOW' order by ticker, minute`
    )
    // Five minutes are left at 25, which is scored. The one before it keeps a trace of the contract when that is missing.
    expect(rows).toEqual([
      { ticker: "CALL", at: 3 },
      { ticker: "RANGE", at: 24 },
      { ticker: "RANGE", at: 25 },
      { ticker: "TEST-A", at: 24 },
      { ticker: "TEST-A", at: 25 },
    ])
    expect(await count("predictions")).toBe(30 + 5)

    // What was left out of the database is in the archive once the documents go.
    await flushJournal(store, NOW + 12 * HOUR, open)
    expect(await names("journal/")).toEqual([])
    const kept = [
      ...(await readArchivedHour(store, NOW)).predictions,
      ...(await readArchivedHour(store, NOW + HOUR)).predictions,
    ]
    expect(kept).toEqual(every)
  })

  describe("the archive", () => {
    const at = (minutes: number) => NOW + minutes * MINUTE
    const save = (minutes: number) =>
      recordMinute(store, at(minutes), {
        predictions: [prediction({ ts: at(minutes) })],
        news: [newsItem({ id: `news-${minutes}` })],
      })
    const FILE = "journal-archive/2026-12-28/13.json.gz"

    it("gathers an hour that gets old a quarter at a time in one file", async () => {
      for (const minutes of [0, 14, 15, 44, 45]) await save(minutes)
      await flushJournal(store, at(0) + 8 * HOUR, open)
      expect(await names("journal-archive/")).toEqual([])
      const found = []
      for (const quarter of [1, 2, 3]) {
        await flushJournal(store, at(quarter * 15) + 8 * HOUR, open)
        found.push((await readArchivedHour(store, NOW)).news.length)
      }
      expect(found).toEqual([2, 3, 4])
      expect(await names("journal-archive/")).toEqual([FILE])
      await flushJournal(store, at(60) + 8 * HOUR, open)
      expect(await names()).toEqual([
        FILE,
        "journal-archive/2026-12-28/14.json.gz",
        "journal-progress.json",
      ])
    })

    it("is empty for an hour that has none", async () => {
      expect(await readArchivedHour(store, NOW)).toEqual(EMPTY)
    })

    it("keeps what another run archives at the same moment", async () => {
      await save(0)
      await save(1)
      const other = { hasRun: false }
      const slow: DocumentStore = {
        ...store,
        async read(name) {
          const found = await store.read(name)
          // The other run does all its work between our reading the file and our writing it.
          if (name === FILE && !other.hasRun) {
            other.hasRun = true
            await flushJournal(store, at(15) + 9 * HOUR, open)
          }
          return found
        },
      }
      await flushJournal(slow, at(0) + 9 * HOUR, open)
      expect(other.hasRun).toBe(true)
      expect((await readArchivedHour(store, NOW)).news).toHaveLength(2)
      expect(await names("journal/")).toEqual([])
    })

    /** Fine on its own, but Postgres refuses two results for one contract. */
    const saveRefused = () =>
      store.write(
        "journal/2026-12-28/13-15.json",
        JSON.stringify({
          ...EMPTY,
          outcomes: [outcome(), { ...outcome(), result: "no" }],
          news: [newsItem({ id: "refused" })],
        })
      )

    it("adds to a refused minute that is recorded once more", async () => {
      await saveRefused()
      await flushJournal(store, at(1), open)
      await save(0)
      await flushJournal(store, at(0) + 9 * HOUR, open)
      const { news } = await readArchivedHour(store, NOW)
      expect(news.map(({ id }) => id)).toEqual(["refused", "news-0"])
    })

    it("copies the minutes after a refused one although its file is damaged", async () => {
      await store.write(FILE, "damaged")
      await saveRefused()
      await save(1)
      const report = await flushJournal(store, at(2), open)
      expect(report).toMatchObject({ status: "done", copied: 1 })
      expect(await count("predictions")).toBe(1)
      expect(await names("journal/")).toContain("journal/2026-12-28/13-15.json")
    })

    it("does not write over a damaged file, and keeps the documents", async () => {
      await store.write(FILE, "damaged")
      await save(0)
      await expect(flushJournal(store, at(0) + 9 * HOUR, open)).rejects.toThrow(
        `${FILE} is damaged.`
      )
      expect(await count("predictions")).toBe(1)
      expect(await names("journal/")).toEqual(["journal/2026-12-28/13-15.json"])
      const file = await store.read(FILE)
      expect(Buffer.from(file?.body ?? []).toString()).toBe("damaged")
    })
  })

  it("saves its progress along the way, and stops when the next run has started", async () => {
    for (let at = 0; at < 60; at++)
      await recordMinute(store, NOW + at * MINUTE, {
        predictions: [prediction({ ts: NOW + at * MINUTE })],
      })
    const now = NOW + HOUR
    let next = 0
    const slowly = async () => {
      next = (await flushJournal(store, now + QUARTER, open)).copied
      return test.db
    }
    const { copied } = await flushJournal(store, now, slowly)
    expect([next, copied]).toEqual([60, 25])
    expect(await count("predictions")).toBe(60)
  })

  describe("interrupted at any point", () => {
    /** One document old enough to be deleted, two recent ones, and a damaged one. */
    async function fill(): Promise<void> {
      await recordMinute(store, NOW - 9 * HOUR, {
        predictions: [prediction({ ts: NOW - 9 * HOUR })],
        outcomes: [outcome({ ticker: "TEST-0", result: "no" })],
        tierResults: [tierResult("whale", { ticker: "TEST-0" })],
        whaleOrders: [whaleOrder({ id: "print-0" })],
        news: [newsItem({ id: "news-0" })],
      })
      await store.write("journal/2026-12-28/12-50.json", "damaged")
      await recordMinute(store, NOW - 10 * MINUTE, {
        predictions: [
          prediction({ ts: NOW - 10 * MINUTE }),
          prediction({ ts: NOW - 10 * MINUTE, ticker: "TEST-B" }),
        ],
        outcomes: [outcome({ ticker: "TEST-0", result: "yes" })],
      })
      await recordMinute(store, NOW - MINUTE, {
        predictions: [prediction({ ts: NOW - MINUTE })],
      })
    }
    const everything = async () => ({
      tables: await contents(),
      archived: await readArchivedHour(store, NOW - 9 * HOUR),
      documents: (await names()).filter((n) => n !== "journal-progress.json"),
    })

    /** Counts the steps and breaks one of them, either before it happens or right after, when only its answer is lost. */
    function breakAt(step: number, when: "before" | "after", dies: boolean) {
      let steps = 0
      let dead = false
      const run: Around = async (work) => {
        if (dead) throw new Error("the process is gone")
        steps += 1
        if (steps !== step) return work()
        if (when === "after") await work()
        dead = dies
        throw new Error("interrupted")
      }
      around = run
      const through =
        <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
        (...args: A) =>
          run(() => call(...args))
      const breaking: DocumentStore = {
        kind: store.kind,
        read: through(store.read.bind(store)),
        write: through(store.write.bind(store)),
        compareAndSwap: through(store.compareAndSwap.bind(store)),
        list: through(store.list.bind(store)),
        remove: through(store.remove.bind(store)),
      }
      return {
        flush: () => flushJournal(breaking, NOW, through(open)),
        steps: () => steps,
      }
    }

    it("ends up the same as if nothing had happened", async () => {
      await fill()
      const before = await names()
      const whole = breakAt(Infinity, "before", false)
      expect(await whole.flush()).toMatchObject({
        status: "done",
        copied: 3,
        damaged: ["journal/2026-12-28/12-50.json"],
      })
      const total = whole.steps()
      const expected = await everything()
      expect(expected.tables.map((rows) => rows.length)).toEqual([
        4, 1, 1, 1, 1,
      ])
      expect(expected.archived.predictions).toHaveLength(1)
      expect(expected.archived.news).toHaveLength(1)
      expect(expected.documents).toEqual([
        "journal-archive/2026-12-28/04.json.gz",
        "journal-damaged/2026-12-28/12-50.json",
        "journal/2026-12-28/13-05.json",
        "journal/2026-12-28/13-14.json",
      ])
      // 15 for the store, 1 to connect, 1 for the size, and 3 times BEGIN, inserts, COMMIT.
      expect(total).toBe(15 + 1 + 1 + (5 + 2) + (2 + 2) + (1 + 2))

      let cases = 0
      for (let step = 1; step <= total; step++)
        for (const when of ["before", "after"] as const)
          for (const dies of [false, true]) {
            const where = `step ${step}, ${when}, ${dies ? "dies" : "goes on"}`
            cases += 1
            store = memoryStore()
            await empty()
            await fill()
            const broken = breakAt(step, when, dies)
            await expect(broken.flush(), where).rejects.toThrow()
            around = (work) => work()
            // What Postgres does by itself when a connection is gone.
            await test.postgres.exec("rollback")

            // Whatever has left the store is either in Postgres or was put aside.
            const left = await names()
            const missing = before.filter((name) => !left.includes(name))
            for (const name of missing)
              if (name.endsWith("12-50.json"))
                expect(left, where).toContain(
                  "journal-damaged/2026-12-28/12-50.json"
                )
              else expect(await count("news_items"), where).toBe(1)

            await flushJournal(store, NOW + QUARTER, open)
            expect(await everything(), where).toEqual(expected)
            // Nothing was tried after that step, so a dead process would have left the same behind.
            if (broken.steps() === step) break
          }
      // Twice every step, and twice more for the 11 that are followed by a ROLLBACK.
      expect(cases).toBe(2 * total + 2 * 11)
    })
  })
})
