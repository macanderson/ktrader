import type { KnownEvent, MarketBars } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT, runMoneyOf } from "@ktrader/core/account"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import { runSetBacktest } from "@ktrader/core/sim/backtest"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
import { SCORING } from "@ktrader/core/sim/scoring"
import {
  BEST_SETUPS,
  setKey,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset, updateDocument } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { Clock } from "../clock"
import {
  readScores,
  readSetScores,
  scoresDocument,
  SET_SCORING,
  type SetScore,
  setScoresDocument,
} from "../scores"
import { keyOfSet, SCORED_SETS, type ScoredSet, setsOf } from "./score-sets"
import {
  runScoreStrategies,
  SCORE_LEASE,
  type ScoredStrategy,
} from "./score-strategies"
import { blobLike } from "./testing/market"
import {
  ALWAYS,
  BEGIN,
  BOLD,
  BTC,
  clockAt,
  DAY,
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
} from "./testing/scores"

const setOf = (
  name: string,
  ...parts: [strategy: ScoredStrategy, market: PlanMarket][]
): ScoredSet => ({
  name,
  parts: parts.map(([{ hash, rule }, market]) => ({ hash, rule, market })),
})
const BITCOIN: PlanMarket = { series: BTC.series, share: 1 }
const ETHER: PlanMarket = { series: ETH.series, share: 0.25, grows: true }
const PAIR = setOf("Two coins", [ALWAYS, BITCOIN], [ALWAYS, ETHER])
const ALONE = setOf("Bitcoin alone", [ALWAYS, BITCOIN])
const TWICE = setOf(
  "Bitcoin twice",
  [ALWAYS, BITCOIN],
  [
    { ...ALWAYS, hash: "again-hash" },
    { ...BITCOIN, share: 0.5 },
  ]
)

const versionOfId = (id: string) => versionWhere((one) => one.id === id)

/** Contracts of another coin at the same times. */
const etherDays = (from: number, to: number): MarketBars[][] =>
  usual(to)
    .slice(from)
    .map((day) =>
      day.map((market) => ({ ...market, ticker: `ETH-${market.ticker}` }))
    )

const run = (
  store: DocumentStore,
  {
    clock = clockAt(NOW),
    sets = [PAIR],
    catalog = [],
    seconds = 800,
    setDays,
  }: {
    clock?: Clock
    sets?: readonly ScoredSet[]
    catalog?: readonly ScoredStrategy[]
    seconds?: number
    setDays?: number
  } = {}
) =>
  runScoreStrategies({
    store,
    clock,
    viewer: OWNER,
    openDb: () => Promise.resolve(null),
    catalog,
    datasets: [BTC, ETH, HOURLY],
    sets,
    setDays,
    deadline: clock.now() + seconds * SECOND,
  })

const linesOf = async (
  store: DocumentStore
): Promise<Record<string, SetScore>> =>
  (await readSetScores(store, OWNER, "person"))?.sets ?? {}

const mapValues = <Line>(
  lines: Readonly<Record<string, Line>> | undefined,
  change: (line: Line) => Line
): Record<string, Line> =>
  Object.fromEntries(
    Object.entries(lines ?? {}).map(([key, line]) => [key, change(line)])
  )

const versionOf = async (store: DocumentStore, id: string) =>
  (await loadDataset(store, id))?.info.version

describe("the sets of the scores job", () => {
  it("get what the core's own test of a set makes, and say from when to when, and who joined when", async () => {
    const store = blobLike()
    const [bitcoin, ether] = [usual(45), etherDays(5, 48)]
    await publish(store, BTC, bitcoin)
    await publish(store, ETH, ether)
    const report = await run(store)
    expect(report).toMatchObject({
      job: "scores",
      left: null,
      did: { state: "up_to_date", tested: { sets: 1 }, problem: null },
    })
    const about = { version: "any", lockedFrom: Infinity }
    const expected = runSetBacktest({
      parts: [
        {
          rule: ALWAYS.rule,
          share: 1,
          dataset: { id: "btc-15m", ...about },
          markets: bitcoin.flat(),
        },
        {
          rule: ALWAYS.rule,
          share: 0.25,
          grows: true,
          dataset: { id: "eth-15m", ...about },
          markets: ether.flat(),
        },
      ],
      reaction: BOT_REACTION,
      locked: false,
      account: DEFAULT_ACCOUNT,
    })
    const line = (await linesOf(store))[keyOfSet(PAIR)]
    expect(line).toEqual({
      parts: [
        { hash: ALWAYS.hash, series: "KXBTC15M", share: 1 },
        { hash: ALWAYS.hash, series: "KXETH15M", share: 0.25, grows: true },
      ],
      testedTs: NOW,
      versions: {
        "btc-15m": await versionOf(store, "btc-15m"),
        "eth-15m": await versionOf(store, "eth-15m"),
      },
      scoring: SET_SCORING,
      from: BEGIN,
      through: BEGIN + 45 * DAY,
      days: 45,
      joined: [null, BEGIN + 5 * DAY],
      account: runMoneyOf(expected.account),
    })
    expect(expected.account.trades).toBeGreaterThan(0)
    expect(expected.account.kScores?.profit).toBeGreaterThanOrEqual(1)
  })

  it("stay out around the news of the days that know theirs, each coin for itself", async () => {
    // Our odds earn no trust in the first two weeks, and until then the account buys nothing.
    const DAYS = 20
    const pairOf = (strategy: ScoredStrategy) =>
      setOf("Two coins", [strategy, BITCOIN], [strategy, ETHER])
    const [bold, careful] = [pairOf(BOLD), pairOf(ALWAYS)]
    /** What each set ended with. Ether's days never know their news. */
    const endsWith = async (events?: Record<number, KnownEvent[]>) => {
      const store = blobLike()
      await publish(store, BTC, usual(DAYS), events)
      await publish(store, ETH, etherDays(0, DAYS))
      await run(store, { sets: [bold, careful] })
      const lines = await linesOf(store)
      return [bold, careful].map((set) => {
        const line = lines[keyOfSet(set)]
        return line && "account" in line ? line.account.end : null
      })
    }
    const [all] = await endsWith()
    expect(all).toEqual(expect.any(Number))
    expect(await endsWith()).toEqual([all, all])
    expect(await endsWith({ [DAYS - 2]: [] })).toEqual([all, all])

    const news = [newsOn(DAYS - 2, 3)]
    const [from, to] = [BEGIN + (DAYS - 2) * DAY, BEGIN + (DAYS - 1) * DAY]
    const about = { version: "any", lockedFrom: Infinity }
    const { account } = runSetBacktest({
      parts: [
        {
          rule: ALWAYS.rule,
          share: 1,
          dataset: { id: "btc-15m", ...about },
          markets: usual(DAYS).flat(),
          calendar: [{ from, to, events: news }],
        },
        {
          rule: ALWAYS.rule,
          share: 0.25,
          grows: true,
          dataset: { id: "eth-15m", ...about },
          markets: etherDays(0, DAYS).flat(),
        },
      ],
      reaction: BOT_REACTION,
      locked: false,
      account: DEFAULT_ACCOUNT,
    })
    expect(account.end).not.toBe(all)
    expect(await endsWith({ [DAYS - 2]: news })).toEqual([all, account.end])
  })

  it("write one document and the lease of the job, and nothing that a bot reads", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    const written = new Set<string>()
    await run(
      {
        ...store,
        compareAndSwap: (name, body, etag) => {
          written.add(name)
          return store.compareAndSwap(name, body, etag)
        },
        write: (name, body) => {
          written.add(name)
          return store.write(name, body)
        },
      },
      { sets: [TWICE] }
    )
    expect([...written].sort()).toEqual([
      `jobs/leases/${SCORE_LEASE}.json`,
      "strategies/owner/scores/sets.json",
    ])
  })

  it("are tested again when one of their coins has new days that stood still for an hour, and not before", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(3))
    await publish(store, ETH, etherDays(0, 3))
    // The strategies' own lines keep since when the job knows a version.
    const at = async (ms: number) =>
      (await run(store, { catalog: [ALWAYS], clock: clockAt(NOW + ms) })).did
        .tested.sets
    expect(await at(0)).toBe(1)
    expect(await at(5 * MINUTE)).toBeUndefined()
    await publish(store, ETH, etherDays(0, 4))
    expect(await at(10 * MINUTE)).toBeUndefined()
    expect(await at(70 * MINUTE)).toBe(1)
    expect((await linesOf(store))[keyOfSet(PAIR)]).toMatchObject({
      testedTs: NOW + 70 * MINUTE,
      days: 3,
    })
    // A day after the last test it no longer waits for the other coin.
    await publish(store, BTC, usual(4))
    expect(await at(70 * MINUTE + DAY)).toBe(1)
    expect((await linesOf(store))[keyOfSet(PAIR)]).toMatchObject({ days: 4 })
  })

  it("get another line when a strategy, a coin, a share, or their order changes, and the old line goes", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await publish(store, ETH, etherDays(0, 2))
    await run(store, { sets: [PAIR, TWICE] })
    const keys = async () => Object.keys(await linesOf(store))
    expect(await keys()).toEqual([keyOfSet(PAIR), keyOfSet(TWICE)])
    const other = setOf(
      PAIR.name,
      [ALWAYS, BITCOIN],
      [ALWAYS, { ...ETHER, share: 0.5 }]
    )
    const { did } = await run(store, { sets: [other, TWICE] })
    expect(did.tested).toEqual({ sets: 1 })
    expect((await keys()).sort()).toEqual(
      [keyOfSet(other), keyOfSet(TWICE)].sort()
    )
    // Also when nothing is due. Another name is no change.
    expect(
      (await run(store, { sets: [{ ...TWICE, name: "New" }] })).did.tested
    ).toEqual({})
    expect(await keys()).toEqual([keyOfSet(TWICE)])
  })

  it("are tested again when the way of testing sets has changed, and only then on the same days", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await run(store, { sets: [ALONE] })
    const key = keyOfSet(ALONE)
    const again = async () => (await run(store, { sets: [ALONE] })).did.tested
    expect(await again()).toEqual({})
    const line = (await linesOf(store))[key]
    if (!line) throw new Error("The set was tested.")
    await updateDocument(store, setScoresDocument(OWNER), () => ({
      sets: { [key]: { ...line, scoring: SET_SCORING - 1 } },
    }))
    // Nobody reads the old one any more, and for the job it is due.
    expect(await linesOf(store)).toEqual({})
    expect(await again()).toEqual({ sets: 1 })
    expect((await linesOf(store))[key]?.scoring).toBe(SET_SCORING)
  })

  it("come back first with their strategies when the way of scoring has changed, and last on any other night", async () => {
    const store = blobLike()
    // The strategy of the set stands behind the other one in the catalog.
    const work = { sets: [ALONE], catalog: [BOLD, ALWAYS] }
    /** What was tested on that night, in order. Every test takes a second. */
    const night = async (nth: number): Promise<string[]> => {
      await publish(store, BTC, usual(2 + nth))
      const begin = NOW + 2 * nth * DAY
      const clock = clockAt(begin)
      await run(
        watched(store, () => clock.pass(SECOND)),
        { ...work, clock }
      )
      const saved = await readScores(store, OWNER, BTC.id, "person")
      return Object.entries({
        ...saved?.strategies,
        ...(await linesOf(store)),
      })
        .filter(([, { testedTs }]) => testedTs >= begin)
        .sort(([, one], [, other]) => one.testedTs - other.testedTs)
        .map(([key]) => key)
    }
    const set = keyOfSet(ALONE)
    expect(await night(0)).toEqual([BOLD.hash, ALWAYS.hash, set])
    await updateDocument(store, scoresDocument(OWNER, BTC.id), (saved) => ({
      ...saved,
      strategies: mapValues(saved?.strategies, (line) => ({
        ...line,
        scoring: SCORING - 1,
      })),
    }))
    await updateDocument(store, setScoresDocument(OWNER), (saved) => ({
      sets: mapValues(saved?.sets, (line) => ({
        ...line,
        scoring: SET_SCORING - 1,
      })),
    }))
    expect(await night(1)).toEqual([ALWAYS.hash, set, BOLD.hash])
    expect(await night(2)).toEqual([ALWAYS.hash, BOLD.hash, set])
  })

  it("say why one of them cannot be tested, and ask again with new days", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await publish(store, ETH, etherDays(2, 4))
    const nightly = setOf("Nights", [ALWAYS, BITCOIN], [NIGHTLY, ETHER])
    const report = await run(store, { sets: [nightly, PAIR] })
    expect(report.failed).toBeUndefined()
    expect(report.did.problem).toContain(
      "Nights: On Ethereum: No day of this data has the nightly numbers yet."
    )
    expect(await linesOf(store)).toMatchObject({
      [keyOfSet(nightly)]: {
        problem:
          "On Ethereum: No day of this data has the nightly numbers yet.",
      },
      [keyOfSet(PAIR)]: {
        problem:
          "There is no day for which every strategy of this set has data.",
      },
    })
    expect((await run(store, { sets: [nightly, PAIR] })).did.tested).toEqual({})
    await publish(store, ETH, etherDays(1, 4))
    await run(store, { clock: clockAt(NOW + DAY) })
    expect((await linesOf(store))[keyOfSet(PAIR)]).toMatchObject({
      days: 2,
      joined: [null, BEGIN + DAY],
    })
  })

  it("wait for a coin without a saved day", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    expect((await run(store)).did).toMatchObject({
      state: "up_to_date",
      tested: {},
      problem: null,
    })
    expect(await linesOf(store)).toEqual({})
  })

  it("read the newest days of the first strategy only, whatever else a set trades", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(6))
    await publish(store, ETH, etherDays(0, 7))
    await run(store, { sets: [PAIR, TWICE, ALONE], setDays: 2 })
    const lines = await linesOf(store)
    for (const set of [PAIR, TWICE, ALONE])
      expect(lines[keyOfSet(set)]).toMatchObject({
        days: 2,
        from: BEGIN + 4 * DAY,
        through: BEGIN + 6 * DAY,
      })
  })

  it("test a ladder rule on its hours, which are all that they keep of the levels", async () => {
    const store = blobLike()
    const days = bitcoinDays({ seed: 1, days: 3, firstDay: BEGIN })
    const windows = days.map((day) => day.windows)
    const levels = days.map((day) => withWindowStrikes(day.hourly, day.windows))
    await publish(store, BTC, windows)
    await publish(store, HOURLY, levels.slice(1))
    // Both trust ktrader's own odds from the first day on, so both trade on made-up days.
    const main = versionOfId("above-98@1")
    const ladder = versionOfId("ladder-above-98@1")
    const share = { share: 0.25, grows: true } as const
    const set = setOf(
      "With hours",
      [main, BITCOIN],
      [ladder, { series: HOURLY.series, ...share }]
    )
    await run(store, { sets: [set] })
    const about = { version: "any", lockedFrom: Infinity }
    const { account, joined } = runSetBacktest({
      parts: [
        {
          ...{ rule: main.rule, share: 1, markets: windows.flat() },
          dataset: { id: "btc-15m", ...about },
        },
        {
          ...{ rule: ladder.rule, ...share, markets: levels.slice(1).flat() },
          dataset: { id: "btc-hourly", ...about },
        },
      ],
      reaction: BOT_REACTION,
      locked: false,
      account: DEFAULT_ACCOUNT,
    })
    expect(account.parts.every(({ trades }) => trades > 0)).toBe(true)
    expect((await linesOf(store))[keyOfSet(set)]).toMatchObject({
      days: 3,
      joined,
      account: runMoneyOf(account),
    })
  })

  it("come after the strategies, each written at once, while twice the longest test still fits", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await publish(store, ETH, etherDays(0, 2))
    const clock = clockAt(NOW)
    const order: string[] = []
    // Every write takes a hundred seconds, and the job has 425: 15 of them are its margin.
    const slow = watched(store, (name) => {
      order.push(name.split("/").at(-1)!)
      clock.pass(100 * SECOND)
    })
    const report = await run(slow, {
      clock,
      catalog: [ALWAYS],
      sets: [PAIR, TWICE],
      seconds: 425,
    })
    expect(order).toEqual(["btc-15m.json", "eth-15m.json", "sets.json"])
    expect(report.did).toMatchObject({
      state: "behind",
      tested: { "btc-15m": 1, "eth-15m": 1, sets: 1 },
    })
    const next = await run(store, { sets: [PAIR, TWICE] })
    expect(next.did).toMatchObject({ state: "up_to_date", tested: { sets: 1 } })
    expect(Object.keys(await linesOf(store))).toHaveLength(2)
  })

  it("leave one with a damaged day to the next run, and test the others", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await publish(store, ETH, etherDays(0, 2))
    const { documents } = await store.list("datasets/shards/eth-15m/", null)
    await store.write(documents[0]!.name, new Uint8Array([1, 2, 3]))
    const report = await run(store, { sets: [PAIR, TWICE] })
    expect(report.failed).toBeUndefined()
    expect(report.did.tested).toEqual({ sets: 1 })
    expect(report.did.problem).toContain("Two coins: A saved day of the data")
    expect(Object.keys(await linesOf(store))).toEqual([keyOfSet(TWICE)])
  })

  it("write a damaged document anew", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(2))
    await store.write(
      "strategies/owner/scores/sets.json",
      new TextEncoder().encode("{broken")
    )
    await run(store, { sets: [TWICE] })
    expect((await linesOf(store))[keyOfSet(TWICE)]).toHaveProperty("account")
  })

  it("are all setups for the newest engine first, and then what an older engine trades of them", () => {
    const newest = SCORED_SETS.slice(0, BEST_SETUPS.length)
    expect(newest.map(({ name }) => name)).toEqual(
      BEST_SETUPS.map(({ name }) => name)
    )
    const keys = SCORED_SETS.map(keyOfSet)
    expect(new Set(keys).size).toBe(keys.length)
    for (const { hash } of STRATEGY_VERSIONS) expect(keys).not.toContain(hash)
    // Nobody has to test more a night than the job has time for.
    expect(SCORED_SETS.length).toBeLessThanOrEqual(12)

    const [older, newer] = [
      versionOfId("learned-odds@5"),
      versionOfId("learned-odds@10"),
    ]
    const setup = {
      name: "Alone",
      note: "",
      strategies: [{ versions: [newer.id, older.id], coin: "BTC", share: 1 }],
    }
    expect(setsOf([setup]).map(keyOfSet)).toEqual(
      [newer, older].map(({ hash }) =>
        setKey([{ hash, series: "KXBTC15M", share: 1 }])
      )
    )
    // An older engine than it needs leaves it out.
    const only = {
      ...setup,
      strategies: [{ versions: [newer.id], coin: "BTC", share: 1 }],
    }
    expect(setsOf([only]).map(keyOfSet)).toEqual([
      setKey([{ hash: newer.hash, series: "KXBTC15M", share: 1 }]),
    ])
  })
})
