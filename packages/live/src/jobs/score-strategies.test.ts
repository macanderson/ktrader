import type { KnownEvent, MarketBars } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT, runMoneyOf } from "@ktrader/core/account"
import { runBacktest } from "@ktrader/core/sim/backtest"
import { SCORING } from "@ktrader/core/sim/scoring"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { Clock } from "../clock"
import { readScores, scoresDocument } from "../scores"
import type { StrategyScore } from "../scores"
import { takeLease } from "./lease"
import {
  runScoreStrategies,
  SCORE_LEASE,
  type ScoredDataset,
  type ScoredStrategy,
  type ScoreStrategiesRequest,
} from "./score-strategies"
import { writeLooks } from "../testing/looks"
import { blobLike } from "./testing/market"
import {
  ALWAYS,
  BEGIN,
  BOLD,
  BTC,
  clockAt,
  DAY,
  dayOfMarkets,
  ETH,
  HOURLY,
  MINUTE,
  newsOn,
  NIGHTLY,
  NOW,
  OWNER,
  publish,
  SECOND,
  usual,
  versionWhere,
  watched,
  WINDOW,
} from "./testing/scores"

const LADDER = versionWhere(({ rule }) => rule.market === "above")
const PLAIN = STRATEGY_VERSIONS.filter(
  ({ rule }) => rule.market === "updown"
).slice(0, 3)

const run = (
  store: DocumentStore,
  {
    clock = clockAt(NOW),
    catalog = [ALWAYS],
    datasets = [BTC],
    seconds = 800,
    openDb = () => Promise.resolve(null),
  }: {
    clock?: Clock
    catalog?: readonly ScoredStrategy[]
    datasets?: readonly ScoredDataset[]
    seconds?: number
    openDb?: ScoreStrategiesRequest["openDb"]
  } = {}
) =>
  runScoreStrategies({
    store,
    clock,
    viewer: OWNER,
    openDb,
    catalog,
    datasets,
    // `score-sets.test.ts` is about them.
    sets: [],
    deadline: clock.now() + seconds * SECOND,
  })

const linesOf = async (
  store: DocumentStore,
  id = "btc-15m"
): Promise<Record<string, StrategyScore>> =>
  (await readScores(store, OWNER, id, "person"))?.strategies ?? {}

/** The days with tickers of Bitcoin's series, which the looks at its books go by. */
const named = (days: MarketBars[][]): MarketBars[][] =>
  days.map((day) =>
    day.map((market) => ({
      ...market,
      ticker: `${BTC.series}-${market.ticker}`,
    }))
  )

describe("runScoreStrategies", () => {
  it("gives each strategy the numbers of the Backtest page's own test on every day, locked ones too", async () => {
    const store = blobLike()
    // Twenty days with a trade are the fewest that K scores are drawn from.
    const days = usual(45)
    await publish(store, BTC, days)
    const report = await run(store)
    expect(report).toMatchObject({
      job: "scores",
      left: null,
      did: { state: "up_to_date", tested: { "btc-15m": 1 }, problem: null },
    })
    const line = (await linesOf(store))[ALWAYS.hash]
    const expected = runBacktest({
      rule: ALWAYS.rule,
      reaction: BOT_REACTION,
      dataset: { id: "btc-15m", version: "any", lockedFrom: Infinity },
      markets: days.flat(),
      locked: false,
      tried: 1,
      account: DEFAULT_ACCOUNT,
    })
    if (!line || "problem" in line) throw new Error("It was not tested.")
    expect(line.days).toBe(45)
    expect(line.stats).toEqual(expected.all)
    expect(line.stats.trades).toBeGreaterThan(0)
    expect(line.account).toEqual(
      expected.account && runMoneyOf(expected.account)
    )
    expect(line.account?.kScores?.profit).toBeGreaterThanOrEqual(1)
    expect(line).toMatchObject({
      parts: [{ hash: ALWAYS.hash, share: 1 }],
      testedTs: NOW,
      scoring: SCORING,
      from: BEGIN,
      through: BEGIN + 45 * DAY,
    })
  })

  it("buys no more than the bot saw in the order books at its own signals", async () => {
    const store = blobLike()
    const days = named(usual(45))
    await publish(store, BTC, days)
    await writeLooks(store, { ...OWNER, side: "paper" }, "run-1", 120, 200)
    await run(store)
    const line = (await linesOf(store))[ALWAYS.hash]
    if (!line || "problem" in line) throw new Error("It was not tested.")
    const expected = runBacktest({
      rule: ALWAYS.rule,
      reaction: BOT_REACTION,
      dataset: { id: "btc-15m", version: "any", lockedFrom: Infinity },
      markets: days.flat(),
      locked: false,
      tried: 1,
      account: {
        ...DEFAULT_ACCOUNT,
        offers: { [BTC.series]: Array.from({ length: 120 }, () => 200) },
      },
    })
    expect(line.account).toEqual(
      expected.account && runMoneyOf(expected.account)
    )
    expect(line.account?.kScores?.basis?.looks).toBe(120)
  })

  describe("after a measurement", () => {
    const owner = { ...OWNER, side: "paper" } as const
    /** Measured once on 45 days. Then the data has a day more, so there is a test to make. */
    const measured = async (): Promise<DocumentStore> => {
      const store = blobLike()
      await publish(store, BTC, named(usual(45)))
      await writeLooks(store, owner, "run-1", 120, 200)
      await run(store)
      await publish(store, BTC, named(usual(46)))
      return store
    }
    const nextNight = clockAt(NOW + DAY)

    it("goes by that one when the bot's log cannot be read, and says so", async () => {
      const store = await measured()
      const report = await run(
        {
          ...store,
          read: (name) =>
            name.includes("/signals/")
              ? Promise.reject(new Error("The log is gone."))
              : store.read(name),
        },
        { clock: nextNight }
      )
      expect(report.did).toMatchObject({
        tested: { "btc-15m": 1 },
        problem: "What order books offer: The log is gone.",
      })
      const line = (await linesOf(store))[ALWAYS.hash]
      if (!line || "problem" in line) throw new Error("It was not tested.")
      expect(line.account?.kScores?.basis?.looks).toBe(120)
    })

    it("tests nothing while nobody can say which runs were deleted, and leaves it to the next run", async () => {
      const store = await measured()
      const before = await linesOf(store)
      const report = await run(store, {
        clock: nextNight,
        openDb: () => Promise.reject(new Error("The database is asleep.")),
      })
      expect(report.did).toEqual({
        state: "behind",
        tested: {},
        problem: "The database is asleep.",
      })
      expect(await linesOf(store)).toEqual(before)
      const again = await run(store, { clock: clockAt(NOW + DAY + MINUTE) })
      expect(again.did.tested).toEqual({ "btc-15m": 1 })
    })
  })

  it("stays out around news on the days that know theirs, as the bot did", async () => {
    const tradesWith = async (events?: Record<number, KnownEvent[]>) => {
      const store = blobLike()
      await publish(store, BTC, usual(3), events)
      await run(store, { catalog: [BOLD, ALWAYS] })
      const lines = await linesOf(store)
      return [BOLD, ALWAYS].map(({ hash }) => {
        const line = lines[hash]
        return line && !("problem" in line) ? line.stats.trades : null
      })
    }
    const [all] = await tradesWith()
    expect(all).toBeGreaterThan(0)
    // No day knows its news, or the day that does had none.
    expect(await tradesWith()).toEqual([all, all])
    expect(await tradesWith({ 1: [] })).toEqual([all, all])
    expect(await tradesWith({ 1: [newsOn(1, 3)] })).toEqual([
      all,
      (all ?? 0) - 3 * 4,
    ])
  })

  it("tests again when the dataset has a new day, and not before", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(3))
    await run(store)
    const quiet = await run(store, { clock: clockAt(NOW + MINUTE) })
    expect(quiet.did).toMatchObject({ state: "up_to_date", tested: {} })
    await publish(store, BTC, usual(4))
    const again = await run(store, { clock: clockAt(NOW + DAY) })
    expect(again.did.tested).toEqual({ "btc-15m": 1 })
    expect((await linesOf(store))[ALWAYS.hash]).toMatchObject({
      testedTs: NOW + DAY,
      days: 4,
    })
  })

  it("writes its own documents and its lease, and nothing that a bot reads", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    const written = new Set<string>()
    const note = (name: string): void => void written.add(name)
    await run({
      ...store,
      compareAndSwap: (name, body, etag) => {
        note(name)
        return store.compareAndSwap(name, body, etag)
      },
      write: (name, body) => {
        note(name)
        return store.write(name, body)
      },
    })
    expect([...written].sort()).toEqual([
      `jobs/leases/${SCORE_LEASE}.json`,
      "strategies/owner/scores/btc-15m.json",
    ])
  })

  it("waits out a version that keeps changing: an hour of rest, or a day since the last test", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(3))
    await run(store)
    const at = (ms: number) => run(store, { clock: clockAt(NOW + ms) })
    await publish(store, BTC, usual(4))
    expect((await at(10 * MINUTE)).did.tested).toEqual({})
    await publish(store, BTC, usual(5))
    expect((await at(50 * MINUTE)).did.tested).toEqual({})
    // Not an hour yet since the newest one was first seen.
    expect((await at(100 * MINUTE)).did.tested).toEqual({})
    expect((await at(110 * MINUTE)).did.tested).toEqual({ "btc-15m": 1 })
    await publish(store, BTC, usual(6))
    expect((await at(110 * MINUTE + DAY)).did.tested).toEqual({ "btc-15m": 1 })
  })

  it("reads the newest days only, up to the markets that fit", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(4))
    await runScoreStrategies({
      store,
      clock: clockAt(NOW),
      viewer: OWNER,
      openDb: () => Promise.resolve(null),
      catalog: [ALWAYS],
      datasets: [BTC],
      sets: [],
      deadline: NOW + 800 * SECOND,
      maxMarkets: 2 * (DAY / WINDOW) + 1,
    })
    expect((await linesOf(store))[ALWAYS.hash]).toMatchObject({
      days: 2,
      from: BEGIN + 2 * DAY,
      through: BEGIN + 4 * DAY,
    })
  })

  it("tests again when the way of scoring changed", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(3))
    await run(store)
    const lines = await linesOf(store)
    const line = lines[ALWAYS.hash]
    if (!line) throw new Error("It was not tested.")
    await scoresDocument(OWNER, "btc-15m").save(store, {
      strategies: { [ALWAYS.hash]: { ...line, scoring: SCORING - 1 } },
    })
    expect((await run(store)).did.tested).toEqual({ "btc-15m": 1 })
  })

  it("takes the pairs never tested first, then the oldest test, and Bitcoin's 15 minutes before the others among equals", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await publish(store, ETH, usual(2))
    const order: string[] = []
    const log = watched(store, (name) => order.push(name.split("/").at(-1)!))
    await run(log, { datasets: [BTC, ETH] })
    expect(order).toEqual(["btc-15m.json", "eth-15m.json"])

    await publish(store, BTC, usual(3))
    await publish(store, ETH, usual(3))
    await run(store, { datasets: [BTC, ETH], clock: clockAt(NOW + DAY) })
    await publish(store, BTC, usual(4))
    await publish(store, ETH, usual(4))
    await run(store, { datasets: [ETH], clock: clockAt(NOW + 2 * DAY) })
    order.length = 0
    await publish(store, ETH, usual(5))
    await run(log, { datasets: [ETH, BTC], clock: clockAt(NOW + 3 * DAY) })
    // Bitcoin's test is older than Ethereum's. Before the tests, each version is noted.
    expect(order.slice(2)).toEqual(["btc-15m.json", "eth-15m.json"])
  })

  it("tests a strategy that was never tested before the ones that were", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await run(store)
    await publish(store, BTC, usual(3))
    const [fresh] = PLAIN
    if (!fresh) throw new Error("The catalog is too small.")
    const clock = clockAt(NOW + DAY)
    // One test fits and no second one.
    const slow = watched(store, () => clock.pass(100 * SECOND))
    await run(slow, { clock, catalog: [ALWAYS, fresh], seconds: 265 })
    const lines = await linesOf(store)
    expect(lines[fresh.hash]?.testedTs).toBeGreaterThan(NOW)
    expect(lines[ALWAYS.hash]?.testedTs).toBe(NOW)
  })

  it("writes each test at once, and starts another only when twice the longest still fits", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    const clock = clockAt(NOW)
    // Every test takes a hundred seconds, and the job has 325: 15 of them are its margin.
    const slow = watched(store, () => clock.pass(100 * SECOND))
    const report = await run(slow, { clock, catalog: PLAIN, seconds: 325 })
    expect(report.did).toMatchObject({
      state: "behind",
      tested: { "btc-15m": 2 },
    })
    expect(report.left).toContain("The next run carries on.")
    expect(Object.keys(await linesOf(store))).toHaveLength(2)

    const next = await run(store, { catalog: PLAIN })
    expect(next.did).toMatchObject({
      state: "up_to_date",
      tested: { "btc-15m": 1 },
    })
  })

  it("leaves the work to the run that holds the lease", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await takeLease(store, SCORE_LEASE, NOW, NOW + MINUTE)
    const report = await run(store)
    expect(report.did).toMatchObject({ state: "busy", tested: {} })
    expect(await linesOf(store)).toEqual({})
  })

  it("tests a strategy with nightly numbers on the days that have those odds only", async () => {
    const store = blobLike()
    const days = [
      ...usual(6),
      ...Array.from({ length: 6 }, (_, i) => dayOfMarkets(6 + i, 0.7)),
    ]
    await publish(store, BTC, days)
    await run(store, { catalog: [NIGHTLY] })
    const line = (await linesOf(store))[NIGHTLY.hash]
    if (!line || "problem" in line) throw new Error("It was not tested.")
    expect(line.days).toBe(6)
    expect(line.from).toBe(BEGIN + 6 * DAY)
    // Six UTC days are seven days in New York, a part of the first among them. Days before would add six.
    expect(line.account?.days).toBe(7)
  })

  it("says why a strategy cannot be tested, and asks again with a new day", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await run(store, { catalog: [NIGHTLY] })
    expect((await linesOf(store))[NIGHTLY.hash]).toMatchObject({
      problem: "No day of this data has the nightly numbers yet.",
      through: BEGIN + 2 * DAY,
    })
    expect((await run(store, { catalog: [NIGHTLY] })).did.tested).toEqual({})
    await publish(store, BTC, [...usual(2), dayOfMarkets(2, 0.7)])
    await run(store, { catalog: [NIGHTLY], clock: clockAt(NOW + DAY) })
    expect((await linesOf(store))[NIGHTLY.hash]).toMatchObject({ days: 1 })
  })

  it.each([
    // The price of the side that is bought, in hundredths of a cent, and the odds of the night.
    ["learned-odds@12", "learned-odds@10", 8_000, 0.95],
    ["above-98@2", "above-98@1", 9_860, 0.995],
  ])(
    "tests %s, which bids below the offer first, and finds what %s finds without the bid",
    async (id, plain, ask, odds) => {
      const store = blobLike()
      const days = Array.from({ length: 30 }, (_, day) =>
        dayOfMarkets(day, odds).map((market) => ({
          ...market,
          // Two steps apart, so that the bid has a place of its own.
          bid: market.bid.map(() => (ask > 9_000 ? ask - 20 : ask - 200)),
          ask: market.ask.map(() => ask),
          result: "yes" as const,
        }))
      )
      await publish(store, BTC, days)
      const both = [id, plain].map((one) =>
        versionWhere((version) => version.id === one)
      )
      expect((await run(store, { catalog: both })).did).toMatchObject({
        tested: { "btc-15m": 2 },
        problem: null,
      })
      const lines = await linesOf(store)
      const [withBid, without] = both.map(({ hash }) => {
        const line = lines[hash]
        if (!line || "problem" in line) throw new Error("It was not tested.")
        return line
      })
      expect(withBid?.stats.trades).toBeGreaterThan(20)
      // Bars of a minute do not show a bid of 5 seconds, so both make the same.
      expect(withBid?.stats).toEqual(without?.stats)
      expect(withBid?.account).toEqual(without?.account)
    }
  )

  it("goes on after a strategy that throws", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    const broken: ScoredStrategy = {
      ...ALWAYS,
      id: "broken",
      hash: "broken-hash",
      rule: {
        ...ALWAYS.rule,
        get entry(): never {
          throw new Error("This rule cannot be read.")
        },
      },
    }
    const report = await run(store, { catalog: [broken, ALWAYS] })
    expect(report.failed).toBeUndefined()
    expect(report.did.tested).toEqual({ "btc-15m": 2 })
    expect(report.did.problem).toBe(
      "broken on btc-15m: This rule cannot be read."
    )
    const lines = await linesOf(store)
    expect(lines["broken-hash"]).toMatchObject({
      problem: "This rule cannot be read.",
    })
    expect(lines[ALWAYS.hash]).toHaveProperty("stats")
  })

  it("tests only the strategies of the dataset's kind of market", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await publish(
      store,
      HOURLY,
      usual(2).map((day) =>
        day.map((market) => ({ ...market, kind: "above" as const }))
      )
    )
    await run(store, { catalog: [ALWAYS, LADDER], datasets: [BTC, HOURLY] })
    expect(Object.keys(await linesOf(store))).toEqual([ALWAYS.hash])
    expect(Object.keys(await linesOf(store, "btc-hourly"))).toEqual([
      LADDER.hash,
    ])
  })

  it("takes out a strategy that left the catalog, also when nothing is due", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await run(store, { catalog: [ALWAYS, ...PLAIN] })
    expect(Object.keys(await linesOf(store))).toHaveLength(4)
    const report = await run(store)
    expect(report.did.tested).toEqual({})
    expect(Object.keys(await linesOf(store))).toEqual([ALWAYS.hash])
  })

  it("writes a damaged document anew", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await store.write(
      "strategies/owner/scores/btc-15m.json",
      new TextEncoder().encode("{broken")
    )
    await run(store)
    expect((await linesOf(store))[ALWAYS.hash]).toHaveProperty("stats")
  })

  it("leaves a dataset with a damaged day to the next run, and tests the others", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await publish(store, ETH, usual(2))
    const { documents } = await store.list("datasets/shards/btc-15m/", null)
    await store.write(documents[0]!.name, new Uint8Array([1, 2, 3]))
    const report = await run(store, { datasets: [BTC, ETH] })
    expect(report.failed).toBeUndefined()
    expect(report.did.tested).toEqual({ "eth-15m": 1 })
    expect(report.did.problem).toContain("btc-15m: A saved day of the data")
    // And nothing was lost.
    expect(await linesOf(store)).toEqual({})
  })

  it("does nothing without file storage, and nothing while no dataset has a day", async () => {
    expect((await run(memoryStore())).did.state).toBe("no_file_storage")
    const empty = await run(blobLike())
    expect(empty.did).toMatchObject({ state: "up_to_date", tested: {} })
  })
})
