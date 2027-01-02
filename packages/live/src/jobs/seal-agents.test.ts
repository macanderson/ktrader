/**
 * What an agent gets of Bitcoin's sealed weeks from the documents of the jobs, on made-up
 * numbers: nothing, until the result of the January test is recorded. A person and a job get
 * the same documents whole. The journal's rows: `readers.test.ts`. The capabilities:
 * `apps/web/server/capabilities/sealed.test.ts`.
 */
import { newYorkDayStart } from "@ktrader/core"
import { SCORING } from "@ktrader/core/sim/scoring"
import { EVERY_SERIES } from "@ktrader/core/plan-legs"
import type { TrackLine } from "@ktrader/core/strategy/track"
import { memoryStore, type Viewer } from "@ktrader/db"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  readScores,
  readSetScores,
  scoresDocument,
  SET_SCORING,
  type SetScore,
  setScoresDocument,
} from "../scores"
import { readStrategies } from "../strategies"
import { sampleScore, writeSampleScores } from "../testing/scores"
import { sampleDays, saveStrategies } from "../testing/strategies"
import { saveTrack } from "../testing/track"
import { readTrack } from "../track"
import { withoutSealed } from "../variables/without-sealed"
import {
  type Caller,
  isSealedDay,
  isSealedMarket,
  isSealedSpec,
  isSealedTicker,
  SEALED_UNTIL,
  SEALED_WORDS,
  sealedAfter,
  sealedFor,
  sealedFrom,
  sealedNote,
  sealedSeries,
} from "./seal"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("./seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = null))

const DAY = 86_400_000
const BITCOIN = "KXBTC15M"
const ETHER = "KXETH15M"
const SEALED = Date.UTC(2026, 11, 6)
const NOW = Date.UTC(2026, 11, 20, 12)
const OWNER: Viewer = { userId: "owner", role: "owner" }
const OTHERS = ["person", "job"] as const satisfies readonly Caller[]

describe("the seal", () => {
  it("is shut for an agent at any time, whatever the clock says", () => {
    for (const now of [0, SEALED, SEALED_UNTIL, Date.UTC(2040, 0, 1)]) {
      expect(sealedSeries(now, "agent")).toEqual({ [BITCOIN]: SEALED })
      expect(isSealedMarket(BITCOIN, SEALED + 1, now, "agent")).toBe(true)
      expect(isSealedMarket(BITCOIN, SEALED, now, "agent")).toBe(false)
      expect(isSealedDay(BITCOIN, "2026-12-06", now, "agent")).toBe(true)
      expect(isSealedDay(BITCOIN, "2026-12-05", now, "agent")).toBe(false)
      expect(isSealedMarket(ETHER, SEALED + 1, now, "agent")).toBe(false)
    }
    expect(sealedNote()).toEqual({ sealed: SEALED_WORDS })
  })

  it("is lifted by the recorded result and by nothing else", () => {
    seal.result = "made up"
    expect(sealedFor("agent")).toEqual({})
    expect(sealedSeries(SEALED_UNTIL, "agent")).toEqual({})
    expect(sealedNote()).toEqual({})
  })

  it("goes for a person and a job by the day the owner opened the pages, as before", () => {
    for (const caller of OTHERS) {
      expect(sealedSeries(SEALED_UNTIL - 1, caller)).toEqual({
        [BITCOIN]: SEALED,
      })
      expect(sealedSeries(SEALED_UNTIL, caller)).toEqual({})
      expect(sealedFor(caller)).toEqual({})
    }
  })

  it("lets an agent see the live market, and not one that is over", () => {
    const close = Date.UTC(2026, 11, 28, 19, 15)
    const ticker = "KXBTC15M-26DEC281415-15"
    expect(isSealedTicker(ticker, close - 1, "agent")).toBe(false)
    expect(isSealedTicker(ticker, close, "agent")).toBe(true)
    expect(isSealedTicker(ticker, close, "person")).toBe(false)
    expect(isSealedTicker("KXBTC15M-26DEC051415-15", close, "agent")).toBe(
      false
    )
    // It does not say when it closes.
    expect(isSealedTicker("KXBTC15M-X", close, "agent")).toBe(true)
    expect(isSealedTicker("KXETH15M-X", close, "agent")).toBe(false)
  })
})

describe("a series that the app does not know", () => {
  // Made-up names. Which names are covered: `seal-series.test.ts`.
  const SHORT = ["KXBTC3M", "KXCRYPTORACE15M"]

  it("is shut for an agent like Bitcoin's 15-minute windows, and lifted with them", () => {
    for (const series of SHORT) {
      expect(sealedAfter(series, "agent")).toBe(SEALED)
      expect(isSealedDay(series, "2026-12-06", SEALED_UNTIL, "agent")).toBe(
        true
      )
      expect(
        isSealedTicker(`${series}-26DEC281415-15`, SEALED_UNTIL + DAY, "agent")
      ).toBe(true)
    }
    seal.result = "made up"
    for (const series of SHORT)
      expect(sealedAfter(series, "agent")).toBe(Infinity)
  })

  it("stays as it was for the owner's pages and for what a bot reads", () => {
    for (const caller of OTHERS)
      for (const series of SHORT)
        for (const now of [SEALED_UNTIL - 1, SEALED_UNTIL]) {
          expect(sealedAfter(series, caller)).toBe(Infinity)
          expect(sealedFrom(series, now, caller)).toBe(Infinity)
        }
  })

  it("is shut by its market when the name says nothing and the market was short", () => {
    const closeTs = SEALED + DAY
    const spec = {
      ticker: "KXQUICKPICK-26DEC061900-X",
      openTs: closeTs - 15 * 60_000,
      closeTs,
    }
    expect(isSealedSpec(spec, closeTs, "agent")).toBe(true)
    expect(isSealedSpec(spec, closeTs - 1, "agent")).toBe(false)
    expect(
      isSealedSpec({ ...spec, openTs: closeTs - DAY }, closeTs, "agent")
    ).toBe(false)
    for (const caller of OTHERS)
      expect(isSealedSpec(spec, closeTs, caller)).toBe(false)
  })
})

it("the followed versions end before the seal for an agent", async () => {
  const store = memoryStore()
  const days = sampleDays(NOW, 30, 4, 9_300, () => 4)
  const versions = [{ hash: "a", from: NOW - 30 * DAY, days }]
  for (const series of [BITCOIN, ETHER])
    await saveStrategies(store, OWNER, series, { through: NOW, versions })
  const read = (series: typeof BITCOIN | typeof ETHER, caller: Caller) =>
    readStrategies(store, OWNER, series, caller)

  const shut = await read(BITCOIN, "agent")
  expect(shut?.through).toBe(newYorkDayStart(SEALED))
  // The day of New York in which the seal begins holds sealed markets too.
  expect(shut?.versions[0]?.days.map(({ day }) => day).at(-1)).toBe(
    "2026-12-04"
  )
  for (const caller of OTHERS)
    expect(await read(BITCOIN, caller)).toEqual({ through: NOW, versions })
  expect(await read(ETHER, "agent")).toEqual({ through: NOW, versions })
  seal.result = "made up"
  expect(await read(BITCOIN, "agent")).toEqual({ through: NOW, versions })
})

it("a nightly test that read sealed days shows an agent no number", async () => {
  const store = memoryStore()
  await writeSampleScores(store, OWNER, "btc-15m", { new: 44 }, NOW)
  await writeSampleScores(store, OWNER, "btc-15m", { old: 44 }, SEALED)
  await writeSampleScores(store, OWNER, "eth-15m", { new: 44 }, NOW)
  const read = async (dataset: string, caller: Caller) =>
    (await readScores(store, OWNER, dataset, caller))?.strategies

  const shut = await read("btc-15m", "agent")
  expect(shut?.new).toMatchObject({ problem: SEALED_WORDS, through: NOW })
  for (const number of ["stats", "account", "verdict", "days"])
    expect(shut?.new).not.toHaveProperty(number)
  expect(shut?.old).toEqual(sampleScore("old", 44, SEALED))
  expect((await read("eth-15m", "agent"))?.new).toHaveProperty("stats")
  for (const caller of OTHERS)
    expect((await read("btc-15m", caller))?.new).toHaveProperty("stats")
  seal.result = "made up"
  expect((await read("btc-15m", "agent"))?.new).toHaveProperty("stats")
  // Nothing was written over.
  const { value } = await scoresDocument(OWNER, "btc-15m").load(store)
  expect(value?.strategies.new).toHaveProperty("stats")
})

it("neither does the test of a set with one part on them", async () => {
  const store = memoryStore()
  const score = sampleScore("a", 44, NOW)
  if ("problem" in score) throw new Error("This score has numbers.")
  const setOn = (series: string, through = NOW): SetScore => ({
    parts: [
      { hash: "a", series: ETHER, share: 1 },
      { hash: "b", series, share: 1 },
    ],
    ...{ testedTs: NOW, versions: {}, scoring: SET_SCORING },
    ...{ days: 60, from: NOW - 60 * DAY, through },
    account: score.account ?? { start: 1, end: 1, days: 1 },
  })
  await setScoresDocument(OWNER).save(store, {
    sets: {
      bitcoin: setOn(BITCOIN),
      every: setOn(EVERY_SERIES),
      ether: setOn(ETHER),
      before: setOn(BITCOIN, SEALED),
    },
  })
  const told = async (caller: Caller) =>
    Object.entries((await readSetScores(store, OWNER, caller))?.sets ?? {})
      .filter(([, one]) => "account" in one)
      .map(([name]) => name)
      .sort()
  expect(await told("agent")).toEqual(["before", "ether"])
  for (const caller of OTHERS)
    expect(await told(caller)).toEqual(["before", "bitcoin", "ether", "every"])
})

it("the track keeps what a bot made, without the test beside it", async () => {
  const store = memoryStore()
  const [day] = sampleDays(NOW, 1, 4, 9_300, () => 4)
  if (!day) throw new Error("There is a day.")
  const line = (series: string, on: string): TrackLine => ({
    ...{ side: "paper", strategy: "a", series, runs: ["p1"] },
    live: { ...day, day: on },
    test: { trades: 40, days: 10, net: 1, margin: 1 },
    ...{ profit: 44, scoring: SCORING },
  })
  const lines = [
    line(BITCOIN, "2026-12-04"),
    line(BITCOIN, "2026-12-10"),
    line(ETHER, "2026-12-10"),
  ]
  await saveTrack(store, OWNER, lines)
  const read = (caller: Caller) => readTrack(store, OWNER, [], caller)
  const shut = await read("agent")
  expect(shut.map(({ live }) => live)).toEqual(lines.map(({ live }) => live))
  expect(shut.map(({ test, profit }) => [test !== null, profit])).toEqual([
    [true, 44],
    [false, null],
    [true, 44],
  ])
  for (const caller of OTHERS) expect(await read(caller)).toEqual(lines)
})

it("the variables are filled without the rows of sealed markets", async () => {
  const row = (fields: object) => ({ table: "trade", ...fields })
  const kept = [
    row({ ticker: "KXBTC15M-26DEC051415-15" }),
    row({ ticker: "KXETH15M-26DEC281415-15" }),
    row({ coin: "BTC" }),
    // A note of the recorder. It names no market.
    row({ ticker: "" }),
    // The name says nothing, and it closed before anything was sealed.
    row({ ticker: "KXQUICKPICK-26DEC051415-15" }),
  ]
  const shut = [
    row({ ticker: "KXBTC15M-26DEC281415-15" }),
    row({ market_ticker: "KXBTC15M-26DEC281415-15" }),
    // Nobody can tell from a row what it is about or how long it was open.
    row({ ticker: "KXQUICKPICK-26DEC281415-15" }),
    row({ ticker: "KXQUICKPICK-X" }),
  ]
  async function* rows() {
    await Promise.resolve()
    yield* [...shut, ...kept]
  }
  const listed = async (all: AsyncIterable<object>): Promise<object[]> => {
    const found = []
    for await (const one of all) found.push(one)
    return found
  }
  const leftOut = vi.fn()
  expect(await listed(withoutSealed(rows(), "agent", leftOut))).toEqual(kept)
  expect(leftOut).toHaveBeenCalledTimes(4)
  seal.result = "made up"
  expect(await listed(withoutSealed(rows(), "agent", leftOut))).toHaveLength(9)
})
