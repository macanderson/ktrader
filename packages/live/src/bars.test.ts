import type { MarketSpec } from "@ktrader/core"
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { memoryStore, publishDataset, saveShard } from "@ktrader/db"
import { BITCOIN, UPDOWN_SERIES, upDownOfTicker } from "@ktrader/kalshi/coins"
import type { Candle } from "@ktrader/kalshi/normalize"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { MarketRow } from "@ktrader/kalshi/rest"
import { parseEvent, parseMarket } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import {
  beginningOf,
  countBetween,
  createBarsLoader,
  eventsIn,
  goOnFrom,
  nextBars,
  isClosedDay,
  PAST_SERIES,
  RESULT_WAIT_MS,
  startFor,
} from "./bars"
import type { BarsLoader, BarsRest } from "./bars"
import { createIndexDays, saveIndexDay } from "./index-days"
import { addNightlyOdds } from "./jobs/nightly-days"
import { savedDays } from "./jobs/saved-days"
import { addNights, createNightsOf } from "./nights"
import { fakeCharts } from "./testing/fake-charts"
import { fakePast } from "./testing/fake-past"
import { nightOf } from "./testing/nights"
import { hourSpecs, windowSpec } from "./testing/specs"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const WINDOW = 15 * MINUTE
/** How long after a close its result comes. */
const SETTLES_AFTER = 5_000
/** A Monday, 10 AM in New York. */
const CLOSE = Date.UTC(2026, 11, 28, 15)

/** A made-up Bitcoin price that never stands still. */
const price = (ts: number): number =>
  50_000 + 300 * Math.sin(ts / 2.3e6) + 9 * Math.sin(ts / 7_700)

const flat = (value: number) => ({
  open: value,
  high: value,
  low: value,
  close: value,
})
const candle = (endTs: number, changes: Partial<Candle> = {}): Candle => ({
  endTs,
  bid: flat(4_900),
  ask: flat(5_100),
  price: { ...flat(5_000), low: 4_800, high: 5_200 },
  qty: 500,
  ...changes,
})

interface FakeOptions {
  /** One minute of one contract. Undefined when Kalshi has none. */
  candleAt?: (ticker: string, endTs: number) => Candle | undefined
  change?: (spec: MarketSpec) => Partial<MarketRow>
  /** Each market is only where its result puts it: in the archive before this, else in the live list. */
  archivedBefore?: number
  missingCharts?: boolean
  /** When the timetable has no event, so that Kalshi knows no chart. */
  noEventAt?: (closeTs: number) => boolean
  /** What the coin costs, and how many decimals a reading of its index has. Bitcoin's unless told otherwise. */
  costs?: (ts: number) => number
  indexDecimals?: number
}

/** Kalshi after everything up to 3 PM has settled. */
function kalshi({
  candleAt = (_, endTs) => candle(endTs),
  change = () => ({}),
  archivedBefore = 0,
  missingCharts = false,
  noEventAt = () => false,
  costs = price,
  indexDecimals = 2,
}: FakeOptions = {}) {
  const asked: { count: number; archive: boolean | undefined }[] = []
  /** The events whose charts were read. */
  const charts: string[] = []
  const { read } = fakeCharts(CLOSE, costs, () => missingCharts, indexDecimals)
  const settled = (spec: MarketSpec): MarketRow => {
    const floorStrike = spec.floorStrike ?? costs(spec.openTs)
    const row: MarketRow = {
      spec: { ...spec, floorStrike, status: "settled", result: "yes" },
      quote: {
        ticker: spec.ticker,
        ts: CLOSE,
        bid: null,
        bidQty: 0,
        ask: null,
        askQty: 0,
        last: null,
      },
      volume: 1_000,
      openInterest: 0,
    }
    return { ...row, ...change(row.spec) }
  }
  const rest: BarsRest = {
    read: (path, call) => {
      const event = call?.params?.event_ticker ?? ""
      charts.push(event)
      if (noEventAt(parseEvent(event)?.closeTs ?? NaN))
        return Promise.reject(new KalshiError("No such event.", 404, null))
      return read(path, call)
    },
    cutoff: () =>
      Promise.resolve({ marketsTs: archivedBefore, tradesTs: archivedBefore }),
    markets: ({ tickers = [], eventTicker = "", archive }) => {
      asked.push({ count: tickers.length, archive })
      const closeTs = parseEvent(eventTicker)?.closeTs
      const specs = closeTs
        ? hourSpecs({ closeTs, lowest: 49_800, count: 5 })
        : tickers.map((ticker) =>
            windowSpec(
              (parseMarket(ticker)?.closeTs ?? 0) - WINDOW,
              {},
              upDownOfTicker(ticker) ?? undefined
            )
          )
      return Promise.resolve(
        specs
          .filter((spec) => !closeTs || spec.eventTicker === eventTicker)
          .filter(
            (spec) =>
              spec.closeTs + SETTLES_AFTER < archivedBefore ===
              (archive ?? false)
          )
          .map(settled)
      )
    },
    candles: (tickers, { fromTs, toTs }) => {
      const minutes = Array.from(
        { length: (toTs - fromTs) / MINUTE + 1 },
        (_, i) => fromTs + i * MINUTE
      )
      return Promise.resolve(
        new Map(
          tickers.map((ticker) => [
            ticker,
            minutes.flatMap((endTs) => candleAt(ticker, endTs) ?? []),
          ])
        )
      )
    },
  }
  return { rest, asked, charts }
}

const lastWindow = { series: "KXBTC15M", from: CLOSE, to: CLOSE } as const

describe("PAST_SERIES", () => {
  it("has Bitcoin's two first, then the up-or-down series of every other coin, each once", () => {
    expect(PAST_SERIES.slice(0, 2)).toEqual(["KXBTC15M", "KXBTCD"])
    expect(PAST_SERIES.slice(2)).toEqual(
      UPDOWN_SERIES.map(({ series }) => series).filter(
        (series) => series !== "KXBTC15M"
      )
    )
    expect(PAST_SERIES).toEqual(
      expect.arrayContaining(["KXETH15M", "KXSOL15M", "KXXRP15M"])
    )
    expect(new Set(PAST_SERIES).size).toBe(PAST_SERIES.length)
  })

  it("has no holiday in it, so the history job waits for New Year's Day as for any other", () => {
    for (const series of PAST_SERIES)
      expect(isClosedDay(series, Date.UTC(2027, 0, 2)), series).toBe(false)
  })
})

describe("createBarsLoader", () => {
  it("keeps a market that was settled between yes and no, with what it paid", async () => {
    const { rest } = kalshi({
      change: (spec) => ({ spec: { ...spec, result: null, payout: 4_000 } }),
    })
    const waiting: number[] = []
    const bars = await createBarsLoader(rest)(lastWindow, undefined, (ts) =>
      waiting.push(ts)
    )
    expect(bars.map(({ result }) => result)).toEqual([4_000])
    expect(waiting).toEqual([])
    expect(countBetween(bars)).toBe(1)
  })

  it("puts prices, the index and our odds side by side", async () => {
    const { rest } = kalshi()
    const [bars, ...others] = await createBarsLoader(rest)(lastWindow)
    expect(others).toEqual([])
    expect(bars).toMatchObject({
      ticker: "KXBTC15M-26DEC281000-00",
      kind: "updown",
      openTs: CLOSE - WINDOW,
      closeTs: CLOSE,
      floorStrike: price(CLOSE - WINDOW),
      result: "yes",
      stepMs: MINUTE,
    })
    const { bid, ask, low, high, index, history, odds } = bars ?? {}
    expect(bid).toEqual(new Uint16Array(15).fill(4_900))
    expect(ask).toEqual(new Uint16Array(15).fill(5_100))
    expect(low).toEqual(new Uint16Array(15).fill(4_800))
    expect(high).toEqual(new Uint16Array(15).fill(5_200))

    const openTs = CLOSE - WINDOW
    index?.forEach((value, bar) => {
      const actual = price(openTs + (bar + 1) * MINUTE)
      expect(Math.abs(value - actual)).toBeLessThan(2)
      // At the close there is nothing left to say.
      const isUp = actual > price(openTs)
      if (bar < 14) expect((odds?.[bar] ?? 0) > 5_000).toBe(isUp)
      else expect(odds?.[bar]).toBe(0)
    })
    expect(history).toHaveLength(31)
    history?.forEach((value, i) => {
      const actual = price(openTs - (30 - i) * MINUTE)
      expect(Math.abs(value - actual)).toBeLessThan(2)
    })
  })

  it("loads another coin's contracts with that coin's own index and decimals", async () => {
    // XRP costs less than a dollar. It crosses its price at the open twice in these 15 minutes.
    const strike = 0.7512
    const xrp = (ts: number): number =>
      strike + 0.0006 * Math.sin((ts - (CLOSE - WINDOW)) / 1.1e5)
    const { rest, charts } = kalshi({ costs: xrp, indexDecimals: 5 })
    const load = createBarsLoader(rest)
    const [bars, ...others] = await load({
      series: "KXXRP15M",
      from: CLOSE,
      to: CLOSE,
    })
    expect(others).toEqual([])
    expect(bars).toMatchObject({
      ticker: "KXXRP15M-26DEC281000-00",
      kind: "updown",
      coin: "XRP",
      decimals: 4,
      floorStrike: strike,
    })
    // Its index comes from the charts of its own hourly series, not from Bitcoin's.
    expect(charts.length).toBeGreaterThan(0)
    expect(charts.every((event) => event.startsWith("KXXRPD-"))).toBe(true)

    const { index, odds } = bars ?? {}
    const sides = new Set<boolean>()
    index?.forEach((value, bar) => {
      const actual = xrp(CLOSE - WINDOW + (bar + 1) * MINUTE)
      expect(Math.abs(value - actual)).toBeLessThan(0.000_05)
      // Too close to the strike to call.
      if (bar === 14 || Math.abs(actual - strike) < 0.000_2) return
      // In whole cents the strike would be 75 cents, and every minute would look like a sure win.
      expect((odds?.[bar] ?? 0) > 5_000).toBe(actual > strike)
      sides.add(actual > strike)
    })
    expect(sides.size).toBe(2)
    // Bitcoin's bars say neither: that is what leaving them out means.
    const [bitcoin] = await load(lastWindow)
    expect(bitcoin).not.toHaveProperty("coin")
    expect(bitcoin).not.toHaveProperty("decimals")
  })

  it("refuses a series whose past it cannot load", async () => {
    const { rest } = kalshi()
    const load = createBarsLoader(rest)
    // Not followed at all, and Bitcoin's hourly ranges, which nobody loads.
    for (const series of ["KXGOLD15M", "KXBTC"])
      await expect(load({ series, from: CLOSE, to: CLOSE })).rejects.toThrow(
        `${series} is not a series whose past can be loaded.`
      )
  })

  it("keeps the last quote through a minute without a candle", async () => {
    const [quiet, empty] = [CLOSE - 11 * MINUTE, CLOSE - 10 * MINUTE]
    const { rest } = kalshi({
      candleAt: (_, endTs) =>
        endTs === quiet
          ? undefined
          : endTs === empty
            ? candle(endTs, { bid: flat(0), ask: flat(10_000), price: null })
            : candle(endTs, { bid: flat(Math.round(endTs / MINUTE) % 100) }),
    })
    const [bars] = await createBarsLoader(rest)(lastWindow)
    expect(bars?.bid[3]).toBe(bars?.bid[2])
    expect(bars?.ask[3]).toBe(5_100)
    expect([bars?.low[3], bars?.high[3]]).toEqual([0, 0])
    // Nobody was there, which is not a price of 0 and 100 cents.
    expect([bars?.bid[4], bars?.ask[4]]).toEqual([0, 0])
    expect(bars?.bid[5]).toBeGreaterThan(0)
  })

  it("takes the rungs of an hourly ladder that had a buyer and a seller", async () => {
    const oneSided = "KXBTCD-26DEC2810-T49899.99"
    const { rest } = kalshi({
      candleAt: (ticker, endTs) =>
        candle(endTs, ticker === oneSided ? { bid: flat(0) } : {}),
      change: ({ ticker }) =>
        ticker.endsWith("T49999.99") ? { volume: 0 } : {},
    })
    const load = createBarsLoader(rest)
    const bars = await load({ series: "KXBTCD", from: CLOSE, to: CLOSE })
    expect(bars.map(({ floorStrike }) => floorStrike)).toEqual([
      49_799.99, 50_099.99, 50_199.99,
    ])
    expect(bars.every(({ odds }) => odds.length === 60)).toBe(true)
    // The lower the strike, the likelier it is to end above it.
    const early = bars.map(({ odds }) => odds[10] ?? 0)
    expect(early).toEqual(early.toSorted((a, b) => b - a))
    expect(new Set(early).size).toBe(3)
  })

  it("waits until every rung of an hour has its result", async () => {
    const { rest } = kalshi({
      change: (spec) =>
        spec.ticker.endsWith("T49999.99")
          ? { spec: { ...spec, result: null } }
          : {},
    })
    const load = createBarsLoader(rest)
    expect(await load({ series: "KXBTCD", from: CLOSE, to: CLOSE })).toEqual([])
  })

  it("leaves out the daily ladder, which trades for longer than an hour", async () => {
    const { rest } = kalshi()
    const fivePm = CLOSE - 17 * HOUR
    const load = createBarsLoader(rest)
    expect(await load({ series: "KXBTCD", from: fivePm, to: fivePm })).toEqual(
      []
    )
  })

  it("asks for a day in pieces and misses none of it", async () => {
    const { rest, asked } = kalshi({
      archivedBefore: CLOSE - 12 * HOUR,
      // This one has no result yet.
      change: (spec) =>
        spec.closeTs === CLOSE ? { spec: { ...spec, result: null } } : {},
    })
    const bars = await createBarsLoader(rest)({
      series: "KXBTC15M",
      from: CLOSE - 24 * HOUR + 1,
      to: CLOSE,
    })
    expect(bars.map(({ closeTs }) => closeTs)).toEqual(
      Array.from({ length: 95 }, (_, i) => CLOSE - (95 - i) * WINDOW)
    )
    expect(asked).toEqual([
      { count: 25, archive: true },
      { count: 25, archive: true },
      { count: 25, archive: false },
      { count: 21, archive: false },
      // The windows of the second piece that settled at the cutoff or later.
      { count: 3, archive: false },
    ])
    expect(bars.every(({ odds }) => odds[7] !== 0)).toBe(true)
  })

  it("finds the last window of a day that settled after the archive's end, with its own candles", async () => {
    const { rest, asked } = kalshi({ archivedBefore: CLOSE })
    const candles: [number, boolean | undefined][] = []
    const bars = await createBarsLoader({
      ...rest,
      candles: (tickers, period, signal) => {
        candles.push([tickers.length, period.archive])
        return rest.candles(tickers, period, signal)
      },
    })({ series: "KXBTC15M", from: CLOSE - 2 * WINDOW, to: CLOSE })
    expect(bars.map(({ closeTs }) => closeTs)).toEqual([
      CLOSE - 2 * WINDOW,
      CLOSE - WINDOW,
      CLOSE,
    ])
    expect(asked).toEqual([
      { count: 3, archive: true },
      { count: 1, archive: false },
    ])
    expect(candles).toEqual([
      [2, true],
      [1, false],
    ])
  })

  it("finds an hour that settled after the archive's end", async () => {
    const { rest } = kalshi({ archivedBefore: CLOSE })
    const bars = await createBarsLoader(rest)({
      series: "KXBTCD",
      from: CLOSE,
      to: CLOSE,
    })
    expect(bars).toHaveLength(5)
  })

  it("fails when the index does not load, so that no hole is kept for good", async () => {
    const { rest } = kalshi({ missingCharts: true })
    await expect(createBarsLoader(rest)(lastWindow)).rejects.toThrow("index")
  })

  it("loads the day after the weekly maintenance, in which no event closes", async () => {
    // Thursday, 24 December: nothing hourly closes at 2, 3, 4 and 5 AM in New York.
    const [two, five] = [7, 10].map((hour) => Date.UTC(2026, 11, 24, hour))
    const { rest, charts } = kalshi({
      noEventAt: (ts) => ts >= (two ?? 0) && ts <= (five ?? 0),
    })
    const close = Date.UTC(2026, 11, 24, 20)
    const bars = await createBarsLoader(rest)({
      series: "KXBTC15M",
      from: close,
      to: close,
    })
    expect(bars).toHaveLength(1)
    expect(charts.length).toBeGreaterThan(0)
  })

  it("wants nothing more of a day of which one part has failed", async () => {
    const day = { series: "KXBTC15M", from: CLOSE - 24 * HOUR, to: CLOSE }
    for (const missingCharts of [true, false]) {
      const { rest } = kalshi({ missingCharts })
      const waiting: (AbortSignal | undefined)[] = []
      /** The charts of the index stand in the same line. */
      const charts: (AbortSignal | undefined)[] = []
      const load = createBarsLoader({
        ...rest,
        read: (path, call) => {
          if (missingCharts) return rest.read(path, call)
          charts.push(call?.signal)
          return new Promise((_, reject) => {
            call?.signal?.addEventListener("abort", () => {
              reject(call.signal?.reason as Error)
            })
          })
        },
        markets: ({ tickers = [] }, signal) => {
          // The first part is refused, unless the index is what fails. The others stand in line.
          if (!missingCharts && waiting.length === 0) {
            waiting.push(signal)
            return Promise.reject(new Error("Kalshi answered 429."))
          }
          expect(tickers.length).toBeGreaterThan(0)
          waiting.push(signal)
          return new Promise((_, reject) => {
            signal?.addEventListener("abort", () => {
              reject(signal.reason as Error)
            })
          })
        },
      })
      const stop = new AbortController()
      await expect(load(day, stop.signal)).rejects.toThrow(
        missingCharts ? "index" : "429"
      )
      expect(waiting).toHaveLength(4)
      expect(waiting.every((signal) => signal?.aborted)).toBe(true)
      expect(charts.length > 0).toBe(!missingCharts)
      expect(charts.every((signal) => signal?.aborted)).toBe(true)
      expect(stop.signal.aborted).toBe(false)
    }
  })
})

describe("the odds of the nightly numbers", () => {
  const DAY = 24 * HOUR
  const MIDNIGHT = Date.UTC(2026, 11, 28)
  const windows = { series: "KXBTC15M", from: MIDNIGHT - HOUR, to: CLOSE }

  it("stand beside the usual ones, which stay as they are", async () => {
    const { rest } = kalshi()
    const usual = await createBarsLoader(rest)(windows)
    const nights = [-2, -1, 0].map((days) =>
      nightOf(MIDNIGHT + days * DAY, 1.3)
    )
    const both = await createBarsLoader(rest, () => Promise.resolve(nights))(
      windows
    )
    expect(both).toHaveLength(usual.length)
    for (const [i, { nightly, ...bars }] of both.entries()) {
      expect(bars).toEqual(usual[i])
      expect(nightly?.odds).toHaveLength(15)
      // Livelier numbers are less sure of the side that is ahead.
      const [ours, theirs] = [bars.odds[5] ?? 0, nightly?.odds[5] ?? 0]
      expect(Math.abs(theirs - 5_000)).toBeLessThan(Math.abs(ours - 5_000))
      expect(nightly?.expectedMove).toBeGreaterThan(bars.expectedMove ?? 1)
    }
  })

  it("come from the night that was known at each minute, and never from a later one", async () => {
    const { rest } = kalshi()
    const load = (nights: ModelNight[]) =>
      createBarsLoader(rest, () => Promise.resolve(nights))(windows)
    const before = [nightOf(MIDNIGHT - DAY), nightOf(MIDNIGHT)]
    const plain = await load(before)
    const changed = await load([
      nightOf(MIDNIGHT - DAY),
      nightOf(MIDNIGHT, 1.3),
    ])
    for (const [i, { nightly, closeTs, odds }] of changed.entries()) {
      // With the fixed numbers for a night, the odds are the usual ones.
      expect(plain[i]?.nightly?.odds).toEqual(odds)
      if (closeTs <= MIDNIGHT) expect(nightly?.odds).toEqual(odds)
      else expect(nightly?.odds).not.toEqual(odds)
    }
  })

  it("are left out for a market whose night is not there", async () => {
    const { rest } = kalshi()
    const load = createBarsLoader(rest, () =>
      Promise.resolve([nightOf(MIDNIGHT - DAY)])
    )
    const closes = (await load(windows))
      .filter(({ nightly }) => nightly)
      .map(({ closeTs }) => closeTs)
    // The window that closes at midnight sharp is one of the day that ends.
    expect(closes).toEqual(
      [4, 3, 2, 1, 0].map((ago) => MIDNIGHT - ago * WINDOW)
    )
  })

  it("read a coin's nights again only for one that was missing", async () => {
    const store = memoryStore()
    await addNights(store, "BTC", [nightOf(MIDNIGHT - DAY)])
    let opened = 0
    const nightsOf = createNightsOf(() => {
      opened += 1
      return store
    })
    const newest = async (closeTs: number) =>
      (await nightsOf("BTC", closeTs))?.at(-1)?.ts
    expect(await newest(MIDNIGHT)).toBe(MIDNIGHT - DAY)
    expect(await newest(MIDNIGHT)).toBe(MIDNIGHT - DAY)
    expect(opened).toBe(1)
    expect(await newest(MIDNIGHT + WINDOW)).toBe(MIDNIGHT - DAY)
    await addNights(store, "BTC", [nightOf(MIDNIGHT)])
    expect(await newest(MIDNIGHT + WINDOW)).toBe(MIDNIGHT)
    expect(await newest(MIDNIGHT + DAY)).toBe(MIDNIGHT)
    expect(opened).toBe(3)
    expect(await nightsOf("NEAR", MIDNIGHT)).toBeNull()
  })

  it("are the same for a day that was saved before there were nights", async () => {
    const store = memoryStore()
    const { rest } = kalshi()
    const day = {
      series: "KXBTC15M",
      from: MIDNIGHT - DAY + MINUTE,
      to: MIDNIGHT,
    }
    const nights = [-2, -1].map((days) => nightOf(MIDNIGHT + days * DAY, 1.3))
    await addNights(store, "BTC", nights)
    const id = "btc-15m"
    const manifest = await publishDataset(
      store,
      {
        id,
        title: "Bitcoin, 15 minutes",
        kind: "updown",
        stepMs: MINUTE,
        lockedFrom: MIDNIGHT,
        source: "made up",
      },
      [await saveShard(store, id, await createBarsLoader(rest)(day))]
    )
    const readDay = createIndexDays(rest, BITCOIN)
    const add = () =>
      addNightlyOdds(store, BITCOIN, manifest, 0, MIDNIGHT, () => false)
    // Without the index of these days nothing can be worked out, and the day stays as it is.
    expect(await add()).toEqual({
      shards: manifest.shards,
      added: 0,
      through: MIDNIGHT,
    })
    for (const to of [-2, -1, 0].map((days) => MIDNIGHT + days * DAY)) {
      const index = await readDay(to, CLOSE, true)
      if (index) await saveIndexDay(store, "BTC", index)
    }
    const { shards, added } = await add()
    expect(added).toBe(1)
    const bars = await createBarsLoader(
      rest,
      createNightsOf(() => store)
    )(day)
    expect(bars.every(({ nightly }) => nightly)).toBe(true)
    for await (const saved of savedDays(store, { ...manifest, shards }))
      expect(saved).toEqual({ bars, through: MIDNIGHT })
    expect.assertions(4)
  })
})

describe("nextBars", () => {
  const next = (missing: readonly number[], through = CLOSE - HOUR) =>
    nextBars(fakePast({ missing }).load, "KXBTC15M", through, CLOSE)

  it("stops at a result that is still on its way", async () => {
    // The one after it would be counted twice if it were handed out now.
    const news = await next([CLOSE - WINDOW])
    expect(news?.through).toBe(CLOSE - 2 * WINDOW)
    expect(news?.bars.map(({ closeTs }) => closeTs)).toEqual([
      CLOSE - 3 * WINDOW,
      CLOSE - 2 * WINDOW,
    ])
    // Asking again at once would bring nothing new.
    expect(news?.isBehind).toBe(false)
  })

  it("does not wait for ever", async () => {
    const lost = CLOSE - 90 * MINUTE
    const news = await next([lost], lost - WINDOW)
    expect(news?.through).toBe(CLOSE)
    expect(news?.bars).toHaveLength(6)
  })

  it("waits three hours for a result that Kalshi says is still to come", async () => {
    const late = CLOSE - 90 * MINUTE
    const { load } = fakePast({ missing: [late] })
    const waits: BarsLoader = (request, signal, onWaiting) => {
      onWaiting?.(late)
      return load(request, signal)
    }
    const at = (now: number) =>
      nextBars(waits, "KXBTC15M", late - 2 * WINDOW, now)
    expect((await at(CLOSE))?.through).toBe(late - WINDOW)
    expect((await at(late + RESULT_WAIT_MS - 1))?.through).toBe(late - WINDOW)
    expect((await at(late + RESULT_WAIT_MS))?.through).toBe(
      late + RESULT_WAIT_MS
    )
    // Longer than Kalshi's weekly maintenance.
    expect(RESULT_WAIT_MS).toBeGreaterThan(2 * HOUR)
  })

  it("says when there is more than a day to catch up with", async () => {
    const news = await next([], CLOSE - 30 * HOUR)
    expect(news?.through).toBe(CLOSE - 6 * HOUR)
    expect(news?.isBehind).toBe(true)
  })
})

describe("eventsIn", () => {
  it("counts the events that close on a day, without the 5 PM one of the hourly contracts", () => {
    const from = Date.UTC(2026, 11, 28) + MINUTE
    const to = Date.UTC(2026, 11, 29)
    expect(eventsIn({ series: "KXBTC15M", from, to })).toBe(96)
    expect(eventsIn({ series: "KXBTCD", from, to })).toBe(23)
    expect(eventsIn({ series: "KXBTC15M", from, to: from })).toBe(0)
  })
})

describe("beginningOf", () => {
  const DAY = 24 * HOUR
  const begin = (archivedBefore: number, now = CLOSE) =>
    beginningOf(
      createBarsLoader(kalshi({ archivedBefore }).rest),
      "KXBTCD",
      now
    )

  it("stays out of Kalshi's archive, with a day to spare", async () => {
    const midnight = Date.UTC(2026, 10, 20)
    expect(await begin(midnight)).toBe(midnight + DAY)
    // The archive can end in the middle of an hour.
    expect(await begin(midnight + 20 * MINUTE)).toBe(midnight + DAY)
  })

  it("goes back no further than 45 days, and never past now", async () => {
    expect(await begin(CLOSE - 60 * DAY)).toBe(startFor("KXBTCD", CLOSE))
    expect(await begin(CLOSE - HOUR)).toBe(CLOSE)
  })

  it("asks a loader without an archive nothing", async () => {
    expect(await beginningOf(fakePast().load, "KXBTC15M", CLOSE)).toBe(
      startFor("KXBTC15M", CLOSE)
    )
  })
})

describe("goOnFrom", () => {
  const DAY = 24 * HOUR
  const archiveEnd = CLOSE - 40 * DAY
  const load = Object.assign(fakePast().load, {
    archiveEnd: () => Promise.resolve(archiveEnd),
  })
  const from = (through: number | null) =>
    goOnFrom(load, "KXBTC15M", through, CLOSE)

  it("goes on where the last run stopped", async () => {
    expect(await from(CLOSE - DAY)).toBe(CLOSE - DAY)
    expect(await from(CLOSE - 35 * DAY)).toBe(CLOSE - 35 * DAY)
  })

  it("leaves nothing out after a long pause that the archive does not hold", async () => {
    const through = CLOSE - 60 * DAY
    const { load: unarchived } = fakePast()
    expect(await goOnFrom(unarchived, "KXBTC15M", through, CLOSE)).toBe(through)
  })

  it("begins outside Kalshi's archive, and leaves it when it has grown over a long pause", async () => {
    expect(await from(null)).toBe(archiveEnd + DAY)
    expect(await from(CLOSE - 44 * DAY)).toBe(archiveEnd + DAY)
  })

  it("begins with the days that are saved, although Kalshi has them in its archive only", async () => {
    const start = startFor("KXBTC15M", CLOSE)
    const midnight = Math.ceil(start / DAY) * DAY
    /** A dataset that begins at `first` and has the nightly odds from `nightly` on. */
    const begin = (
      first: number,
      through: number | null = null,
      { nightly = 0, numbers }: { nightly?: number; numbers?: "nightly" } = {}
    ) => {
      const isIn: BarsLoader["saved"] = ({ from, to, numbers }) =>
        Promise.resolve(
          from > first && (!numbers || from > nightly) ? { bars: [], to } : null
        )
      const withDays = Object.assign(fakePast().load, {
        archiveEnd: () => Promise.resolve(CLOSE - 10 * DAY),
        saved: isIn,
      })
      return goOnFrom(
        ...([withDays, "KXBTC15M", through, CLOSE, undefined] as const),
        numbers
      )
    }
    expect(await begin(start - DAY)).toBe(start)
    expect(await begin(0, CLOSE - 40 * DAY)).toBe(CLOSE - 40 * DAY)
    // One that was begun a moment ago has whole days only.
    expect(await begin(midnight)).toBe(midnight)
    expect(await begin(midnight + DAY)).toBe(CLOSE - 9 * DAY)
    // The nightly side begins where its odds are saved.
    const numbers = "nightly"
    expect(await begin(0, null, { numbers })).toBe(start)
    expect(await begin(0, null, { numbers, nightly: CLOSE })).toBe(
      CLOSE - 9 * DAY
    )
  })
})
