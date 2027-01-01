import { FEATURES } from "@ktrader/core/learning/features"
import { memoryStore, notedPayouts, readMinutes } from "@ktrader/db"
import type { Db, DocumentStore } from "@ktrader/db"
import type { Viewer } from "@ktrader/db/viewer"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { PAST_SERIES } from "../bars"
import { systemClock } from "../clock"
import { fakePast } from "../testing/fake-past"
import { readLearned } from "../trust"
import { MODEL_VERSION, runMinute } from "./minute"
import type { MinuteRequest } from "./minute"
import { readResultsState } from "./results"
import { blobLike, fakeMarket, finish } from "./testing/market"
import type { FakeMarket } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Monday in winter, five minutes after noon in New York. */
const START = Date.UTC(2026, 11, 28, 17, 5)
const CLOSE = Date.UTC(2026, 11, 28, 17, 15)
const WINDOW = "KXBTC15M-26DEC281215-15"
const NEXT_WINDOW = "KXBTC15M-26DEC281230-30"
const viewer: Viewer = { userId: "owner", role: "owner" }

/** Runs the job at this moment, with five minutes to live like the real one. */
async function run(
  store: DocumentStore,
  market: FakeMarket,
  at: number,
  over: Partial<MinuteRequest> = {}
) {
  vi.setSystemTime(at)
  const job = runMinute({
    store,
    clock: systemClock,
    deadline: at + 300 * SECOND,
    openHub: market.openHub,
    watchExchanges: market.watchExchanges,
    rest: market.rest,
    load: fakePast({ ours: 0.7, since: START - 2 * DAY }).load,
    history: market.history,
    viewer,
    openDb: () => Promise.resolve(null),
    ...over,
  })
  return finish(job)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("runMinute", { timeout: 60_000 }, () => {
  it("writes down the odds of every contract with a price of our own", async () => {
    const store = blobLike()
    const market = fakeMarket()
    const report = await run(store, market, START)

    expect(report.job).toBe("minute")
    expect(report.startedTs).toBe(START)
    expect(report.missing).toEqual(["database"])
    expect(report.did.desk).toBe("whole")
    expect(report.did.problems).toEqual([])
    expect(report.did.rejected).toEqual([])
    // Eleven seconds of Bitcoin prices, then the answer. Nothing is left running.
    expect(report.tookMs).toBeGreaterThanOrEqual(11 * SECOND)
    expect(report.tookMs).toBeLessThan(20 * SECOND)
    expect(market.hubsStarted()).toBe(1)
    expect(market.hubsRunning()).toBe(0)

    const { predictions, outcomes } = await readMinutes(store, START, START)
    expect(report.did.predictions).toBe(predictions.length)
    expect(outcomes).toEqual([])
    const tickers = predictions.map(({ ticker }) => ticker)
    expect(tickers).toContain(WINDOW)
    // The window after it has no strike before it opens, so there are no odds to write down.
    expect(tickers).not.toContain(NEXT_WINDOW)
    expect(tickers.some((ticker) => ticker.startsWith("KXBTCD-"))).toBe(true)
    expect(new Set(tickers).size).toBe(tickers.length)

    const window = predictions.find(({ ticker }) => ticker === WINDOW)
    expect(window).toMatchObject({
      id: `${WINDOW}@${Math.floor(START / MINUTE)}`,
      kind: "updown",
      closeTs: CLOSE,
      floorStrike: 50_000,
      index: 50_010,
      indexSource: "estimate",
      bid: 4_900,
      ask: 5_100,
      market: 0.5,
      pick: { finish: "yes" },
      featureVersion: 1,
      modelVersion: MODEL_VERSION,
    })
    expect(window?.ts).toBeGreaterThanOrEqual(START + 11 * SECOND)
    expect(window?.ts).toBeLessThan(CLOSE)
    expect(window?.features).toHaveLength(FEATURES.length)
    // Bitcoin is above the strike, so our own odds are too.
    expect(window?.model).toBeGreaterThan(0.5)
    // Every one of them now waits for its result.
    const waiting = (await readResultsState(store)).events
    expect(waiting.flatMap(({ open }) => open).sort()).toEqual(tickers.sort())
    expect(report.left).toBe(
      "1 journal minute waits to be copied into the database."
    )
  })

  it("gives a hub of another coin an engine of that coin, and that coin's last hours", async () => {
    const store = blobLike()
    const market = fakeMarket({
      price: 3_010,
      of: upDownOf("KXETH15M") ?? BITCOIN_15M,
    })
    const asked: string[] = []
    const report = await run(store, market, START, {
      history(now, coin) {
        asked.push(coin?.id ?? "no coin")
        return market.history(now)
      },
    })

    expect(asked).toEqual(["ETH"])
    expect(report.did.desk).toBe("whole")
    const { predictions } = await readMinutes(store, START, START)
    expect(predictions.map(({ ticker }) => ticker)).toEqual([
      "KXETH15M-26DEC281215-15",
    ])
    // Odds of our own: an engine of Bitcoin has none for a market about Ether.
    expect(predictions[0]).toMatchObject({
      kind: "updown",
      floorStrike: 3_000,
      index: 3_010,
      indexSource: "estimate",
      // Kraken's own middle, and not the estimate of the index.
      spot: { venue: "kraken" },
    })
    expect(predictions[0]?.spot?.price).toBeCloseTo(3_009.699, 3)
    expect(predictions[0]?.model).toBeGreaterThan(0.5)
  })

  it("keeps the first prediction of a minute when it runs twice", async () => {
    const store = blobLike()
    const market = fakeMarket()
    const [first, second] = await Promise.all([
      run(store, market, START),
      run(store, market, START),
    ])
    expect(second.did.predictions).toBe(first.did.predictions)
    const { predictions } = await readMinutes(store, START, START)
    expect(predictions).toHaveLength(first.did.predictions)

    // A third run later in the same minute changes nothing either.
    const version = (await store.list("journal/")).documents
    await run(store, market, START + 30 * SECOND)
    expect((await store.list("journal/")).documents).toEqual(version)
    expect(market.hubsRunning()).toBe(0)
  })

  it("notes what a contract paid that was settled between yes and no", async () => {
    const store = blobLike()
    const market = fakeMarket()
    await run(store, market, START)
    const { rest } = market
    const report = await run(store, market, CLOSE, {
      rest: {
        ...rest,
        event: async (ticker, signal) => {
          const answer = await rest.event(ticker, signal)
          return {
            ...answer,
            markets: answer.markets.map((row) =>
              row.spec.ticker === WINDOW
                ? { ...row, spec: { ...row.spec, result: null, payout: 4_000 } }
                : row
            ),
          }
        },
      },
    })
    expect(report.did.results).toMatchObject({ outcomes: 0, between: 1 })
    expect(await notedPayouts(store)).toEqual(new Map([[WINDOW, 4_000]]))
    const { events } = await readResultsState(store)
    expect(events.flatMap(({ open }) => open)).not.toContain(WINDOW)
  })

  it("looks up the result and the trades once a contract has finished", async () => {
    const store = blobLike()
    const market = fakeMarket()
    await run(store, market, START)
    const report = await run(store, market, CLOSE)

    expect(report.did.results).toEqual({
      outcomes: 1,
      tapes: 1,
      waiting: 0,
      between: 0,
      gaveUp: 0,
      tapesGivenUp: 0,
      problem: null,
    })
    const minute = await readMinutes(store, CLOSE, CLOSE)
    expect(minute.outcomes).toMatchObject([
      { ticker: WINDOW, result: "yes", settledAt: 50_010, volume: 4_500 },
    ])
    expect(
      minute.tierResults.map(({ tier, orders }) => [tier, orders])
    ).toEqual([
      ["retail", 4_500],
      ["mid", 0],
      ["whale", 0],
      ["mega", 0],
    ])
    // The window that has closed gets no more predictions. The next one does.
    const tickers = minute.predictions.map(({ ticker }) => ticker)
    expect(tickers).not.toContain(WINDOW)
    expect(tickers).toContain(NEXT_WINDOW)
    // What was predicted at five past is still exactly as it was written.
    const before = await readMinutes(store, START, START)
    expect(before.outcomes).toEqual([])
    expect(before.predictions.some(({ ticker }) => ticker === WINDOW)).toBe(
      true
    )
  })

  it("saves the odds first, and does not wait for trades that never arrive", async () => {
    const store = blobLike()
    const market = fakeMarket()
    await run(store, market, START)
    let savedBefore = 0
    const report = await run(store, market, CLOSE, {
      rest: {
        ...market.rest,
        async trades(_ticker, _period, signal) {
          savedBefore = (await readMinutes(store, CLOSE, CLOSE)).predictions
            .length
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new Error("The request was stopped."))
            )
          })
        },
      },
    })
    expect(savedBefore).toBeGreaterThan(0)
    expect(savedBefore).toBe(report.did.predictions)
    // Thirty seconds for the results, after the odds.
    expect(report.tookMs).toBeLessThan(60 * SECOND)
    expect(report.did.problems).toEqual([])
    expect(report.did.results).toEqual({
      outcomes: 1,
      tapes: 0,
      waiting: 1,
      between: 0,
      gaveUp: 0,
      tapesGivenUp: 0,
      problem: null,
    })
    // The result was saved all the same.
    const { outcomes } = await readMinutes(store, CLOSE, CLOSE)
    expect(outcomes).toMatchObject([{ ticker: WINDOW, result: "yes" }])

    const next = await run(store, market, CLOSE + MINUTE)
    expect(next.did.results).toMatchObject({ tapes: 1, waiting: 0 })
  })

  // The whole 45 days back, for every strategy and series: about a minute while CI is busy.
  it("learns alongside, and uses what it learned for the odds", async () => {
    const store = blobLike()
    const market = fakeMarket()
    const { load } = fakePast({ ours: 0.7 })
    const report = await run(store, market, START, { load })
    expect(report.did.learning).toMatchObject({
      state: "up_to_date",
      problem: null,
    })
    expect(report.did.learning.steps).toBeGreaterThan(45)
    // Every series that has a past, each by itself.
    expect(Object.keys(await readLearned(store)).sort()).toEqual(
      [...PAST_SERIES].sort()
    )
    // The past says that our own odds were right, so they count for something now.
    const { predictions } = await readMinutes(store, START, START)
    const window = predictions.find(({ ticker }) => ticker === WINDOW)
    expect(window?.blended).toBeGreaterThan(window?.market ?? 1)
    // The pick says so too, and names a price of its own side.
    expect(["margin", "backed"]).toContain(window?.pick?.confidence)
    expect(window?.pick?.buyUpTo).toBeGreaterThan(0)

    const again = await run(store, market, START + MINUTE, { load })
    expect(again.did.learning).toEqual({
      steps: 0,
      state: "up_to_date",
      between: 0,
      problem: null,
    })
  }, 240_000)

  it("works without file storage and without a database, and says so", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    const report = await run(store, market, START)
    expect(report.missing.sort()).toEqual(["database", "file_storage"])
    expect(report.did.learning.state).toBe("no_file_storage")
    expect(report.did.journal?.status).toBe("no_database")
    expect(report.did.predictions).toBeGreaterThan(0)
    // Without anything learned the odds are Kalshi's.
    const { predictions } = await readMinutes(store, START, START)
    const window = predictions.find(({ ticker }) => ticker === WINDOW)
    expect(window?.blended).toBe(window?.market)

    // The journal is only copied once a quarter of an hour. In between, the
    // job knows about the database from whoever started it.
    const quiet = await run(store, market, START + MINUTE)
    expect(quiet.did.journal?.status).toBe("not_due")
    expect(quiet.missing).toEqual(["file_storage"])
    const told = await run(store, market, START + 2 * MINUTE, {
      hasDatabase: false,
    })
    expect(told.did.journal?.status).toBe("not_due")
    expect(told.missing.sort()).toEqual(["database", "file_storage"])
  })

  it("has no odds when Bitcoin's history comes back empty", async () => {
    const report = await run(blobLike(), fakeMarket(), START, {
      history: () => Promise.resolve({ closes: [], statuses: [] }),
    })
    expect(report.did.predictions).toBe(0)
    expect(report.did.problems).toEqual([
      "Bitcoin's last hours could not be read in time, so this minute has no odds.",
    ])
  })

  it("answers when Kalshi is away, with what went wrong", async () => {
    const store = blobLike()
    const market = fakeMarket()
    await run(store, market, START)
    market.kalshi.failure = new Error("Kalshi is away.")
    const report = await run(store, market, CLOSE)
    expect(report.did.desk).toBe("partial")
    expect(report.did.predictions).toBe(0)
    expect(report.did.results).toMatchObject({
      outcomes: 0,
      waiting: 1,
      problem: "Kalshi is away.",
    })
    expect(report.left).toContain(
      "1 finished event waits for a result or for their trades to be counted."
    )
    expect(market.hubsRunning()).toBe(0)

    // The next minute it is back, and nothing was lost.
    market.kalshi.failure = null
    const next = await run(store, market, CLOSE + MINUTE)
    expect(next.did.results).toMatchObject({
      outcomes: 1,
      tapes: 1,
      waiting: 0,
    })
  })

  it("gets every result of seven hours in which it did not run", async () => {
    const store = blobLike()
    const market = fakeMarket()
    await run(store, market, START)
    const back = START + 7 * HOUR
    const closed = (await readResultsState(store)).events.filter(
      ({ closeTs }) => closeTs <= back
    )
    // The window that was open, and the hour.
    expect(closed.length).toBeGreaterThanOrEqual(2)
    const expected = closed.flatMap(({ open }) => open).sort()
    expect(expected).toContain(WINDOW)

    const found: string[] = []
    for (let at = back; at < back + 3 * MINUTE; at += MINUTE) {
      const report = await run(store, market, at)
      expect(report.did.results).toMatchObject({ gaveUp: 0, problem: null })
      const { outcomes } = await readMinutes(store, at, at)
      found.push(...outcomes.map(({ ticker }) => ticker))
    }
    expect(found.sort()).toEqual(expected)
    const waiting = (await readResultsState(store)).events
    expect(waiting.filter(({ closeTs }) => closeTs <= back)).toEqual([])
  })

  it("has failed when no odds were written down, and says why", async () => {
    const good = await run(blobLike(), fakeMarket(), START)
    expect(good.failed).toBeUndefined()

    const market = fakeMarket()
    market.kalshi.failure = new Error("Kalshi is away.")
    const away = await run(blobLike(), market, START)
    expect(away.failed).toBe("No odds were written down for this minute.")
  })

  it("has failed when the odds could not be saved", async () => {
    const store: DocumentStore = {
      ...blobLike(),
      compareAndSwap: () => Promise.reject(new Error("The store is full.")),
    }
    const report = await run(store, fakeMarket(), START)
    expect(report.did.predictions).toBe(0)
    expect(report.failed).toContain("No odds were written down")
    expect(report.did.problems).toContain("The store is full.")
  })

  it("has failed when the database cannot be reached, with the odds safe in the journal", async () => {
    const store = blobLike()
    const report = await run(store, fakeMarket(), START, {
      openDb: () => Promise.reject(new Error("No connection.")),
    })
    expect(report.failed).toBe(
      "The journal could not be copied into the database."
    )
    expect(report.did.problems).toEqual(["No connection."])
    expect(report.did.predictions).toBeGreaterThan(0)
    // It is not tried again in the same quarter of an hour, so the next minute is a good one.
    const next = await run(store, fakeMarket(), START + MINUTE)
    expect(next.failed).toBeUndefined()
  })

  it("has failed when the database is full, with the odds safe in the journal", async () => {
    const store = blobLike()
    // The job asks for the size first, and for nothing else once it is too big.
    const sizes = [{ bytes: 900_000_001 }]
    const full = { select: () => ({ from: () => Promise.resolve(sizes) }) }
    const report = await run(store, fakeMarket(), START, {
      openDb: () => Promise.resolve(full as unknown as Db),
    })
    expect(report.did.journal).toMatchObject({
      status: "database_full",
      copied: 0,
    })
    expect(report.failed).toBe(
      "The database has reached the journal's limit, so nothing more is copied into it."
    )
    expect(report.did.predictions).toBeGreaterThan(0)
  })

  it("does not wait for a Bitcoin history that never comes", async () => {
    const store = blobLike()
    const market = fakeMarket()
    const report = await run(store, market, START, {
      history: () => new Promise(() => undefined),
    })
    // No history, no odds of our own: nothing is written down as a prediction.
    expect(report.did.predictions).toBe(0)
    expect(report.did.problems).toEqual([
      "Bitcoin's last hours could not be read in time, so this minute has no odds.",
    ])
    expect(report.tookMs).toBeGreaterThanOrEqual(25 * SECOND)
    expect(report.tookMs).toBeLessThan(40 * SECOND)
    expect(market.hubsRunning()).toBe(0)

    const failing = await run(store, market, START + MINUTE, {
      history: () => Promise.reject(new Error("No exchange answered.")),
    })
    expect(failing.did.predictions).toBe(0)
    expect(failing.did.problems).toHaveLength(1)
    // It did not sit out its patience for something that had already failed.
    expect(failing.tookMs).toBeLessThan(20 * SECOND)
  })

  it("answers when the store is away", async () => {
    const market = fakeMarket()
    const broken: DocumentStore = {
      ...memoryStore(),
      kind: "blob",
      read: () => Promise.reject(new Error("The Blob store did not answer.")),
    }
    const report = await run(broken, market, START)
    expect(report.did.problems).toContain("The Blob store did not answer.")
    expect(report.did.predictions).toBeGreaterThanOrEqual(0)
    expect(market.hubsRunning()).toBe(0)
  })

  it("stops well before the function is cut off", async () => {
    const store = blobLike()
    const market = fakeMarket()
    market.kalshi.failure = new Error("Kalshi is away.")
    // Finished markets that never arrive.
    const stuck: MinuteRequest["load"] = (_request, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new Error("The request was stopped."))
        )
      })
    const report = await run(store, market, START, {
      load: stuck,
      deadline: START + 60 * SECOND,
    })
    expect(report.tookMs).toBeLessThanOrEqual(50 * SECOND)
    expect(report.did.learning).toEqual({
      steps: 0,
      state: "behind",
      between: 0,
      problem: null,
    })
    expect(report.left).toContain(
      "There are finished markets left to learn from."
    )
    expect(market.hubsRunning()).toBe(0)
  })
})
