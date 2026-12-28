import type { Prediction, Print, TierResult } from "@ktrader/core"
import { DOLLAR } from "@ktrader/core"
import { newSizeHistory } from "@ktrader/core/flow/tiers"
import { prediction } from "@ktrader/core/records/testing"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { KalshiError } from "@ktrader/kalshi/rest"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import {
  advance,
  collectResults,
  readResultsState,
  type ResultsRest,
} from "./results"
import { busyTape } from "./testing/busy-tape"
import { fakeMarket, finish } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Monday in winter, noon in New York. */
const NOON = Date.UTC(2026, 11, 28, 17)
const CLOSE = NOON + 15 * MINUTE
const EVENT = "KXBTC15M-26DEC281215"
const WINDOW = `${EVENT}-15`
/** Four and a half thousand single contracts at 50 cents, five a second. */
const TRADES = 15 * 60 * 5

const predicted = (over: Partial<Prediction> = {}): Prediction =>
  prediction(0, 5, {
    ticker: WINDOW,
    eventTicker: EVENT,
    closeTs: CLOSE,
    ...over,
  })

/** Looks up what is due and remembers it, the way the minute job does. */
async function look(
  store: DocumentStore,
  rest: ResultsRest,
  predictions: Prediction[] = [],
  until = Date.now() + MINUTE
) {
  const results = await collectResults({
    store,
    rest,
    clock: systemClock,
    until,
  })
  await results.commit(predictions)
  return results
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOON + 5 * MINUTE)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("collectResults", () => {
  it("asks nothing while every contract is still open", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    const { rows, report } = await look(store, market.rest, [predicted()])
    expect(rows).toEqual({ outcomes: [], tierResults: [], whaleOrders: [] })
    expect(report).toEqual({
      outcomes: 0,
      tapes: 0,
      waiting: 0,
      problem: null,
    })
    expect(market.kalshi.requests).toEqual([])
    expect((await readResultsState(store)).events).toEqual([
      {
        eventTicker: EVENT,
        closeTs: CLOSE,
        open: [WINDOW],
        average: [],
        tapes: [],
        nextTs: CLOSE,
      },
    ])
    // The next minute's prediction of the same contract changes nothing.
    const version = (await store.read("jobs/minute.json"))?.etag
    await look(store, market.rest, [predicted()])
    expect((await store.read("jobs/minute.json"))?.etag).toBe(version)
  })

  it("writes down the result, the average and what each size class made", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])

    vi.setSystemTime(CLOSE + 5 * SECOND)
    const { rows, report } = await look(store, market.rest)
    expect(rows.outcomes).toEqual([
      {
        ticker: WINDOW,
        eventTicker: EVENT,
        seriesTicker: "KXBTC15M",
        kind: "updown",
        openTs: NOON,
        closeTs: CLOSE,
        floorStrike: 50_000,
        capStrike: null,
        settledAt: 50_010,
        result: "yes",
        volume: TRADES,
        settledTs: CLOSE + 5 * SECOND,
      },
    ])
    // Half bought YES at 50 cents and won, half bought NO and lost. All paid the fee.
    const retail = rows.tierResults.find(({ tier }) => tier === "retail")
    expect(retail).toMatchObject({
      ticker: WINDOW,
      closeTs: CLOSE,
      orders: TRADES,
      yes: (TRADES / 2) * 0.5 * DOLLAR,
      no: (TRADES / 2) * 0.5 * DOLLAR,
    })
    expect(retail?.profit).toBeLessThan(0)
    expect(rows.tierResults.map(({ tier }) => tier)).toEqual([
      "retail",
      "mid",
      "whale",
      "mega",
    ])
    expect(rows.whaleOrders).toEqual([])
    expect(report).toEqual({
      outcomes: 1,
      tapes: 1,
      waiting: 0,
      problem: null,
    })

    // Nothing waits any more, and the sizes of these orders are remembered.
    const state = await readResultsState(store)
    expect(state.events).toEqual([])
    expect(state.sizes.KXBTC15M?.ts).toBeGreaterThan(NOON)
    const requests = market.kalshi.requests.length
    vi.setSystemTime(CLOSE + MINUTE)
    expect((await look(store, market.rest)).rows.outcomes).toEqual([])
    expect(market.kalshi.requests).toHaveLength(requests)
  })

  it("adds the average when it comes after the result", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])

    // The result is there two seconds after the close, the average a second later.
    vi.setSystemTime(CLOSE + 2_500)
    const early = await look(store, market.rest)
    expect(early.rows.outcomes).toMatchObject([
      { ticker: WINDOW, result: "yes", settledAt: null },
    ])
    expect(early.report).toMatchObject({ outcomes: 1, tapes: 1, waiting: 1 })
    expect((await readResultsState(store)).events).toMatchObject([
      {
        open: [],
        average: [WINDOW],
        tapes: [],
        nextTs: CLOSE + 2_500 + MINUTE,
      },
    ])

    // Not asked again before it is due.
    vi.setSystemTime(CLOSE + 30 * SECOND)
    expect((await look(store, market.rest)).rows.outcomes).toEqual([])

    vi.setSystemTime(CLOSE + MINUTE + 3 * SECOND)
    const late = await look(store, market.rest)
    expect(late.rows.outcomes).toMatchObject([
      { ticker: WINDOW, result: "yes", settledAt: 50_010 },
    ])
    // The trades were counted the first time.
    expect(late.rows.tierResults).toEqual([])
    expect((await readResultsState(store)).events).toEqual([])
  })

  it("counts the trades in the next run when time was up", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + 5 * SECOND)
    const until = CLOSE + 6 * SECOND
    const slow: ResultsRest = {
      ...market.rest,
      async event(ticker, signal) {
        const answer = await market.rest.event(ticker, signal)
        vi.setSystemTime(until)
        return answer
      },
    }
    const first = await look(store, slow, [], until)
    expect(first.rows.outcomes).toHaveLength(1)
    expect(first.rows.tierResults).toEqual([])
    expect(first.report).toMatchObject({ outcomes: 1, tapes: 0, waiting: 1 })
    expect((await readResultsState(store)).events).toMatchObject([
      { open: [], average: [], tapes: [WINDOW] },
    ])

    const second = await look(store, market.rest)
    expect(second.rows.outcomes).toEqual([])
    expect(second.rows.tierResults).toHaveLength(4)
    expect(second.report).toMatchObject({ outcomes: 0, tapes: 1, waiting: 0 })
    expect((await readResultsState(store)).events).toEqual([])
  })

  it("puts a long tape down when time is up, and goes on with it in the next runs", async () => {
    // A busy window: 24 pages. At the pace the jobs keep that is more than a minute.
    const pages = 24
    const all = async (store: DocumentStore, patience: number) => {
      const { rest, asked } = busyTape(WINDOW, pages)
      await look(store, rest, [predicted()])
      const tiers: TierResult[] = []
      let runs = 0
      for (let waiting = 1; waiting > 0 && runs < 20;) {
        const startedTs = CLOSE + 5 * SECOND + runs * MINUTE
        vi.setSystemTime(Math.max(startedTs, Date.now()))
        const begunTs = Date.now()
        const { rows, report } = await finish(
          look(store, rest, [], begunTs + patience)
        )
        expect(Date.now() - begunTs).toBeLessThanOrEqual(patience + SECOND)
        expect(report.problem).toBeNull()
        tiers.push(...rows.tierResults)
        waiting = report.waiting
        runs += 1
      }
      return { tiers, asked, runs }
    }
    const patient = await all(memoryStore(), 10 * MINUTE)
    expect(patient.runs).toBe(1)
    expect(patient.tiers).toHaveLength(4)

    vi.setSystemTime(NOON + 5 * MINUTE)
    const store = memoryStore()
    const hurried = await all(store, 30 * SECOND)
    expect(hurried.runs).toBeGreaterThan(1)
    expect(hurried.runs).toBeLessThan(8)
    // The same count in the end, and no page was read twice.
    expect(hurried.tiers).toEqual(patient.tiers)
    expect(hurried.asked).toEqual(Array.from({ length: pages }, (_, i) => i))
    // What was kept in between is gone.
    expect(
      (await store.list("jobs/")).documents.map(({ name }) => name)
    ).toEqual(["jobs/minute.json"])
  })

  it("lists the orders that were big", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    const big: Print = {
      id: "big",
      ticker: WINDOW,
      ts: NOON + 7 * MINUTE,
      price: 5_000,
      qty: 3_000 * 100,
      taker: "yes",
      block: false,
    }
    const rest: ResultsRest = {
      ...market.rest,
      trades: () => Promise.resolve([big]),
    }
    await look(store, rest, [predicted()])
    vi.setSystemTime(CLOSE + 5 * SECOND)
    const { rows } = await look(store, rest)
    expect(rows.whaleOrders).toMatchObject([
      { id: "big", ticker: WINDOW, tier: "whale", cost: 1_500 * DOLLAR },
    ])
    const whales = rows.tierResults.find(({ tier }) => tier === "whale")
    expect(whales).toMatchObject({ orders: 1, yes: 1_500 * DOLLAR, no: 0 })
    expect(whales?.profit).toBeGreaterThan(1_400 * DOLLAR)
  })

  it("counts every order once when two runs find the same thing", async () => {
    const [alone, shared] = [memoryStore(), memoryStore()]
    const market = fakeMarket()
    for (const store of [alone, shared])
      await look(store, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + 5 * SECOND)
    await look(alone, market.rest)

    const request = {
      store: shared,
      rest: market.rest,
      clock: systemClock,
      until: CLOSE + MINUTE,
    }
    const [one, other] = await Promise.all([
      collectResults(request),
      collectResults(request),
    ])
    expect(other.rows).toEqual(one.rows)
    await Promise.all([one.commit([]), other.commit([])])
    expect(await readResultsState(shared)).toEqual(
      await readResultsState(alone)
    )
  })

  it("tries again later when Kalshi does not answer", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + 5 * SECOND)
    market.kalshi.failure = new KalshiError("Kalshi answered 503", 503, "down")
    const failed = await look(store, market.rest)
    expect(failed.rows.outcomes).toEqual([])
    expect(failed.report).toEqual({
      outcomes: 0,
      tapes: 0,
      waiting: 1,
      problem: "Kalshi answered 503",
    })

    market.kalshi.failure = null
    vi.setSystemTime(CLOSE + 10 * SECOND)
    expect((await look(store, market.rest)).rows.outcomes).toHaveLength(1)
  })

  it("asks less and less often, and gives up after six hours", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    // Kalshi never says how this one ended.
    const silent: ResultsRest = {
      ...market.rest,
      async event(ticker, signal) {
        const answer = await market.rest.event(ticker, signal)
        return {
          ...answer,
          markets: answer.markets.map((row) => ({
            ...row,
            spec: { ...row.spec, result: null, settledAt: null },
          })),
        }
      },
    }
    const asked: number[] = []
    for (let ts = CLOSE; ts <= CLOSE + 7 * HOUR; ts += MINUTE) {
      vi.setSystemTime(ts)
      const before = market.kalshi.requests.length
      await look(store, silent)
      if (market.kalshi.requests.length > before) asked.push(ts - CLOSE)
    }
    expect(asked.slice(0, 5).map((ms) => ms / MINUTE)).toEqual([0, 1, 2, 3, 4])
    const pauses = asked.slice(1).map((ms, i) => ms - (asked[i] ?? 0))
    expect(Math.max(...pauses)).toBe(15 * MINUTE)
    expect(asked.at(-1)).toBeLessThanOrEqual(6 * HOUR)
    expect(asked.length).toBeLessThan(40)
    expect((await readResultsState(store)).events).toEqual([])
  })
})

describe("advance", () => {
  const empty = { events: [], sizes: {} }

  it("keeps events in the order they close, with every contract once", () => {
    const later = predicted({
      ticker: "KXBTCD-26DEC2813-T50099.99",
      eventTicker: "KXBTCD-26DEC2813",
      closeTs: NOON + HOUR,
    })
    const state = advance(
      empty,
      new Map(),
      [later, predicted(), predicted()],
      NOON
    )
    expect(
      state.events.map(({ eventTicker, open }) => [eventTicker, open])
    ).toEqual([
      [EVENT, [WINDOW]],
      ["KXBTCD-26DEC2813", ["KXBTCD-26DEC2813-T50099.99"]],
    ])
  })

  it("does not wait for a contract that has already closed", () => {
    expect(advance(empty, new Map(), [predicted()], CLOSE)).toEqual(empty)
  })

  it("stops waiting for an average after half an hour", () => {
    const waiting = {
      events: [
        {
          eventTicker: EVENT,
          closeTs: CLOSE,
          open: [],
          average: [WINDOW],
          tapes: [],
          nextTs: CLOSE,
        },
      ],
      sizes: { KXBTC15M: newSizeHistory() },
    }
    const at = (ms: number) => advance(waiting, new Map(), [], CLOSE + ms)
    expect(at(30 * MINUTE)).toEqual(waiting)
    expect(at(30 * MINUTE + 1).events).toEqual([])
  })
})
