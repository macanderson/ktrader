/**
 * A price that is not made around the clock: whatever lists, follows, loads and watches
 * its contracts knows that a night, a weekend or a holiday is no failure. No row has
 * such hours yet, so here Ether closes at night and has no pair on the exchanges.
 */
import type { MarketSpec } from "@ktrader/core"
import type { LiveEvent } from "@ktrader/core/stream"
import { CLOSES_AT_NIGHT } from "@ktrader/core/testing/trading-hours"
import { isTradingMinute, tradingSince } from "@ktrader/core/trading-hours"
import { DOLLAR } from "@ktrader/core/units"
import { listDatasets, loadDataset, readMinutes } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import type * as Rows from "@ktrader/kalshi/series-rows"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import type { SocketStatus } from "@ktrader/kalshi/socket"
import { pauseOf, priceIsMade } from "@ktrader/kalshi/tickers"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createBarsLoader, eventsIn, isClosedDay, nextBars } from "./bars"
import type { BarsLoader, BarsRest } from "./bars"
import { readCandidateTests } from "./candidate-tests"
import { systemClock } from "./clock"
import { readGapSigns, startSavedGapSign, takeGapDay } from "./gap-signs"
import { gapSignStandings } from "./gap-sign-standing"
import { liveHealth } from "./health"
import { createMinuteHistory } from "./history"
import { jobsHealth } from "./jobs/health"
import {
  DATASETS,
  lockedFromAt,
  readHistoryState,
  runHistory,
} from "./jobs/history"
import { ALWAYS, judge, wish, writeDown } from "./jobs/testing/candidates"
import { runMinute } from "./jobs/minute"
import { blobLike, fakeMarket, finish } from "./jobs/testing/market"
import { clockAt, OWNER } from "./jobs/testing/scores"
import { runWatch } from "./jobs/watch"
import { eventsAround } from "./listing"
import { createDesk } from "./live-desk"
import { fakeCharts } from "./testing/fake-charts"
import { fakePast } from "./testing/fake-past"
import { BEGIN, dayOf, placeAt, planOf } from "./testing/gap-days"
import { windowSpec } from "./testing/specs"
import { isUntaught } from "./trust"

vi.mock("@ktrader/kalshi/series-rows", async (original) => {
  const rows = await original<typeof Rows>()
  return {
    ...rows,
    COINS: rows.COINS.map((one) =>
      one.id === "ETH"
        ? { ...one, tradingHours: CLOSES_AT_NIGHT, pair: null }
        : one
    ),
  }
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const ETHER = upDownOf("KXETH15M") ?? BITCOIN_15M
/** Friday, 6 November 2026, 4 PM in New York, and 9:30 AM on the Monday after it. */
const EVENING = Date.parse("2026-11-06T16:00:00-05:00")
const MORNING = Date.parse("2026-11-09T09:30:00-05:00")
const SATURDAY = Date.UTC(2026, 10, 7)

const LIVE: SocketStatus = {
  isLive: true,
  lastTs: null,
  delayMs: null,
  clockGapMs: 0,
  isRefused: false,
  problem: null,
  index: { canArrive: true, lastTs: null, delayMs: null, problem: null },
}

describe("listing", () => {
  it("asks for nothing on a closed weekend, and for the first contract once it is near", () => {
    const names = (now: number): string[] =>
      eventsAround(now, ETHER).map(({ eventTicker }) => eventTicker)
    expect(names(EVENING - 20 * MINUTE)).toEqual([
      "KXETH15M-26NOV061545",
      "KXETH15M-26NOV061600",
    ])
    // The last one waits for its result, and the next one is days away.
    expect(names(EVENING + MINUTE)).toEqual(["KXETH15M-26NOV061600"])
    expect(names(EVENING + 5 * MINUTE)).toEqual([])
    expect(names(MORNING - 5 * HOUR)).toEqual([])
    expect(names(MORNING - HOUR)).toEqual(["KXETH15M-26NOV090945"])
  })

  it("always asks for the next contract of a price that is made around the clock", () => {
    for (let now = EVENING; now < EVENING + 7 * DAY; now += 5 * MINUTE) {
      const next = eventsAround(now).filter(
        ({ series, openTs }) => series === BITCOIN_15M.series && openTs > now
      )
      expect(next).toHaveLength(1)
    }
  })
})

describe("health", () => {
  it("says that the price is closed and when it opens, and tells it from Kalshi's maintenance", () => {
    expect(liveHealth(LIVE, EVENING + HOUR, ETHER).note).toBe(
      "Ethereum is closed now. The next contract opens on Monday at 9:30 AM New York time."
    )
    expect(liveHealth(LIVE, MORNING, ETHER).note).toBeNull()
    expect(liveHealth(LIVE, EVENING + HOUR).note).toBeNull()
    const thursday = Date.parse("2026-11-12T04:00:00-05:00")
    expect(liveHealth(LIVE, thursday).note).toBe(
      "Kalshi is closed for its weekly maintenance. The next contract opens at 5:00 AM New York time."
    )
  })
})

/** Two weeks of trading minutes until `until`, the price going up and down by 0.06%. */
const closesUntil = (until: number) =>
  Array.from({ length: 14 * 1_440 }, (_, i) => until - i * MINUTE)
    .filter((ts) => isTradingMinute(CLOSES_AT_NIGHT, ts))
    .toReversed()
    .map((ts, i) => ({ ts, close: i % 2 === 0 ? 3_000 : 3_001.8 }))

describe("the desk", () => {
  it("has odds from the first seconds after a weekend, resting on the evening before it", () => {
    let hear: (event: LiveEvent) => void = () => undefined
    const desk = createDesk({
      inputs: {
        learned: {},
        events: [],
        settings: { bankroll: 100 * DOLLAR, risk: "standard" },
      },
      home: ETHER,
      openHub: (of) => ({
        of,
        start: () => undefined,
        stop: () => undefined,
        snapshot: () => [],
        on(listener) {
          hear = listener
          return () => undefined
        },
      }),
    })
    desk.start()
    desk.addCloses(ETHER.series, closesUntil(EVENING))
    const spec: MarketSpec = {
      ...windowSpec(MORNING, { status: "open" }, ETHER),
      floorStrike: 3_000,
    }
    const now = MORNING + 5_000
    hear({ type: "markets", markets: [spec] })
    hear({
      type: "index",
      tick: { ts: now, provenTs: now, value: 3_002, source: "official" },
      coin: "ETH",
    })
    const view = desk.view(spec.ticker, now)
    expect(view?.model).toBeGreaterThan(0.5)
    expect(view?.minuteTs).toBe(EVENING)
    expect(desk.problem(ETHER.series, now)).toBeNull()
    desk.stop()
  })
})

describe("what is loaded for the forecast", () => {
  it("reaches back over the closed nights to a whole day of trading, and asks no exchange", async () => {
    const loadExchanges = vi.fn()
    const asked = new Set<string>()
    const charts = fakeCharts(MORNING, () => 3_000)
    const read = createMinuteHistory(
      {
        read: (path, call) => {
          asked.add(call?.params?.event_ticker ?? "")
          return charts.read(path, call)
        },
      },
      loadExchanges,
      ETHER.coin
    )
    const { closes, statuses } = await read(MORNING)
    expect(loadExchanges).not.toHaveBeenCalled()
    const since = tradingSince(CLOSES_AT_NIGHT, MORNING, DAY)
    expect(MORNING - since).toBeGreaterThan(5 * DAY)
    expect(closes[0]?.ts).toBeLessThanOrEqual(since + MINUTE)
    expect(statuses).toHaveLength(1)
  })

  it("asks the exchanges for as many minutes, when they trade the price", async () => {
    const loadExchanges = vi.fn(() =>
      Promise.resolve({ closes: [], statuses: [] })
    )
    const read = createMinuteHistory(
      fakeCharts(MORNING, () => 3_000),
      loadExchanges,
      { ...ETHER.coin, pair: "ETH" }
    )
    await read(MORNING)
    const since = tradingSince(CLOSES_AT_NIGHT, MORNING, DAY)
    const [[asked]] = loadExchanges.mock.calls as unknown as [
      [{ minutes?: number }],
    ]
    expect(asked.minutes).toBeGreaterThanOrEqual((MORNING - since) / MINUTE)
  })
})

describe("the minute job", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("writes down odds in the first contract after a weekend", async () => {
    // No minute ends while the job listens, so the odds rest on the last one of the Friday.
    const now = MORNING + 65_000
    vi.setSystemTime(now)
    const store = blobLike()
    const market = fakeMarket({ price: 3_010, of: ETHER })
    await finish(
      runMinute({
        store,
        clock: systemClock,
        deadline: now + 5 * MINUTE,
        openHub: market.openHub,
        watchExchanges: market.watchExchanges,
        rest: market.rest,
        load: () => Promise.resolve([]),
        // Nothing of the morning yet.
        history: () =>
          Promise.resolve({ closes: closesUntil(EVENING), statuses: [] }),
        viewer: OWNER,
        openDb: () => Promise.resolve(null),
      })
    )
    const { predictions } = await readMinutes(store, now, now)
    expect(predictions.map(({ ticker }) => ticker)).toEqual([
      "KXETH15M-26NOV090945-45",
    ])
  })
})

describe("the past", () => {
  /** Kalshi with nothing to tell. It counts what it is asked. */
  const quiet = () => {
    const asked: string[][] = []
    const rest: BarsRest = {
      read: () => Promise.reject(new Error("No answer.")),
      cutoff: () => Promise.resolve({ marketsTs: 0, tradesTs: 0 }),
      markets: ({ tickers = [] }) => {
        asked.push([...tickers])
        return Promise.resolve([])
      },
      candles: () => Promise.resolve(new Map()),
    }
    return { rest, asked }
  }

  it("asks Kalshi nothing about a closed weekend, and learning goes on through it", async () => {
    const { rest, asked } = quiet()
    const { series } = ETHER
    const load = createBarsLoader(rest)
    expect(
      await load({ series, from: SATURDAY, to: SATURDAY + 2 * DAY })
    ).toEqual([])
    const now = SATURDAY + 2 * DAY
    const news = await nextBars(load, series, SATURDAY, now)
    expect(news).toMatchObject({ through: SATURDAY + DAY, bars: [] })
    expect(asked).toEqual([])
  })

  it("counts no event that never was, and all of a day that is open", () => {
    const { series } = ETHER
    const day = (from: number) => ({
      series,
      from: from + MINUTE,
      to: from + DAY,
    })
    expect(eventsIn(day(SATURDAY))).toBe(0)
    // From 9:30 AM to 4 PM.
    expect(eventsIn(day(SATURDAY - DAY))).toBe(26)
    expect(eventsIn({ ...day(SATURDAY), series: "KXBTC15M" })).toBe(96)
    // Told by the midnight that ends the day.
    expect(isClosedDay(series, SATURDAY)).toBe(false)
    expect(isClosedDay(series, SATURDAY + DAY)).toBe(true)
    expect(isClosedDay("KXBTC15M", SATURDAY + DAY)).toBe(false)
    expect(isClosedDay("KXBTCD", SATURDAY + DAY)).toBe(false)
  })

  it("teaches nothing on a closed weekend, and nobody misses that", () => {
    const { series } = ETHER
    const friday = SATURDAY / DAY - 1
    const at = (days: number) => SATURDAY + days * DAY + HOUR
    // Saturday and Sunday are over, and Monday has just begun.
    expect(isUntaught(series, at(2), friday)).toBe(false)
    // Monday is over, and none of its contracts has come.
    expect(isUntaught(series, at(3), friday)).toBe(true)
    // Bitcoin's windows close all weekend long.
    expect(isUntaught("KXBTC15M", at(1), friday)).toBe(true)
  })

  it("is saved with its weekends as days without markets, which are neither waited for nor missing", async () => {
    const store = blobLike()
    const { load, asked } = fakePast({ since: SATURDAY - 2 * DAY })
    const now = MORNING + 12 * HOUR
    const report = await runHistory({
      store,
      load,
      clock: { ...systemClock, now: () => now },
      deadline: now + 800_000,
    })
    expect(report.did.problem).toBeNull()
    const { through } = await readHistoryState(store)
    const plan = DATASETS.find(({ series }) => series === ETHER.series)
    expect(through[plan?.id ?? ""]).toBe(through["btc-15m"])
    const weekend = asked.filter(
      ({ series, to }) =>
        series === ETHER.series && [0, 6].includes(new Date(to - 1).getUTCDay())
    )
    expect(weekend).toEqual([])
    const saved = (await listDatasets(store)).find(
      ({ info }) => info.id === plan?.id
    )
    expect(saved?.shards.length).toBeGreaterThan(0)
    expect(saved?.emptyDays).toEqual(
      [SATURDAY, SATURDAY + DAY].map((from) => ({
        from,
        to: from + DAY,
        missingEvents: 0,
      }))
    )
  })
})

/**
 * Every day at 4:30 AM UTC the history job runs, and after it the two jobs that read the
 * days it saved: the judge of the candidates and the watch. Solana is made around the clock.
 */
describe("the jobs that read the saved days", () => {
  const SOLANA = upDownOf("KXSOL15M") ?? BITCOIN_15M
  const signOf = async (store: DocumentStore) =>
    gapSignStandings(await readGapSigns(store), 7).find(
      ({ series }) => series === ETHER.dataset
    )
  /** The first day with markets, a Thursday: 17 December 2026. Christmas is the Friday of the week after. */
  const FIRST = Date.UTC(2026, 11, 17)
  const past = fakePast({ since: FIRST + 1 })
  /** Kalshi's past, which has no contract of a price that is not made. */
  const load: BarsLoader = async (request) =>
    (await past.load(request)).filter(({ closeTs }) =>
      priceIsMade(closeTs, upDownOf(request.series) ?? BITCOIN_15M)
    )

  it("go through closed weekends and a long holiday without waiting, and find nothing missing", async () => {
    const store = blobLike()
    for (const { series } of [ETHER, SOLANA])
      await writeDown(store, FIRST, wish(ALWAYS, { series: [series] }))

    for (let day = 0; day < 12; day++) {
      const dayEnd = FIRST + (day + 1) * DAY
      const now = dayEnd + 4.5 * HOUR
      const tools = { store, clock: clockAt(now), deadline: now + 800_000 }
      const at = new Date(dayEnd - DAY).toISOString().slice(0, 10)

      const history = await runHistory({ ...tools, load })
      expect(history.did, at).toMatchObject({
        state: "up_to_date",
        problem: null,
      })
      // The new week locks the days of a closed Sunday too, on the Monday on which it begins.
      const locks = (await listDatasets(store)).map(
        ({ info }) => info.lockedFrom
      )
      expect(new Set(locks), at).toEqual(new Set([lockedFromAt(now)]))

      expect((await judge(store, now)).did, at).toMatchObject({
        state: "up_to_date",
        days: 1,
        leftOut: 0,
        waitsFor: null,
        problem: null,
      })
      expect((await runWatch(tools)).did.problem, at).toBeNull()

      const health = await jobsHealth({
        store,
        now,
        viewer: OWNER,
        hasDatabase: false,
      })
      expect(health.incompleteDays, at).toEqual([])
      expect(
        health.problems.filter((one) => /judge of|signs of/.test(one)),
        at
      ).toEqual([])
      expect((await signOf(store))?.unreadDays, at).toBe(0)
    }

    const { record } = await readCandidateTests(store)
    expect(record?.gaps).toEqual([])
    // Six whole days and the early close of 24 December, against twelve days around the clock.
    expect(record?.judged.map(({ test }) => test.seen)).toEqual([
      6 * 26 + 14,
      12 * 96,
    ])
    expect((await signOf(store))?.days.map(({ markets }) => markets)).toEqual([
      26, 26, 14, 0, 0, 0, 26,
    ])
    const saved = await loadDataset(store, ETHER.dataset)
    expect(saved?.shards).toHaveLength(7)
    expect(
      saved?.emptyDays?.map(({ from, missingEvents }) => [
        new Date(from).toISOString().slice(0, 10),
        missingEvents,
      ])
    ).toEqual([
      ["2026-12-19", 0],
      ["2026-12-20", 0],
      ["2026-12-25", 0],
      ["2026-12-26", 0],
      ["2026-12-27", 0],
    ])
  })
})

describe("a gap sign that scores", () => {
  /** How the small sign of a series stands after five weeks in which no market closed at a weekend or at Christmas. */
  const standingOf = (dataset: string, isLost = (_: number) => false) => {
    const plan = planOf(dataset)
    let saved = startSavedGapSign()
    for (let day = 0; day < 35; day++) {
      const isOpen = isTradingMinute(
        CLOSES_AT_NIGHT,
        BEGIN + day * DAY + 17 * HOUR
      )
      const markets = isOpen && !isLost(day) ? dayOf(day, 70 + (day % 5)) : []
      const next = takeGapDay(plan, saved, placeAt(day), markets)
      if (!next) throw new Error(`The sign refused the made-up day ${day}.`)
      saved = next
    }
    const [standing] = gapSignStandings({ signs: { [dataset]: saved } }, 35, [
      plan,
    ])
    if (!standing) throw new Error("The sign is not told.")
    return standing
  }

  it("refuses no weekend and no holiday of a price that has them, and every day that is lost", () => {
    const ether = standingOf(ETHER.dataset)
    expect(ether).toMatchObject({
      stage: "watching",
      daysRefused: 0,
      unreadDays: 0,
    })
    const closed = ether.days.filter(({ outcome }) => outcome === "closed")
    // Five weekends, and Christmas on a Friday.
    expect(closed).toHaveLength(11)
    expect(ether.daysCounted + closed.length).toBe(35 - 3)
    // A Wednesday without a market is a fault.
    expect(standingOf(ETHER.dataset, (day) => day === 17).daysRefused).toBe(1)
    // So is each of these days for a price that is made around the clock.
    expect(standingOf("sol-15m").daysRefused).toBe(11 - 1)
  })
})

it("has a price of its own hours: Bitcoin goes on when Ether is closed", () => {
  expect(pauseOf(EVENING + HOUR)).toBeNull()
  expect(pauseOf(EVENING + HOUR, ETHER)?.why).toBe("closed")
})
