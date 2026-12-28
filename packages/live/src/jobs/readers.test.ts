import type { Db, DocumentStore } from "@ktrader/db"
import { flushJournal, memoryStore, recordMinute } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import {
  outcome,
  prediction,
  tierResult,
  whaleOrder,
} from "@ktrader/db/testing/samples"
import type { Viewer } from "@ktrader/db/viewer"
import { loadCalendar } from "@ktrader/feeds/calendar/load"
import { pollNews } from "@ktrader/feeds/news/poll"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import { fakePast } from "../testing/fake-past"
import { runHistory } from "./history"
import { runMinute } from "./minute"
import { runNews } from "./news"
import {
  loadArchive,
  loadArchiveDay,
  loadDatasets,
  loadFlowHistory,
  loadFreshness,
  loadJournal,
  loadNews,
  loadRecentJournal,
  loadScan,
  loadScores,
} from "./readers"
import { runScan } from "./scan"
import { SEALED_UNTIL } from "./seal"
import { blobLike, fakeMarket, finish } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
/** A Monday in winter, five minutes after noon in New York. */
const START = Date.UTC(2026, 11, 28, 17, 5)
const CLOSE = Date.UTC(2026, 11, 28, 17, 15)
const END = CLOSE + 2 * MINUTE
const WINDOW = "KXBTC15M-26DEC281215-15"
const viewer: Viewer = { userId: "owner", role: "owner" }
const offline = (): Promise<Response> =>
  Promise.reject(new Error("This machine has no network."))

let test: TestDatabase
let db: Db
let store: DocumentStore

/**
 * The jobs as the timer runs them, from five past noon until the window that
 * closes at a quarter past has its result. Then the journal goes to Postgres.
 */
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
  store = blobLike()

  vi.useFakeTimers()
  try {
    // Made after the clock: the made-up Kalshi keeps the clock it was born with.
    const market = fakeMarket()
    const past = fakePast({ ours: 0.7 })
    for (let at = START; at <= END; at += MINUTE) {
      vi.setSystemTime(at)
      const tools = { store, clock: systemClock, deadline: at + 300 * SECOND }
      const minute = await finish(
        runMinute({
          ...tools,
          openHub: market.openHub,
          rest: market.rest,
          load: past.load,
          history: market.history,
          viewer,
          openDb: () => Promise.resolve(null),
        })
      )
      expect(minute.did.problems).toEqual([])
    }
    vi.setSystemTime(END)
    const tools = { store, clock: systemClock, deadline: END + 300 * SECOND }
    await finish(
      runNews({
        ...tools,
        pollNews: (state, options) =>
          pollNews(state, { ...options, fetch: offline }),
        loadCalendar: (options) => loadCalendar({ ...options, fetch: offline }),
      })
    )
    await finish(
      runScan({
        ...tools,
        openHub: market.openHub,
        rest: { markets: () => Promise.resolve([]) },
      })
    )
    await finish(runHistory({ ...tools, load: past.load }))
  } finally {
    vi.useRealTimers()
  }

  // The job has tried in this quarter of an hour, without a database. The next quarter has one.
  const flushed = await flushJournal(store, CLOSE + 15 * MINUTE, () =>
    Promise.resolve(db)
  )
  expect(flushed).toMatchObject({ status: "done", waiting: 0, damaged: [] })
  expect(flushed.copied).toBeGreaterThanOrEqual(12)
}, 240_000)
afterAll(() => test.close())

describe("the readers, after the jobs have run", () => {
  it("loadRecentJournal shows the newest minutes without the database", async () => {
    const recent = await loadRecentJournal(store, END, 15)
    expect(recent.ts).toBeGreaterThan(END)
    expect(recent.ts).toBeLessThan(END + MINUTE)
    const times = recent.entries.map(({ prediction }) => prediction.ts)
    expect(times).toEqual([...times].sort((a, b) => b - a))

    // Ten predictions for the window, one a minute, each with the result that came later.
    const window = recent.entries.filter(
      ({ prediction }) => prediction.ticker === WINDOW
    )
    expect(window).toHaveLength(10)
    for (const { prediction, outcome: result } of window) {
      expect(prediction.ts).toBeLessThan(CLOSE)
      expect(result).toMatchObject({ ticker: WINDOW, result: "yes" })
    }
    // A contract that is still open has none.
    expect(recent.entries.some((entry) => entry.outcome === null)).toBe(true)
    expect(recent.tierResults.map(({ tier }) => tier)).toEqual([
      "retail",
      "mid",
      "whale",
      "mega",
    ])

    // One minute only: one read, and only what was written in it.
    const last = await loadRecentJournal(store, END, 1)
    expect(
      new Set(last.entries.map(({ prediction }) => prediction.ts)).size
    ).toBe(1)
    expect((await loadRecentJournal(memoryStore(), END)).ts).toBeNull()
  })

  it("loadJournal gives the Journal page its score, entries and size classes", async () => {
    const page = await loadJournal(db, END)
    // The same rows as in file storage, now from Postgres.
    const recent = await loadRecentJournal(store, END, 15)
    expect(page.ts).toBe(recent.ts)
    expect(page.entries).toHaveLength(200)
    expect(page.next).not.toBeNull()
    expect(page.entries[0]?.prediction.ts).toBe(recent.ts)
    // Lists leave out what the odds rested on.
    expect(page.entries[0]?.prediction.features).toEqual([])

    // One finished window, scored on the prediction made with five minutes left.
    expect(page.score).toMatchObject({ source: "blended", n: 1, days: 1 })
    expect(page.bins.reduce((sum, { n }) => sum + n, 0)).toBe(1)
    expect(page.tiers.map(({ tier, orders }) => [tier, orders])).toEqual([
      ["mega", 0],
      ["whale", 0],
      ["mid", 0],
      ["retail", 4_500],
    ])

    const trades = await loadJournal(db, END, {
      entries: { ticker: WINDOW, limit: 3 },
    })
    expect(trades.entries).toHaveLength(3)
    for (const entry of trades.entries)
      expect(entry).toMatchObject({
        prediction: { ticker: WINDOW },
        outcome: { result: "yes", settledAt: 50_010 },
      })
  })

  it("loadScores gives the Lab page one line for every source of odds", async () => {
    const { scores, score, bins, scored } = await loadScores(db, END)
    expect(scored).toBe(1)
    expect(scores?.map(({ source }) => source).sort()).toEqual([
      "blended",
      "kalshi",
      "model",
    ])
    expect(score).toEqual(scores?.find(({ source }) => source === "blended"))
    expect(bins).toHaveLength(1)

    // Every minute of the window instead of one: still one result.
    const every = await loadScores(db, END, {
      secondsLeft: { min: 0, max: 900 },
    })
    expect(every.scored).toBe(10)
    expect(every.score?.days).toBe(1)
    // Nothing of that kind has finished, and nothing is that new.
    expect(await loadScores(db, END, { kind: "range" })).toEqual({
      scores: null,
      score: null,
      bins: [],
      scored: 0,
    })
    expect((await loadScores(db, END + 2 * DAY, { days: 1 })).scores).toBeNull()
  })

  it("loadFlowHistory gives the Flow page the size classes day by day", async () => {
    // The window is one of the sealed weeks, so it only shows from the day the test is due.
    const flow = await loadFlowHistory(db, SEALED_UNTIL)
    // 30 trading days in New York, the one of the 16th of January included.
    expect(flow.from).toBe(Date.UTC(2026, 11, 18, 5))
    expect(flow.totals.find(({ tier }) => tier === "retail")).toMatchObject({
      markets: 1,
      orders: 4_500,
    })
    expect(flow.days.map(({ day, tier }) => [day, tier])).toEqual([
      ["2026-12-28", "mega"],
      ["2026-12-28", "mid"],
      ["2026-12-28", "retail"],
      ["2026-12-28", "whale"],
    ])
    // The made-up market has small orders only.
    expect(flow.whales).toEqual([])
    expect(
      (await loadFlowHistory(db, SEALED_UNTIL, { kind: "above" })).totals
    ).toEqual([])
  })

  it("loadFlowHistory keeps a sealed window to itself until the day the test is due", async () => {
    for (const now of [END, END + 10 * DAY, SEALED_UNTIL - 1])
      expect(await loadFlowHistory(db, now)).toMatchObject({
        totals: [],
        days: [],
        whales: [],
      })
  })

  it("loadNews gives the News page exactly its three lists", async () => {
    const news = await loadNews(store)
    expect(news?.ts).toBe(END)
    expect(Object.keys(news?.page ?? {}).sort()).toEqual([
      "events",
      "items",
      "sources",
    ])
    // Without a network the dates that are fixed in advance are still known.
    expect(news?.page.events.length).toBeGreaterThan(0)
    expect(news?.page.items).toEqual([])
    expect(news?.page.sources.length).toBeGreaterThan(0)
    expect(await loadNews(blobLike())).toBeNull()
  })

  it("loadDatasets, loadScan and loadArchive read what their jobs left", async () => {
    const datasets = await loadDatasets(store)
    expect(datasets.map(({ manifest }) => manifest.info.id)).toEqual([
      "btc-15m",
      "btc-hourly",
    ])
    // The sealed weeks stay out: the 15-minute data ends on 6 December.
    expect(datasets[0]?.through).toBe(Date.UTC(2026, 11, 6))

    const scan = await loadScan(store)
    expect(scan?.ts).toBeGreaterThanOrEqual(END)
    expect(scan?.others).toEqual([])
    expect(await loadScan(blobLike())).toBeNull()

    expect(await loadArchive(store)).toEqual({
      through: {},
      days: {},
      cleanedTs: 0,
    })
    expect(
      await loadArchiveDay(store, "KXETH15M", "2026-12-27", END)
    ).toBeNull()
  })

  it("loadFreshness says how far every job has come", async () => {
    const fresh = await loadFreshness(store)
    expect(fresh.news).toBe(END)
    expect(fresh.scan).toBeGreaterThanOrEqual(END)
    expect(Object.keys(fresh.learned)).toEqual(["KXBTC15M", "KXBTCD"])
    for (const through of Object.values(fresh.learned)) {
      expect(through).toBeGreaterThan(START - 2 * 60 * MINUTE)
      expect(through).toBeLessThanOrEqual(END)
    }
    expect(fresh.datasets).toEqual({
      "btc-15m": Date.UTC(2026, 11, 6),
      "btc-hourly": Date.UTC(2026, 11, 17),
    })
    expect(fresh.archive).toEqual({})

    expect(await loadFreshness(blobLike())).toEqual({
      news: null,
      scan: null,
      learned: { KXBTC15M: null, KXBTCD: null },
      datasets: {},
      archive: {},
    })
  })
})

describe("loadJournal, on rows of its own", () => {
  it("is empty and whole on a database without a journal", async () => {
    const empty = await openTestDatabase()
    try {
      await ensureSchema(empty.db)
      expect(await loadJournal(empty.db, END)).toEqual({
        score: null,
        bins: [],
        entries: [],
        next: null,
        tiers: [],
        ts: null,
      })
      expect(await loadFlowHistory(empty.db, END)).toEqual({
        // Midnight in New York, 29 days before the one that began the 28th.
        from: Date.UTC(2026, 10, 29, 5),
        totals: [],
        days: [],
        whales: [],
      })
    } finally {
      await empty.close()
    }
  })

  it("counts results from the days asked for, and no others", async () => {
    const other = await openTestDatabase()
    try {
      await ensureSchema(other.db)
      const rows = memoryStore()
      const old = END - 40 * DAY
      const made = (ticker: string, closeTs: number) =>
        prediction({ ticker, ts: closeTs - 330 * SECOND, closeTs })
      await recordMinute(rows, END, {
        predictions: [made("TEST-NEW", END - MINUTE), made("TEST-OLD", old)],
        outcomes: [
          outcome({ ticker: "TEST-NEW", closeTs: END - MINUTE }),
          outcome({ ticker: "TEST-OLD", closeTs: old }),
        ],
        tierResults: [
          tierResult("whale", { ticker: "TEST-NEW", closeTs: END - MINUTE }),
          tierResult("whale", { ticker: "TEST-OLD", closeTs: old }),
        ],
      })
      const copied = await flushJournal(rows, END, () =>
        Promise.resolve(other.db)
      )
      expect(copied.status).toBe("done")

      const month = await loadJournal(other.db, END)
      expect(month.score?.n).toBe(1)
      expect(month.tiers).toMatchObject([{ tier: "whale", markets: 1 }])
      // The list is not cut off by the days: it has pages of its own.
      expect(month.entries).toHaveLength(2)

      const longer = await loadJournal(other.db, END, { days: 60 })
      expect(longer.score?.n).toBe(2)
      expect(longer.tiers).toMatchObject([{ tier: "whale", markets: 2 }])
    } finally {
      await other.close()
    }
  })
})

describe("loadFlowHistory and the sealed weeks", () => {
  const QUARTER = 15 * MINUTE
  const HOUR = 60 * MINUTE
  const WINDOWS = Date.UTC(2026, 11, 6)
  const HOURS = Date.UTC(2026, 11, 17)
  /** Every market with the moment it closed. The names say what should happen to it. */
  const MARKETS: Record<string, number> = {
    "KXBTC15M-26DEC051845-45": WINDOWS - QUARTER,
    // Closed at the very moment the sealed weeks begin: still open to read.
    "KXBTC15M-26DEC051900-00": WINDOWS,
    "KXBTC15M-26DEC051915-15": WINDOWS + QUARTER,
    "KXBTC15M-26DEC281215-15": Date.UTC(2026, 11, 28, 17, 15),
    "KXBTCD-26DEC1619-T94999.99": HOURS,
    "KXBTCD-26DEC1620-T94999.99": HOURS + HOUR,
    "KXBTC-26DEC1619-B94750": HOURS,
    "KXBTC-26DEC1620-B94750": HOURS + HOUR,
    // Never set aside: the research was about Bitcoin.
    "KXETH15M-26DEC201215-15": Date.UTC(2026, 11, 20, 17, 15),
  }
  const sealed = (ticker: string): boolean =>
    /^KXBTC15M-/.test(ticker)
      ? (MARKETS[ticker] ?? 0) > WINDOWS
      : /^KXBTCD?-/.test(ticker) && (MARKETS[ticker] ?? 0) > HOURS
  const open = Object.keys(MARKETS).filter((ticker) => !sealed(ticker))
  const all = Object.keys(MARKETS)

  let own: TestDatabase
  beforeAll(async () => {
    own = await openTestDatabase()
    await ensureSchema(own.db)
    const rows = memoryStore()
    await recordMinute(rows, END, {
      tierResults: Object.entries(MARKETS).map(([ticker, closeTs]) =>
        tierResult("whale", { ticker, closeTs, orders: 1 })
      ),
      whaleOrders: Object.entries(MARKETS).map(([ticker, closeTs]) =>
        // Placed an hour and a half before the close: for some, before the sealed weeks began.
        whaleOrder({
          id: ticker,
          ticker,
          ts: closeTs - 90 * MINUTE,
          msToClose: 90 * MINUTE,
        })
      ),
    })
    const copied = await flushJournal(rows, END, () => Promise.resolve(own.db))
    expect(copied.status).toBe("done")
  })
  afterAll(() => own.close())

  /** What a reading shows, as the tickers behind it: 90 days back, to reach every market. */
  async function shown(now: number) {
    const flow = await loadFlowHistory(own.db, now, { days: 90, orders: 500 })
    const [total, ...others] = flow.totals
    expect(others).toEqual([])
    const days = flow.days.reduce((sum, { markets }) => sum + markets, 0)
    return {
      total: total?.markets ?? 0,
      days,
      whales: flow.whales.map(({ ticker }) => ticker).sort(),
    }
  }

  it("leaves the sealed markets out of every total, day and list", async () => {
    expect(open).toHaveLength(5)
    for (const now of [
      Date.UTC(2026, 11, 28, 17, 30),
      Date.UTC(2027, 0, 10),
      SEALED_UNTIL - 1,
    ])
      expect(await shown(now)).toEqual({
        total: open.length,
        days: open.length,
        whales: [...open].sort(),
      })
  })

  it("leaves the day out that holds nothing but sealed markets", async () => {
    const { days } = await loadFlowHistory(own.db, SEALED_UNTIL - 1, {
      days: 90,
    })
    expect(days.map(({ day }) => day)).toEqual([
      "2026-12-20",
      "2026-12-16",
      "2026-12-05",
    ])
  })

  it("shows them from the day the test is due", async () => {
    for (const now of [SEALED_UNTIL, SEALED_UNTIL + 30 * DAY])
      expect(await shown(now)).toEqual({
        total: all.length,
        days: all.length,
        whales: [...all].sort(),
      })
    const { days } = await loadFlowHistory(own.db, SEALED_UNTIL, { days: 90 })
    expect(days.map(({ day }) => day)).toContain("2026-12-28")
  })

  it("adds up the same markets in the totals as in the days", async () => {
    // 30 trading days back from the 10th of January is the 12th of December.
    const flow = await loadFlowHistory(own.db, Date.UTC(2027, 0, 10, 17))
    expect(flow.from).toBe(Date.UTC(2026, 11, 12, 5))
    expect(flow.totals).toMatchObject([{ tier: "whale", markets: 3 }])
    expect(flow.days.map(({ day, markets }) => [day, markets])).toEqual([
      ["2026-12-20", 1],
      ["2026-12-16", 2],
    ])
  })
})
