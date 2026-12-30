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
import { listDatasets } from "@ktrader/db"
import type * as Rows from "@ktrader/kalshi/series-rows"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import type { SocketStatus } from "@ktrader/kalshi/socket"
import { pauseOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it, vi } from "vitest"

import { createBarsLoader, eventsIn, nextBars } from "./bars"
import type { BarsRest } from "./bars"
import { systemClock } from "./clock"
import { liveHealth } from "./health"
import { createMinuteHistory } from "./history"
import { DATASETS, readHistoryState, runHistory } from "./jobs/history"
import { blobLike } from "./jobs/testing/market"
import { eventsAround } from "./listing"
import { createDesk } from "./live-desk"
import { fakeCharts } from "./testing/fake-charts"
import { fakePast } from "./testing/fake-past"
import { windowSpec } from "./testing/specs"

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
  index: { lastTs: null, delayMs: null, problem: null },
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
  })

  it("is saved without its weekends, which are neither waited for nor missing", async () => {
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
    expect(saved?.emptyDays ?? []).toEqual([])
  })
})

it("has a price of its own hours: Bitcoin goes on when Ether is closed", () => {
  expect(pauseOf(EVENING + HOUR)).toBeNull()
  expect(pauseOf(EVENING + HOUR, ETHER)?.why).toBe("closed")
})
