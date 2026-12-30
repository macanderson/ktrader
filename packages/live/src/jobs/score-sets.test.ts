import type { MarketBars } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT, runMoneyOf } from "@ktrader/core/account"
import type { PlanMarket } from "@ktrader/core/plan-legs"
import { runSetBacktest } from "@ktrader/core/sim/backtest"
import {
  BEST_SETUPS,
  setKey,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { Clock } from "../clock"
import { readSetScores, type SetScore } from "../scores"
import { SCORING } from "./score-days"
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
  BTC,
  clockAt,
  DAY,
  ETH,
  MINUTE,
  NIGHTLY,
  NOW,
  OWNER,
  publish,
  SECOND,
  usual,
  watched,
  WINDOW,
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
const TWICE = setOf(
  "Bitcoin twice",
  [ALWAYS, BITCOIN],
  [
    { ...ALWAYS, hash: "again-hash" },
    { ...BITCOIN, share: 0.5 },
  ]
)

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
    maxMarkets,
  }: {
    clock?: Clock
    sets?: readonly ScoredSet[]
    catalog?: readonly ScoredStrategy[]
    seconds?: number
    maxMarkets?: number
  } = {}
) =>
  runScoreStrategies({
    store,
    clock,
    viewer: OWNER,
    catalog,
    datasets: [BTC, ETH],
    sets,
    maxMarkets,
    deadline: clock.now() + seconds * SECOND,
  })

const linesOf = async (
  store: DocumentStore
): Promise<Record<string, SetScore>> =>
  (await readSetScores(store, OWNER))?.sets ?? {}

const versionOf = async (store: DocumentStore, id: string) =>
  (await loadDataset(store, id))?.info.version

describe("the sets of the scores job", () => {
  it("get what the core's own test of a set makes, on the days that all of its strategies have, and say from when to when", async () => {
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
      scoring: SCORING,
      // Ethereum's first day to Bitcoin's last one.
      from: BEGIN + 5 * DAY,
      through: BEGIN + 45 * DAY,
      days: 40,
      account: runMoneyOf(expected.account),
    })
    expect(expected.account.trades).toBeGreaterThan(0)
    expect(expected.account.kScores?.profit).toBeGreaterThanOrEqual(1)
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
    expect((await linesOf(store))[keyOfSet(PAIR)]).toMatchObject({ days: 1 })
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

  it("read the newest days only, all coins equally far back", async () => {
    const store = blobLike()
    await publish(store, BTC, usual(6))
    await publish(store, ETH, etherDays(0, 6))
    await run(store, { maxMarkets: 2 * (2 * (DAY / WINDOW) + 1) })
    expect((await linesOf(store))[keyOfSet(PAIR)]).toMatchObject({
      days: 2,
      from: BEGIN + 4 * DAY,
      through: BEGIN + 6 * DAY,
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

  it("are the setups of several strategies, and one strategy with half a stake", () => {
    expect(SCORED_SETS.map(({ name }) => name)).toEqual(
      BEST_SETUPS.filter(({ strategies }) => strategies.length > 1).map(
        ({ name }) => name
      )
    )
    const keys = SCORED_SETS.map(keyOfSet)
    expect(new Set(keys).size).toBe(keys.length)
    for (const { hash } of STRATEGY_VERSIONS) expect(keys).not.toContain(hash)

    const [version] = STRATEGY_VERSIONS
    const alone = (share: number) =>
      setsOf([
        {
          name: "Alone",
          note: "",
          strategies: [{ versions: [version!.id], coin: "BTC", share }],
        },
      ])
    expect(alone(1)).toEqual([])
    expect(alone(0.5).map(keyOfSet)).toEqual([
      setKey([{ hash: version!.hash, series: "KXBTC15M", share: 0.5 }]),
    ])
  })
})
