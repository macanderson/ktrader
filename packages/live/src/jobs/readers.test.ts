import type { Db, DocumentStore } from "@ktrader/db"
import {
  flushJournal,
  memoryStore,
  notedPayouts,
  notePayouts,
  recordMinute,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { MIGRATIONS } from "@ktrader/db/migrations"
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
import { choiceOf } from "@ktrader/kalshi/contract-choice"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { PAST_SERIES } from "../bars"
import { systemClock } from "../clock"
import { rememberEarlierDays } from "../earlier-days"
import { fakePast } from "../testing/fake-past"
import { DATASETS, readDatasets, runHistory } from "./history"
import { runMinute } from "./minute"
import { runNews } from "./news"
import {
  loadArchive,
  loadArchiveDay,
  loadFlowHistory,
  loadFreshness,
  loadJournal,
  loadNews,
  loadRecentJournal,
  loadScores,
  loadWeights,
  withPayouts,
} from "./readers"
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
/**
 * The jobs run on the day the owner opened the sealed weeks. Read with a clock
 * before `OPENED`, nothing that came of that window may be shown.
 */
const OPENED = SEALED_UNTIL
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
    // A few nights before the sealed weeks and all of them since, for `loadWeights`.
    const learned = fakePast({ ours: 0.7, since: Date.UTC(2026, 11, 1) })
    for (let at = START; at <= END; at += MINUTE) {
      vi.setSystemTime(at)
      const tools = { store, clock: systemClock, deadline: at + 800 * SECOND }
      const minute = await finish(
        runMinute({
          ...tools,
          openHub: market.openHub,
          watchExchanges: market.watchExchanges,
          rest: market.rest,
          load: learned.load,
          history: market.history,
          viewer,
          openDb: () => Promise.resolve(null),
        })
      )
      expect(minute.did.problems).toEqual([])
    }
    vi.setSystemTime(END)
    const tools = { store, clock: systemClock, deadline: END + 800 * SECOND }
    await finish(
      runNews({
        ...tools,
        pollNews: (state, options) =>
          pollNews(state, { ...options, fetch: offline }),
        loadCalendar: (options) => loadCalendar({ ...options, fetch: offline }),
      })
    )
    await finish(runHistory({ ...tools, load: fakePast({ ours: 0.7 }).load }))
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
    const recent = await loadRecentJournal(store, END, "person", 15)
    expect(recent.ts).toBeGreaterThan(END)
    expect(recent.ts).toBeLessThan(END + MINUTE)
    const times = recent.entries.map(({ prediction }) => prediction.ts)
    expect(times).toEqual([...times].sort((a, b) => b - a))

    // Ten predictions for the window, one a minute, each with the result that
    // came later.
    const window = recent.entries.filter(
      ({ prediction }) => prediction.ticker === WINDOW
    )
    expect(window).toHaveLength(10)
    for (const { prediction, outcome: result, held } of window) {
      expect(prediction.ts).toBeLessThan(CLOSE)
      expect(prediction.pick).not.toBeNull()
      expect(result).toMatchObject({ result: "yes", settledAt: 50_010 })
      expect(held).toBe(false)
    }
    // The hourly contracts have not finished yet.
    for (const { prediction, outcome: result } of recent.entries)
      if (prediction.ticker !== WINDOW) expect(result).toBeNull()
    expect(recent.tierResults).toHaveLength(4)

    // One minute only: one read, and only what was written in it.
    const last = await loadRecentJournal(store, END, "person", 1)
    expect(
      new Set(last.entries.map(({ prediction }) => prediction.ts)).size
    ).toBe(1)
    expect(
      (await loadRecentJournal(memoryStore(), END, "person")).ts
    ).toBeNull()
  })

  it("loadJournal gives the Journal page its score, entries and size classes", async () => {
    const page = await loadJournal(db, store, OPENED, "person")
    // The same rows as in file storage, now from Postgres.
    const recent = await loadRecentJournal(store, END, "person", 15)
    expect(page.ts).toBe(recent.ts)
    expect(page.entries).toHaveLength(200)
    expect(page.next).not.toBeNull()
    expect(page.entries[0]?.prediction.ts).toBe(recent.ts)
    // Lists leave out what the odds rested on.
    expect(page.entries[0]?.prediction.features).toEqual([])

    // One finished window, scored on the prediction made with five minutes left.
    expect(page.score).toMatchObject({ source: "blended", n: 1, days: 1 })
    expect(page.bins.reduce((sum, { n }) => sum + n, 0)).toBe(1)
    // Its pick was right. One contract says nothing about the next one.
    expect(page.picks?.all).toMatchObject({
      contracts: 1,
      days: 1,
      right: 1,
      low: 0,
      high: 1,
      hasEnough: false,
    })
    expect(page.tiers.map(({ tier, orders }) => [tier, orders])).toEqual([
      ["mega", 0],
      ["whale", 0],
      ["mid", 0],
      ["retail", 4_500],
    ])

    const trades = await loadJournal(db, store, OPENED, "person", {
      entries: { ticker: WINDOW, limit: 3 },
    })
    expect(trades.entries).toHaveLength(3)
    for (const entry of trades.entries)
      expect(entry).toMatchObject({
        prediction: { ticker: WINDOW },
        outcome: { result: "yes", settledAt: 50_010 },
        held: false,
      })
  })

  it("give an agent nothing of the sealed weeks, also after the pages opened", async () => {
    const later = OPENED + 300 * DAY
    for (const now of [OPENED, later]) {
      const page = await loadJournal(db, store, now, "agent")
      expect(page.entries.length).toBeGreaterThan(0)
      for (const { prediction } of page.entries)
        expect(prediction.seriesTicker).not.toBe("KXBTC15M")
      expect(page.score).toBeNull()
      expect(page.picks).toBeNull()
      expect(page.tiers).toEqual([])
      // Asking for the finished window by name does not open it either.
      const named = await loadJournal(db, store, now, "agent", {
        entries: { ticker: WINDOW, limit: 3 },
      })
      expect(named.entries).toEqual([])
      expect((await loadScores(db, store, now, "agent")).scored).toBe(0)
      expect((await loadFlowHistory(db, store, now, "agent")).totals).toEqual(
        []
      )
    }

    // In file storage the window is over, and the hourly contracts are still open.
    const recent = await loadRecentJournal(store, END, "agent", 15)
    expect(recent.entries.length).toBeGreaterThan(0)
    expect(
      recent.entries.filter(({ prediction }) => prediction.ticker === WINDOW)
    ).toEqual([])
    expect(recent.tierResults).toEqual([])
    // While it was open an agent read it like the live market that it was.
    const open = await loadRecentJournal(store, CLOSE - MINUTE, "agent", 5)
    expect(
      open.entries.some(({ prediction }) => prediction.ticker === WINDOW)
    ).toBe(true)

    const nights = async (caller: "agent" | "person") =>
      (await loadWeights(store, later, caller))
        .find(({ series }) => series === "KXBTC15M")
        ?.nights.map(({ ts }) => ts) ?? []
    const shown = await nights("agent")
    expect(shown.length).toBeGreaterThan(0)
    expect(Math.max(...shown)).toBeLessThan(Date.UTC(2026, 11, 6))
    expect((await nights("person")).length).toBeGreaterThan(shown.length)
  })

  it("loadJournal keeps the sealed weeks shut until they are opened", async () => {
    for (const now of [OPENED - DAY, OPENED - 1]) {
      const page = await loadJournal(db, store, now, "person")
      // The predictions are listed as they were written. What came of them is not.
      expect(page.entries).toHaveLength(200)
      expect(page.entries.every((entry) => entry.outcome === null)).toBe(true)
      // Only the 15-minute windows are sealed. The hourly contracts have not finished yet.
      for (const { prediction, held } of page.entries)
        expect(held).toBe(prediction.seriesTicker === "KXBTC15M")
      expect(page.score).toBeNull()
      expect(page.bins).toEqual([])
      expect(page.picks).toBeNull()
      expect(page.tiers).toEqual([])

      // Asking for the finished window by name does not open it either.
      const named = await loadJournal(db, store, now, "person", {
        entries: { ticker: WINDOW, settled: true, limit: 3 },
      })
      expect(named.entries).toHaveLength(3)
      for (const entry of named.entries)
        expect(entry).toMatchObject({ outcome: null, held: true })
      expect(JSON.stringify(named)).not.toContain("settledAt")
    }
    // The same rows, one millisecond later.
    const open = await loadJournal(db, store, OPENED, "person")
    expect(open.score?.n).toBe(1)
    expect(open.picks?.all.contracts).toBe(1)
    expect(open.tiers).toHaveLength(4)
    expect(open.entries.some((entry) => entry.outcome !== null)).toBe(true)
    expect(open.entries.some((entry) => entry.held)).toBe(false)
  })

  it("loadScores gives the Lab page one line for every source of odds", async () => {
    const { scores, score, bins, scored } = await loadScores(
      db,
      store,
      OPENED,
      "person"
    )
    expect(scored).toBe(1)
    expect(scores?.map(({ source }) => source).sort()).toEqual([
      "blended",
      "kalshi",
      "model",
    ])
    expect(score).toEqual(scores?.find(({ source }) => source === "blended"))
    expect(bins).toHaveLength(1)

    // Every minute of the window instead of one: still one result.
    const every = await loadScores(db, store, OPENED, "person", {
      secondsLeft: { min: 0, max: 900 },
    })
    expect(every.scored).toBe(10)
    expect(every.score?.days).toBe(1)
    // Nothing of that kind has finished, and nothing is that new.
    const nothing = {
      ...{ scores: null, score: null, bins: [], scored: 0 },
      ...{ everyScore: null, series: [] },
    }
    expect(
      await loadScores(db, store, OPENED, "person", { kind: "range" })
    ).toEqual(nothing)
    expect(
      (await loadScores(db, store, OPENED + 2 * DAY, "person", { days: 1 }))
        .scores
    ).toBe(null)

    // Until the weeks are opened the sealed window is not even read.
    expect(await loadScores(db, store, OPENED - DAY, "person")).toEqual(nothing)
    expect(await loadScores(db, store, OPENED - 1, "person")).toEqual(nothing)
    expect(
      await loadScores(db, store, OPENED - 1, "person", {
        days: 365,
        secondsLeft: { min: 0, max: 900 },
      })
    ).toEqual(nothing)
  })

  it("loadWeights leaves out every night that rests on sealed markets", async () => {
    const first = Date.UTC(2026, 11, 6)
    const sealed = await loadWeights(store, OPENED - 1, "person")
    expect(sealed.map(({ series }) => series)).toEqual([...PAST_SERIES])
    const [windows, hours] = sealed
    // Learning went on all the time. Shown is what was known before the seal.
    expect(windows?.nights.length).toBeGreaterThan(0)
    expect(windows?.held).toBeGreaterThan(0)
    expect(windows?.nights.at(-1)?.ts).toBe(first - DAY)
    // The hourly contracts are not sealed, so every night of theirs is there.
    expect(hours?.held).toBe(0)
    expect(hours?.nights.at(-1)?.ts).toBeGreaterThan(Date.UTC(2026, 11, 27))
    expect(await loadWeights(store, OPENED - DAY, "person")).toEqual(sealed)

    const open = await loadWeights(store, OPENED, "person")
    for (const [i, { nights, held }] of open.entries()) {
      expect(held).toBe(0)
      expect(nights.length).toBe(
        (sealed[i]?.nights.length ?? 0) + (sealed[i]?.held ?? 0)
      )
      expect(nights.at(-1)?.ts).toBeGreaterThan(Date.UTC(2026, 11, 27))
      // Oldest first, and the nights before the seal are the same ones.
      expect(nights.slice(0, sealed[i]?.nights.length)).toEqual(
        sealed[i]?.nights
      )
    }
    expect(await loadWeights(blobLike(), END, "person")).toEqual([])
  })

  it("loadFlowHistory gives the Flow page the size classes day by day", async () => {
    // The window is one of the sealed weeks, so it only shows from the day they are opened.
    const flow = await loadFlowHistory(db, store, SEALED_UNTIL, "person")
    // 30 trading days in New York, the one of the 27th of December included.
    expect(flow.from).toBe(Date.UTC(2026, 10, 28, 5))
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
      (
        await loadFlowHistory(db, store, SEALED_UNTIL, "person", {
          kind: "above",
        })
      ).totals
    ).toEqual([])
  })

  it("loadFlowHistory keeps a sealed window to itself until the day it is opened", async () => {
    for (const now of [
      SEALED_UNTIL - 10 * DAY,
      SEALED_UNTIL - DAY,
      SEALED_UNTIL - 1,
    ])
      expect(await loadFlowHistory(db, store, now, "person")).toMatchObject({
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

  it("readDatasets and loadArchive read what their jobs left", async () => {
    const datasets = await readDatasets(store)
    // In the order of the job's list: Bitcoin's two, then one for each other coin.
    const ids = datasets.map(({ manifest }) => manifest.info.id)
    expect(ids).toEqual(DATASETS.map(({ id }) => id))
    expect(ids.slice(0, 5)).toEqual([
      "btc-15m",
      "btc-hourly",
      "eth-15m",
      "sol-15m",
      "xrp-15m",
    ])
    // Nothing is held back: up to the last full day.
    expect(datasets[0]?.through).toBe(Date.UTC(2026, 11, 28))

    expect(await loadArchive(store)).toEqual({
      through: {},
      days: {},
      cleanedTs: 0,
    })
    expect(
      await loadArchiveDay(store, "KXETH15M", "2026-12-27", END, "person")
    ).toBeNull()
  })

  it("loadFreshness says how far every job has come", async () => {
    const fresh = await loadFreshness(store)
    expect(fresh.news).toBe(END)
    expect(Object.keys(fresh.learned)).toEqual([...PAST_SERIES])
    for (const through of Object.values(fresh.learned)) {
      expect(through).toBeGreaterThan(START - 2 * 60 * MINUTE)
      expect(through).toBeLessThanOrEqual(END)
    }
    expect(fresh.datasets).toEqual(
      Object.fromEntries(DATASETS.map(({ id }) => [id, Date.UTC(2026, 11, 28)]))
    )
    expect(fresh.datasets).toMatchObject({
      "btc-15m": Date.UTC(2026, 11, 28),
      "xrp-15m": Date.UTC(2026, 11, 28),
      "near-15m": Date.UTC(2026, 11, 28),
    })
    expect(fresh.archive).toEqual({})

    expect(await loadFreshness(blobLike())).toEqual({
      news: null,
      learned: Object.fromEntries(PAST_SERIES.map((series) => [series, null])),
      nightly: {},
      nightlyBegun: {},
      earlierDays: {},
      taughtDay: {},
      nights: {},
      came: {},
      datasets: {},
      archive: {},
      standInFrom: { learned: {}, nightly: {}, nights: {} },
    })
  })

  it("loadFreshness says how far the nightly odds have taught, of the coins that have a night", async () => {
    const own = blobLike()
    const trust = (through: number, standInFrom?: number) =>
      JSON.stringify({
        ...{ through, learned: null, nights: [], standInFrom },
        begunTs: standInFrom,
      })
    await own.write(
      "jobs/nights.json",
      JSON.stringify({
        nights: { BTC: START, ETH: START },
        stuck: {},
        came: { BTC: [{ ts: END, heldUntil: START }] },
      })
    )
    await own.write("trust/nightly/KXBTC15M.json", trust(END))
    await own.write("trust/nightly/KXBTCD.json", trust(END, START))
    await own.write("trust/nightly/KXSOL15M.json", trust(END))
    const days = { from: START - DAY, empty: 0, failures: 2 }
    await rememberEarlierDays(own, "KXBTC15M", days)

    expect(await loadFreshness(own)).toMatchObject({
      nightly: { KXBTC15M: END, KXBTCD: END, KXETH15M: null },
      nightlyBegun: { KXBTCD: START },
      came: { BTC: [{ ts: END, heldUntil: START }] },
      earlierDays: { KXBTC15M: days },
      standInFrom: { learned: {}, nightly: { KXBTCD: START }, nights: {} },
    })
    expect((await loadFreshness(own)).nightly).not.toHaveProperty("KXSOL15M")
  })
})

describe("loadJournal, on rows of its own", () => {
  it("is empty and whole on a database without a journal", async () => {
    const empty = await openTestDatabase()
    try {
      await ensureSchema(empty.db)
      expect(await loadJournal(empty.db, memoryStore(), END, "person")).toEqual(
        {
          score: null,
          everyScore: null,
          series: [],
          bins: [],
          picks: null,
          entries: [],
          next: null,
          oldDaysMissing: false,
          tiers: [],
          ts: null,
        }
      )
      expect(
        await loadFlowHistory(empty.db, memoryStore(), END, "person")
      ).toEqual({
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

  it("shows the contracts of a choice alone, with the score of all beside theirs", async () => {
    const other = await openTestDatabase()
    try {
      await ensureSchema(other.db)
      const rows = memoryStore()
      const closeTs = END - MINUTE
      const tickers = {
        BTC: "KXBTC15M-1",
        ETH: "KXETH15M-1",
        ETH2: "KXETH15M-2",
      }
      const seriesTicker = (ticker: string) => ticker.split("-")[0]
      await recordMinute(rows, END, {
        predictions: Object.values(tickers).map((ticker) =>
          prediction({
            ...{ ticker, seriesTicker: seriesTicker(ticker), closeTs },
            ...{ eventTicker: ticker, ts: closeTs - 330 * SECOND },
          })
        ),
        outcomes: Object.values(tickers).map((ticker) =>
          outcome({ ticker, seriesTicker: seriesTicker(ticker), closeTs })
        ),
        tierResults: Object.values(tickers).map((ticker) =>
          tierResult("whale", { ticker, closeTs })
        ),
      })
      await flushJournal(rows, END, () => Promise.resolve(other.db))

      const shown = async (asset: string) => {
        const choice = choiceOf({ asset })
        const page = await loadJournal(other.db, memoryStore(), END, "person", {
          choice,
        })
        return {
          listed: page.entries
            .map(({ prediction: { ticker } }) => ticker)
            .sort(),
          scored: page.score?.n ?? 0,
          picks: page.picks?.all.contracts ?? 0,
          markets: page.tiers[0]?.markets ?? 0,
          all: page.everyScore?.n,
          series: page.series.sort(),
        }
      }
      const whole = { all: 3, series: ["KXBTC15M", "KXETH15M"] }
      const one = { listed: [tickers.BTC], scored: 1, picks: 1, markets: 1 }
      const two = {
        ...{ listed: [tickers.ETH, tickers.ETH2], scored: 2 },
        ...{ picks: 2, markets: 2 },
      }
      expect(await shown("BTC")).toEqual({ ...one, ...whole })
      expect(await shown("ETH")).toEqual({ ...two, ...whole })
      expect(await shown("EURUSD")).toEqual({
        ...{ listed: [], scored: 0, picks: 0, markets: 0 },
        ...whole,
      })
      expect(await shown("")).toMatchObject({ scored: 3, picks: 3, markets: 3 })
    } finally {
      await other.close()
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

      const month = await loadJournal(other.db, memoryStore(), END, "person")
      expect(month.score?.n).toBe(1)
      expect(month.tiers).toMatchObject([{ tier: "whale", markets: 1 }])
      // The list is not cut off by the days: it has pages of its own.
      expect(month.entries).toHaveLength(2)

      const longer = await loadJournal(other.db, memoryStore(), END, "person", {
        days: 60,
      })
      expect(longer.score?.n).toBe(2)
      expect(longer.tiers).toMatchObject([{ tier: "whale", markets: 2 }])
    } finally {
      await other.close()
    }
  })
})

describe("a contract that was settled between yes and no", () => {
  it.each([
    ["with the table of payouts", MIGRATIONS],
    [
      "before that table is there",
      MIGRATIONS.filter(({ tag }) => tag < "0011"),
    ],
  ])(
    "is listed with what it paid, and is in no score, %s",
    async (_name, migrations) => {
      const other = await openTestDatabase()
      try {
        await ensureSchema(other.db, migrations)
        const rows = memoryStore()
        const closeTs = END - MINUTE
        const made = (ticker: string) =>
          prediction({ ticker, ts: closeTs - 330 * SECOND, closeTs })
        await recordMinute(rows, END, {
          predictions: ["ODD", "WON", "OPEN"].map(made),
          outcomes: [outcome({ ticker: "WON", closeTs })],
        })
        await notePayouts(rows, [
          {
            ticker: "ODD",
            eventTicker: "EVENT",
            seriesTicker: "SERIES",
            closeTs,
            payout: 4_000,
            settledTs: END,
          },
        ])
        await flushJournal(rows, END, () => Promise.resolve(other.db))

        const page = await loadJournal(other.db, memoryStore(), END, "person")
        // Before the migration the note is still in file storage.
        const lines = withPayouts(page.entries, await notedPayouts(rows))
        const found = Object.fromEntries(
          lines.map(({ prediction: { ticker }, outcome, payout }) => [
            ticker,
            payout ?? outcome?.result ?? null,
          ])
        )
        expect(found).toEqual({ ODD: 4_000, WON: outcome().result, OPEN: null })
        expect(page.score?.n).toBe(1)
        expect(page.picks?.all.contracts ?? 1).toBe(1)
      } finally {
        await other.close()
      }
    }
  )

  it("keeps what it paid to itself while it is held back", () => {
    const line = {
      prediction: prediction({ ticker: "ODD" }),
      outcome: null,
    }
    const paid = new Map([["ODD", 4_000]])
    expect(withPayouts([{ ...line, held: true }], paid)).toEqual([
      { ...line, held: true },
    ])
    expect(withPayouts([{ ...line, held: false }], paid)).toEqual([
      { ...line, held: false, payout: 4_000 },
    ])
  })
})

describe("the sealed weeks, on rows of their own", () => {
  /** The day before they were opened: a close, and two minutes after it. */
  const LAST = CLOSE - DAY
  const SHUT = END - DAY
  const SEALED = "KXBTC15M-26DEC271215-15"
  const HOURLY = "KXBTCD-26DEC2713-T87999.99"
  const OTHER = "KXETH15M-26DEC271215-15"
  const made = (ticker: string, closeTs: number) =>
    prediction({
      ticker,
      seriesTicker: ticker.split("-")[0],
      ts: closeTs - 330 * SECOND,
      closeTs,
    })
  const known = (ticker: string, closeTs: number) =>
    outcome({ ticker, seriesTicker: ticker.split("-")[0], closeTs })

  it("loadRecentJournal holds back what came of a sealed contract, and nothing else", async () => {
    const rows = memoryStore()
    await recordMinute(rows, SHUT, {
      predictions: [SEALED, HOURLY, OTHER].map((ticker) => made(ticker, LAST)),
      outcomes: [SEALED, HOURLY, OTHER].map((ticker) => known(ticker, LAST)),
      tierResults: [SEALED, HOURLY, OTHER].map((ticker) =>
        tierResult("whale", { ticker, closeTs: LAST })
      ),
      whaleOrders: [whaleOrder({ id: "print-1", ticker: SEALED, ts: SHUT })],
    })
    const recent = await loadRecentJournal(rows, SHUT, "person", 5)
    expect(
      recent.entries.map(
        ({ prediction: { ticker }, outcome: result, held }) => [
          ticker,
          result?.result ?? null,
          held,
        ]
      )
    ).toEqual([
      [SEALED, null, true],
      // The hourly contracts were opened, and other coins were never set aside.
      [HOURLY, "yes", false],
      [OTHER, "yes", false],
    ])
    expect(recent.tierResults.map(({ ticker }) => ticker)).toEqual([
      HOURLY,
      OTHER,
    ])
    // The big order in the sealed window is not listed either.
    expect(recent.whaleOrders).toEqual([])
    // Two results go out: the hourly contract's and the other coin's.
    expect(JSON.stringify(recent).split('"settledAt"')).toHaveLength(3)
  })

  it("loadRecentJournal shows everything from the day they are opened", async () => {
    const rows = memoryStore()
    const close = OPENED + 15 * MINUTE
    const late = "KXBTC15M-26DEC271915-15"
    await recordMinute(rows, close, {
      predictions: [made(late, close)],
      outcomes: [known(late, close)],
      tierResults: [tierResult("whale", { ticker: late, closeTs: close })],
    })
    const recent = await loadRecentJournal(rows, close + MINUTE, "person", 5)
    expect(recent.entries).toMatchObject([
      { prediction: { ticker: late }, outcome: { result: "yes" }, held: false },
    ])
    expect(recent.tierResults).toHaveLength(1)
  })

  it("loadRecentJournal counts a big order by when its market closes, not by when it was placed", async () => {
    const sixth = Date.UTC(2026, 11, 6)
    const seventeenth = Date.UTC(2026, 11, 17)
    const HOUR = 60 * MINUTE
    /** Every order with the moment it was placed and the time its market still had. */
    const ORDERS: [
      id: string,
      ticker: string,
      ts: number,
      msToClose: number,
    ][] = [
      // Placed before the sealed weeks began, in a window that closed in them.
      ["early", "KXBTC15M-26DEC051915-15", sixth - 5 * MINUTE, 20 * MINUTE],
      // In the window that closed at the very moment they began.
      ["last", "KXBTC15M-26DEC051900-00", sixth - 5 * MINUTE, 5 * MINUTE],
      ["window", SEALED, LAST - 5 * MINUTE, 5 * MINUTE],
      ["hour-before", "KXBTCD-26DEC1619-T94999.99", seventeenth - HOUR, HOUR],
      ["hour-after", "KXBTCD-26DEC1620-T94999.99", seventeenth, HOUR],
      [
        "range-after",
        "KXBTC-26DEC1620-B94750",
        seventeenth + MINUTE,
        HOUR - MINUTE,
      ],
      // Never set aside: the research was about Bitcoin.
      ["other", OTHER, LAST - 5 * MINUTE, 5 * MINUTE],
    ]
    const ids = async (recordedAt: number, now: number) => {
      const rows = memoryStore()
      const recorded = await recordMinute(rows, recordedAt, {
        whaleOrders: ORDERS.map(([id, ticker, ts, msToClose]) =>
          whaleOrder({ id, ticker, ts, msToClose })
        ),
      })
      expect(recorded).toEqual({ rejected: [] })
      const recent = await loadRecentJournal(rows, now, "person", 5)
      return recent.whaleOrders.map(({ id }) => id)
    }
    // Newest first.
    const shut = ["other", "range-after", "hour-after", "hour-before", "last"]
    expect(await ids(SHUT, SHUT)).toEqual(shut)
    expect(await ids(OPENED - MINUTE, OPENED - 1)).toEqual(shut)
    // The same rows, one millisecond later.
    expect((await ids(OPENED - MINUTE, OPENED)).sort()).toEqual(
      ORDERS.map(([id]) => id).sort()
    )
  })

  it("loadJournal counts a contract by its series and by when it closes", async () => {
    const other = await openTestDatabase()
    try {
      await ensureSchema(other.db)
      const rows = memoryStore()
      const sixth = Date.UTC(2026, 11, 6)
      const seventeenth = Date.UTC(2026, 11, 17)
      // On each side of the seal, and of the day the hourly contracts were once sealed from.
      const contracts: [ticker: string, closeTs: number][] = [
        ["KXBTC15M-BEFORE", sixth],
        ["KXBTC15M-AFTER", sixth + 15 * MINUTE],
        ["KXBTCD-BEFORE", seventeenth],
        ["KXBTCD-AFTER", seventeenth + 60 * MINUTE],
        ["KXBTC-AFTER", seventeenth + 60 * MINUTE],
        ["KXETH15M-AFTER", seventeenth + 60 * MINUTE],
      ]
      await recordMinute(rows, END, {
        predictions: contracts.map(([ticker, closeTs]) =>
          made(ticker, closeTs)
        ),
        outcomes: contracts.map(([ticker, closeTs]) => known(ticker, closeTs)),
        tierResults: contracts.map(([ticker, closeTs]) =>
          tierResult("whale", { ticker, closeTs })
        ),
      })
      const copied = await flushJournal(rows, END, () =>
        Promise.resolve(other.db)
      )
      expect(copied.status).toBe("done")

      const read = async (now: number) => {
        const page = await loadJournal(other.db, memoryStore(), now, "person", {
          days: 60,
        })
        return {
          scored: (
            await loadScores(other.db, memoryStore(), now, "person", {
              days: 60,
            })
          ).scored,
          n: page.score?.n,
          markets: page.tiers[0]?.markets,
          held: page.entries
            .filter((entry) => entry.held)
            .map(({ prediction: { ticker } }) => ticker)
            .sort(),
          results: page.entries.filter((entry) => entry.outcome).length,
        }
      }
      const shut = {
        scored: 5,
        n: 5,
        markets: 5,
        held: ["KXBTC15M-AFTER"],
        results: 5,
      }
      expect(await read(OPENED - DAY)).toEqual(shut)
      expect(await read(OPENED - 1)).toEqual(shut)
      expect(await read(OPENED)).toEqual({
        scored: 6,
        n: 6,
        markets: 6,
        held: [],
        results: 6,
      })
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
    // The hourly contracts were once sealed from here. Now they are open on both sides.
    "KXBTCD-26DEC1619-T94999.99": HOURS,
    "KXBTCD-26DEC1620-T94999.99": HOURS + HOUR,
    "KXBTC-26DEC1619-B94750": HOURS,
    "KXBTC-26DEC1620-B94750": HOURS + HOUR,
    // Never set aside: the research was about Bitcoin.
    "KXETH15M-26DEC201215-15": Date.UTC(2026, 11, 20, 17, 15),
  }
  const sealed = (ticker: string): boolean =>
    /^KXBTC15M-/.test(ticker) && (MARKETS[ticker] ?? 0) > WINDOWS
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
    const flow = await loadFlowHistory(own.db, memoryStore(), now, "person", {
      days: 90,
      orders: 500,
    })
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
    expect(open).toHaveLength(7)
    for (const now of [
      Date.UTC(2026, 11, 10),
      Date.UTC(2026, 11, 27, 17, 30),
      SEALED_UNTIL - 1,
    ])
      expect(await shown(now)).toEqual({
        total: open.length,
        days: open.length,
        whales: [...open].sort(),
      })
  })

  it("leaves the day out that holds nothing but sealed markets", async () => {
    const { days } = await loadFlowHistory(
      own.db,
      memoryStore(),
      SEALED_UNTIL - 1,
      "person",
      {
        days: 90,
      }
    )
    expect(days.map(({ day }) => day)).toEqual([
      "2026-12-20",
      "2026-12-16",
      "2026-12-05",
    ])
  })

  it("shows them from the day they are opened", async () => {
    for (const now of [SEALED_UNTIL, SEALED_UNTIL + 30 * DAY])
      expect(await shown(now)).toEqual({
        total: all.length,
        days: all.length,
        whales: [...all].sort(),
      })
    const { days } = await loadFlowHistory(
      own.db,
      memoryStore(),
      SEALED_UNTIL,
      "person",
      { days: 90 }
    )
    expect(days.map(({ day }) => day)).toContain("2026-12-28")
  })

  it("adds up the same markets in the totals as in the days", async () => {
    // 30 trading days back from the 10th of January is the 12th of December.
    const flow = await loadFlowHistory(
      own.db,
      memoryStore(),
      Date.UTC(2027, 0, 10, 17),
      "person"
    )
    expect(flow.from).toBe(Date.UTC(2026, 11, 12, 5))
    expect(flow.totals).toMatchObject([{ tier: "whale", markets: 6 }])
    expect(flow.days.map(({ day, markets }) => [day, markets])).toEqual([
      ["2026-12-28", 1],
      ["2026-12-20", 1],
      ["2026-12-16", 4],
    ])
  })
})
