import type { Prediction, Print } from "@ktrader/core"
import { DOLLAR } from "@ktrader/core"
import { newSizeHistory } from "@ktrader/core/flow/tiers"
import { prediction } from "@ktrader/core/records/testing"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { KalshiError } from "@ktrader/kalshi/rest"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { RESULT_WAIT_MS } from "../bars"
import { systemClock } from "../clock"
import {
  advance,
  collectResults,
  followAgain,
  followPredictions,
  readResultsState,
  type ResultsRest,
} from "./results"
import { fakeMarket, finish } from "./testing/market"
import type { FakeMarket } from "./testing/market"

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
  await followPredictions(store, predictions, Date.now())
  const results = await collectResults({
    store,
    rest,
    clock: systemClock,
    until,
  })
  await results.commit()
  return results
}

/** Kalshi with 500 trades on a page, newest first, and five seconds between pages. */
function slowTrades(market: FakeMarket): {
  rest: ResultsRest
  /** The ids of the trades on every page that arrived. */
  sent: string[]
} {
  const sent: string[] = []
  const page = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 5 * SECOND)
      signal?.addEventListener("abort", () => {
        clearTimeout(timer)
        reject(new Error("The request was stopped."))
      })
    })
  return {
    sent,
    rest: {
      ...market.rest,
      async trades(ticker, period, signal) {
        const all = await market.rest.trades(ticker, period)
        const newestFirst = all.toReversed()
        for (let first = 0; ; first += 500) {
          await page(signal)
          const prints = newestFirst.slice(first, first + 500)
          sent.push(...prints.map(({ id }) => id))
          if (first + 500 >= newestFirst.length) return all
          period.onPage?.(prints)
        }
      },
    },
  }
}

/** Kalshi without a result for anything. */
const withoutResults = (market: FakeMarket): ResultsRest => ({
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
})

/** What is kept of unfinished lists of trades. */
const partsIn = async (store: DocumentStore): Promise<string[]> =>
  (await store.list("jobs/tapes/")).documents.map(({ name }) => name)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOON + 5 * MINUTE)
})
afterEach(() => vi.useRealTimers())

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
      between: 0,
      gaveUp: 0,
      tapesGivenUp: 0,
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
      between: 0,
      gaveUp: 0,
      tapesGivenUp: 0,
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
    await Promise.all([one.commit(), other.commit()])
    expect(await readResultsState(shared)).toEqual(
      await readResultsState(alone)
    )
  })

  it("stops in the middle of a long list of trades and goes on from there", async () => {
    const [alone, store] = [memoryStore(), memoryStore()]
    const market = fakeMarket()
    for (const each of [alone, store])
      await look(each, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + 5 * SECOND)
    const atOnce = await look(alone, market.rest)

    const { rest, sent } = slowTrades(market)
    const run = async () => {
      const startedTs = Date.now()
      const until = startedTs + 12 * SECOND
      const results = await finish(look(store, rest, [], until))
      expect(Date.now()).toBeLessThanOrEqual(until + SECOND)
      return results
    }
    // The result is there at once. The trades take longer.
    const first = await run()
    expect(first.rows.outcomes).toHaveLength(1)
    expect(first.rows.tierResults).toEqual([])
    expect(first.report).toEqual({
      outcomes: 1,
      tapes: 0,
      waiting: 1,
      between: 0,
      gaveUp: 0,
      tapesGivenUp: 0,
      problem: null,
    })
    expect(await partsIn(store)).toHaveLength(1)

    let [last, runs] = [first, 1]
    for (; last.report.waiting > 0 && runs < 10; runs++) last = await run()
    expect(runs).toBe(5)
    // The same lines as from one long read, and hardly a trade was asked for twice.
    expect(last.rows.tierResults).toEqual(atOnce.rows.tierResults)
    expect(new Set(sent).size).toBe(TRADES)
    expect(sent.length).toBeLessThan(TRADES + 10)
    expect(await readResultsState(store)).toEqual(await readResultsState(alone))
    expect(await partsIn(store)).toEqual([])
  })

  it("gives another contract its turn before it goes on with a long one", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    const next = {
      ticker: "KXBTC15M-26DEC281230-30",
      eventTicker: "KXBTC15M-26DEC281230",
      closeTs: CLOSE + 15 * MINUTE,
    }
    await look(store, market.rest, [predicted(), predicted(next)])
    const slow = slowTrades(market).rest
    const rest: ResultsRest = {
      ...market.rest,
      trades: (ticker, period, signal) =>
        (ticker === WINDOW ? slow : market.rest).trades(ticker, period, signal),
    }
    vi.setSystemTime(next.closeTs + 5 * SECOND)
    const run = () => finish(look(store, rest, [], Date.now() + 12 * SECOND))
    const first = await run()
    expect(first.report).toMatchObject({ outcomes: 2, tapes: 0, waiting: 2 })
    const second = await run()
    expect(second.report).toMatchObject({ outcomes: 0, tapes: 1, waiting: 1 })
    expect(new Set(second.rows.tierResults.map((row) => row.ticker))).toEqual(
      new Set([next.ticker])
    )
    // The long one went on in the time that was left.
    expect(await partsIn(store)).toHaveLength(2)
  })

  it("reads a damaged part of a list again", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + 5 * SECOND)
    const { rest } = slowTrades(market)
    await finish(look(store, rest, [], Date.now() + 12 * SECOND))
    for (const name of await partsIn(store)) await store.write(name, "[[1]]")

    const damaged = await look(store, market.rest)
    expect(damaged.rows.tierResults).toEqual([])
    expect(damaged.report.waiting).toBe(1)
    expect(await partsIn(store)).toEqual([])
    const whole = await look(store, market.rest)
    expect(whole.rows.tierResults[0]).toMatchObject({ orders: TRADES })
    expect(whole.report.waiting).toBe(0)
  })

  it("keeps nothing of a contract it has given up on", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    const { rest } = slowTrades(market)
    vi.setSystemTime(CLOSE + 5 * SECOND)
    await finish(look(store, rest, [], Date.now() + 12 * SECOND))
    expect(await partsIn(store)).toHaveLength(1)

    vi.setSystemTime(CLOSE + 3 * HOUR + MINUTE)
    const { report } = await finish(
      look(store, rest, [], Date.now() + 12 * SECOND)
    )
    // It has its result, so nobody would notice otherwise.
    expect(report).toMatchObject({ gaveUp: 0, tapesGivenUp: 1 })
    const { events, givenUp } = await readResultsState(store)
    expect(events).toEqual([])
    expect(givenUp).toEqual([
      { hourTs: Date.UTC(2026, 11, 28, 20), results: 0, tapes: 1 },
    ])
    expect(await partsIn(store)).toEqual([])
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
      between: 0,
      gaveUp: 0,
      tapesGivenUp: 0,
      problem: "Kalshi answered 503",
    })

    market.kalshi.failure = null
    vi.setSystemTime(CLOSE + 10 * SECOND)
    expect((await look(store, market.rest)).rows.outcomes).toHaveLength(1)
  })

  it("asks less and less often, and gives up after three hours", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    // Kalshi never says how this one ended.
    const silent = withoutResults(market)
    const asked: number[] = []
    let gaveUp = 0
    for (let ts = CLOSE; ts <= CLOSE + 7 * HOUR; ts += MINUTE) {
      vi.setSystemTime(ts)
      const before = market.kalshi.requests.length
      gaveUp += (await look(store, silent)).report.gaveUp
      if (market.kalshi.requests.length > before) asked.push(ts - CLOSE)
    }
    expect(asked.slice(0, 5).map((ms) => ms / MINUTE)).toEqual([0, 1, 2, 3, 4])
    const pauses = asked.slice(1).map((ms, i) => ms - (asked[i] ?? 0))
    expect(Math.max(...pauses)).toBe(15 * MINUTE)
    // One more question after the wait is over, and then it is dropped and counted.
    expect(asked.at(-1)).toBeGreaterThan(RESULT_WAIT_MS)
    expect(asked.at(-1)).toBeLessThanOrEqual(RESULT_WAIT_MS + 15 * MINUTE)
    expect(asked.length).toBeLessThan(40)
    expect(gaveUp).toBe(1)
    expect((await readResultsState(store)).events).toEqual([])
  })

  it("finds the result of a contract that closed while nobody was asking", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + 30 * HOUR)
    // Another prediction comes first, as in the minute job. It drops nothing.
    await followPredictions(store, [], Date.now())
    const { rows, report } = await look(store, market.rest)
    expect(rows.outcomes).toMatchObject([{ ticker: WINDOW, result: "yes" }])
    expect(report).toMatchObject({ outcomes: 1, waiting: 0, gaveUp: 0 })
  })

  it("does not count the time Kalshi was away as waiting for a result", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    market.kalshi.failure = new KalshiError("Kalshi answered 503", 503, "down")
    for (let ts = CLOSE; ts <= CLOSE + 8 * HOUR; ts += 30 * MINUTE) {
      vi.setSystemTime(ts)
      expect((await look(store, market.rest)).report).toMatchObject({
        waiting: 1,
        gaveUp: 0,
      })
    }
    market.kalshi.failure = null
    expect((await look(store, market.rest)).rows.outcomes).toHaveLength(1)
  })

  /** Kalshi with a market that was settled in a way that is neither yes nor no. */
  const settledOddly = (
    market: FakeMarket,
    payout: number | undefined
  ): ResultsRest => ({
    ...withoutResults(market),
    async event(ticker, signal) {
      const answer = await withoutResults(market).event(ticker, signal)
      return {
        ...answer,
        markets: answer.markets.map((row) => ({
          ...row,
          spec: {
            ...row.spec,
            status: "settled" as const,
            ...(payout !== undefined && { payout }),
          },
        })),
      }
    },
  })

  it("is done with a contract that was settled between yes and no, and keeps it out of the journal", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + MINUTE)
    const { rows, payouts, report } = await look(
      store,
      settledOddly(market, 4_000)
    )
    expect(rows).toEqual({ outcomes: [], tierResults: [], whaleOrders: [] })
    expect(payouts).toEqual([
      {
        ticker: WINDOW,
        eventTicker: EVENT,
        seriesTicker: "KXBTC15M",
        closeTs: CLOSE,
        payout: 4_000,
        settledTs: CLOSE + MINUTE,
      },
    ])
    expect(report).toMatchObject({
      outcomes: 0,
      waiting: 0,
      between: 1,
      gaveUp: 0,
      problem: null,
    })
    expect((await readResultsState(store)).events).toEqual([])
  })

  it("says so when Kalshi has decided a contract without a value, and goes on asking", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    vi.setSystemTime(CLOSE + MINUTE)
    const { report } = await look(store, settledOddly(market, undefined))
    expect(report).toMatchObject({ waiting: 1, between: 0 })
    expect(report.problem).toContain(
      `Kalshi has decided ${WINDOW} and does not say what a contract pays`
    )
  })

  it("gives up on an event that Kalshi does not know", async () => {
    const store = memoryStore()
    const market = fakeMarket()
    await look(store, market.rest, [predicted()])
    market.kalshi.unlisted.add(EVENT)
    vi.setSystemTime(CLOSE)
    expect((await look(store, market.rest)).report.waiting).toBe(1)
    vi.setSystemTime(CLOSE + RESULT_WAIT_MS + MINUTE)
    expect((await look(store, market.rest)).report).toMatchObject({
      waiting: 0,
      gaveUp: 1,
    })
  })

  it("reads a list from before the first missed answer was kept", async () => {
    const store = memoryStore()
    const event = {
      eventTicker: EVENT,
      closeTs: CLOSE,
      open: [WINDOW],
      average: [],
      tapes: [],
      nextTs: CLOSE,
    }
    await store.write(
      "jobs/minute.json",
      JSON.stringify({ events: [event], sizes: {} })
    )
    expect((await readResultsState(store)).events).toEqual([event])
    vi.setSystemTime(CLOSE + 10 * HOUR)
    const { rows } = await look(store, fakeMarket().rest)
    expect(rows.outcomes).toHaveLength(1)
  })
})

describe("followAgain", () => {
  const lost = { eventTicker: EVENT, closeTs: CLOSE, tickers: [WINDOW] }

  it("has a finished contract looked up once more", async () => {
    const store = memoryStore()
    vi.setSystemTime(CLOSE + 26 * HOUR)
    await followAgain(store, [lost], Date.now())
    const { rows, report } = await look(store, fakeMarket().rest)
    expect(rows.outcomes).toMatchObject([{ ticker: WINDOW, result: "yes" }])
    expect(rows.tierResults).toHaveLength(4)
    expect(report).toMatchObject({ outcomes: 1, tapes: 1, waiting: 0 })
  })

  it("adds nothing that is on the list already", async () => {
    const store = memoryStore()
    await followPredictions(store, [predicted()], Date.now())
    const version = (await store.read("jobs/minute.json"))?.etag
    await followAgain(store, [lost], Date.now())
    expect((await store.read("jobs/minute.json"))?.etag).toBe(version)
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

  it("stops waiting for an average half an hour after the first answer without one", () => {
    const waiting = {
      events: [
        {
          eventTicker: EVENT,
          closeTs: CLOSE,
          open: [],
          average: [WINDOW],
          tapes: [],
          nextTs: CLOSE,
          missedTs: CLOSE,
        },
      ],
      sizes: { KXBTC15M: newSizeHistory() },
    }
    const answered = {
      resolved: new Map(),
      averaged: new Set<string>(),
      counted: new Map(),
      wasRead: true,
    }
    const at = (ms: number, found = new Map([[EVENT, answered]])) =>
      advance(waiting, found, [], CLOSE + ms).events
    expect(at(30 * MINUTE)).toMatchObject([{ average: [WINDOW] }])
    expect(at(30 * MINUTE + 1)).toEqual([])
    // Never without having asked.
    expect(at(HOUR, new Map())).toEqual(waiting.events)
  })
})
