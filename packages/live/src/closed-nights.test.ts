/**
 * The nightly numbers of a price that closes for nights and weekends: the days of its
 * index, the nights learned from them, and the odds in saved days. No row has such
 * hours yet, so here Ether closes at night and has no pair on the exchanges.
 */
import type { MarketSpec } from "@ktrader/core"
import { DAYS_BEHIND_A_NIGHT } from "@ktrader/core/pricing/nightly"
import { CLOSES_AT_NIGHT } from "@ktrader/core/testing/trading-hours"
import {
  isTrading,
  isTradingMinute,
  tradesThrough,
} from "@ktrader/core/trading-hours"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset, readShard, unpackBars } from "@ktrader/db"
import type * as Rows from "@ktrader/kalshi/series-rows"
import { BITCOIN, BITCOIN_15M, coinOf, upDownOf } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it, vi } from "vitest"

import { createBarsLoader } from "./bars"
import type { BarsLoader } from "./bars"
import { systemClock } from "./clock"
import { createIndexDays, readIndexDay, saveIndexDay } from "./index-days"
import type { IndexDay } from "./index-days"
import { jobsHealth } from "./jobs/health"
import { runHistory } from "./jobs/history"
import { nightsFrom, runNights } from "./jobs/nights"
import { blobLike } from "./jobs/testing/market"
import {
  addNights,
  readNights,
  readNightsState,
  rememberNights,
} from "./nights"
import { fakeCharts } from "./testing/fake-charts"
import { fakePast } from "./testing/fake-past"
import { indexDayOf, nightOf } from "./testing/nights"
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
const ETHER = coinOf("ETH") ?? BITCOIN
/** Its own 15-minute events draw its index. */
const ZCASH: Coin = {
  ...(coinOf("ZEC") ?? BITCOIN),
  tradingHours: CLOSES_AT_NIGHT,
  pair: null,
}
/** The midnight that ends Friday, 13 November 2026. */
const FRIDAY = Date.UTC(2026, 10, 14)
const SATURDAY = FRIDAY + DAY
const SUNDAY = SATURDAY + DAY
const MONDAY = SUNDAY + DAY
const isOpen = (ts: number): boolean => isTradingMinute(CLOSES_AT_NIGHT, ts)

/** A day of the index as the nights job saves it: nothing moves while the price is not made. With `repeats` the chart goes on through the night all the same. */
function closingDay(
  to: number,
  repeats = false,
  isThere: (ts: number) => boolean = isOpen
): IndexDay {
  const day = indexDayOf(to)
  const where = <T>(values: readonly T[], otherwise: T): T[] =>
    values.map((value, i) =>
      isThere(to - DAY + (i + 1) * MINUTE) ? value : otherwise
    )
  return {
    to,
    moved: where(day.moved, 0),
    closes: repeats ? day.closes : where(day.closes, null),
  }
}

/** Kalshi's charts, which it has for events of trading hours only. They go on through the night, unless they are `cut` to the hours. */
function charts(now: number, isCut = false) {
  const asked: number[] = []
  const rest = fakeCharts(now, (ts) => 3_000 + 9 * Math.sin(ts / 4e6))
  const read: typeof rest.read = async (path, call) => {
    const closeTs = closeOf(String(call?.params?.event_ticker)) ?? NaN
    asked.push(closeTs)
    if (!isOpen(closeTs)) throw new KalshiError("not found", 404, "not_found")
    const answer = await rest.read(path, call)
    if (!isCut) return answer
    const { details } = answer.live_data as {
      details: { timeseries: { t: number }[] }
    }
    const timeseries = details.timeseries.filter(({ t }) =>
      isTrading(CLOSES_AT_NIGHT, t)
    )
    return { live_data: { details: { ...details, timeseries } } }
  }
  return { rest: { read }, asked }
}

const noCandles = (): Promise<never> =>
  Promise.reject(new Error("Nobody asks an exchange."))
const readDay = (to: number, now: number, isPatient = true) => {
  const { rest, asked } = charts(now)
  const day = createIndexDays(rest, ETHER, noCandles)(to, now, isPatient)
  return { day, asked }
}

describe("a day of the index", () => {
  it.each([true, false])(
    "on which the price is never made is a day without a move, and nobody is asked (patient: %s)",
    async (isPatient) => {
      const { day, asked } = readDay(SATURDAY, FRIDAY + 26 * HOUR, isPatient)
      expect(await day).toEqual({
        to: SATURDAY,
        moved: new Array(1_440).fill(0),
        closes: new Array(1_440).fill(null),
      })
      expect(asked).toEqual([])
      const store = blobLike()
      const saved = await day
      if (saved) await saveIndexDay(store, "ETH", saved)
      expect(await readIndexDay(store, "ETH", SATURDAY)).toEqual(saved)
    }
  )

  it("does not wait for the minutes after the close", async () => {
    // A quarter past midnight, three hours after it.
    const { day } = readDay(FRIDAY, FRIDAY + 15 * MINUTE)
    const read = await day
    const evening = Date.UTC(2026, 10, 13, 21)
    const at = (ts: number): number => (ts - (FRIDAY - DAY)) / MINUTE - 1
    expect(read?.closes[at(evening)]).toBeGreaterThan(2_900)
    expect(read?.closes[at(evening + HOUR)]).toBeNull()
    expect(read?.moved[at(evening + HOUR)]).toBe(0)
  })

  it.each([
    ["three hours on a chart, through the night", ETHER, false],
    ["three hours on a chart, from the open on", ETHER, true],
    ["an hour on a chart, through the night", ZCASH, false],
    ["an hour on a chart, from the open on", ZCASH, true],
  ])("has the first contract of the morning: %s", async (_, coin, isCut) => {
    const now = FRIDAY + 5 * HOUR
    const { rest } = charts(now, isCut)
    const day = await createIndexDays(rest, coin, noCandles)(FRIDAY, now, true)
    // The step into the first minute after the open is unknown when nothing comes before it.
    const known = Array.from({ length: 390 - 1 }, (_, i) => 871 + i)
    expect(known.filter((i) => day?.closes[i] === null)).toEqual([])
    expect(known.filter((i) => day?.moved[i] === 0)).toEqual([])
  })

  it("that has trading hours and no price is still a failure", async () => {
    const rest = { read: () => Promise.resolve({}) }
    await expect(
      createIndexDays(rest, ETHER, noCandles)(FRIDAY, FRIDAY + 5 * HOUR, true)
    ).rejects.toThrow("has a price of Ethereum on 2026-11-13.")
  })
})

/** What the nights job says at two minutes past `midnight`, reading Ether's index as the live job does. */
async function runAt(store: DocumentStore, midnight: number, coin: Coin) {
  const now = midnight + 2 * MINUTE
  const { rest, asked } = charts(now)
  const report = await runNights({
    store,
    clock: { ...systemClock, now: () => now },
    deadline: now + 800_000,
    coins: [coin],
    openIndex: (one) => createIndexDays(rest, one, noCandles),
  })
  return { report, asked }
}

describe("the nights job", () => {
  it("learns a night after every day, also a closed one, and nobody calls it late", async () => {
    const store = blobLike()
    const first = FRIDAY - DAY
    for (
      let to = first - (DAYS_BEHIND_A_NIGHT - 1) * DAY;
      to <= FRIDAY;
      to += DAY
    )
      await saveIndexDay(store, "ETH", closingDay(to))
    const nights = await nightsFrom(store, ETHER, first, FRIDAY)
    expect(nights.map(({ ts }) => ts)).toEqual([first, FRIDAY])
    await addNights(store, "ETH", nights)
    await rememberNights(store, { nights: { ETH: FRIDAY } })

    for (const midnight of [SATURDAY, SUNDAY]) {
      const { report, asked } = await runAt(store, midnight, ETHER)
      expect(asked).toEqual([])
      expect(report.failed).toBeUndefined()
      expect(report.did).toMatchObject({
        state: "up_to_date",
        days: { ETH: 1 },
        nights: { ETH: 1 },
        problem: null,
      })
    }
    const { report, asked } = await runAt(store, MONDAY, ETHER)
    expect(report.did).toMatchObject({ nights: { ETH: 1 }, problem: null })
    expect(asked.every(isOpen)).toBe(true)
    expect((await readNightsState(store)).nights).toEqual({ ETH: MONDAY })
    expect(
      (await readNights(store, "ETH"))?.nights.map(({ ts }) => ts)
    ).toEqual([first, FRIDAY, SATURDAY, SUNDAY, MONDAY])

    const problemsAt = async (now: number): Promise<string> =>
      (
        await jobsHealth({
          store,
          now,
          viewer: { userId: "owner", role: "owner" },
          hasDatabase: true,
        })
      ).problems.join("\n")
    const old = "The nightly numbers of Ethereum are old."
    expect(await problemsAt(MONDAY + 20 * HOUR)).not.toContain(old)
    expect(await problemsAt(MONDAY + 28 * HOUR)).toContain(old)
  })
})

describe("a night that rests on days with a hole", () => {
  const learned = async (coin: Coin): Promise<number> => {
    const store = blobLike()
    /** Every day the chart lacks the quarter hour from 11 AM on. */
    const isThere = (ts: number): boolean => {
      const minute = ((ts % DAY) / MINUTE + 1_439) % 1_440
      return isOpen(ts) && (minute < 960 || minute >= 975)
    }
    for (let i = 0; i < DAYS_BEHIND_A_NIGHT; i++)
      await saveIndexDay(
        store,
        "ETH",
        closingDay(FRIDAY - i * DAY, false, isThere)
      )
    const [night] = await nightsFrom(store, coin, FRIDAY, FRIDAY)
    return (night?.hours[16] ?? 0) / (night?.hours[17] ?? 0)
  }

  it("takes a minute that nobody knows for no quiet one, where no exchange stands in for it", async () => {
    expect(await learned(ETHER)).toBeCloseTo(1, 1)
    // An exchange was asked about the hole, and it says that nothing moved.
    expect(await learned({ ...ETHER, pair: "ETH" })).toBeCloseTo(0.75, 1)
  })
})

describe("markets that are read from Kalshi", () => {
  /** 9:30 AM in New York, the first minute since Friday evening. */
  const morning = SUNDAY + 14.5 * HOUR
  const ether15 = upDownOf("KXETH15M") ?? BITCOIN_15M
  const spec: MarketSpec = {
    ...windowSpec(morning, { status: "settled", result: "yes" }, ether15),
    floorStrike: 3_000,
  }

  it("have both kinds of odds in the first contract of a Monday, resting on the evening of the Friday", async () => {
    const flat = (value: number) => ({
      open: value,
      high: value,
      low: value,
      close: value,
    })
    const load = createBarsLoader(
      {
        ...charts(morning + 6 * HOUR).rest,
        cutoff: () => Promise.resolve({ marketsTs: 0, tradesTs: 0 }),
        markets: () =>
          Promise.resolve([
            {
              spec,
              quote: {
                ticker: spec.ticker,
                ts: spec.closeTs,
                bid: null,
                bidQty: 0,
                ask: null,
                askQty: 0,
                last: null,
              },
              volume: 1_000,
              openInterest: 0,
            },
          ]),
        candles: () =>
          Promise.resolve(
            new Map([
              [
                spec.ticker,
                Array.from({ length: 15 }, (_, i) => ({
                  endTs: morning + (i + 1) * MINUTE,
                  bid: flat(4_900),
                  ask: flat(5_100),
                  price: flat(5_000),
                  qty: 500,
                })),
              ],
            ])
          ),
      },
      () => Promise.resolve([nightOf(SUNDAY, 1, "ETH")])
    )
    const [first] = await load({
      series: "KXETH15M",
      from: spec.closeTs,
      to: spec.closeTs,
    })
    for (const said of [first, first?.nightly]) {
      expect(said?.expectedMove).toBeGreaterThan(0)
      // The last bar ends with the contract, so nobody asks for its odds.
      expect(said?.odds.indexOf(0)).toBe(14)
      // The quarter hour before it was closed, although the chart shows it.
      expect(said?.lastWindowSd).toBeNull()
    }
  })
})

describe("the odds of the nightly numbers in saved days", () => {
  it.each([
    ["has nothing", false],
    ["goes on", true],
  ])(
    "are there for every window of a day that rests on closed nights and a weekend, whose chart %s at night",
    async (_, repeats) => {
      const store = blobLike()
      const now = FRIDAY + 12 * HOUR
      const past = fakePast({ since: FRIDAY - DAY })
      // Kalshi has the windows of trading hours only.
      const load: BarsLoader = async (request) =>
        (await past.load(request)).filter(({ openTs, closeTs }) =>
          tradesThrough(CLOSES_AT_NIGHT, openTs, closeTs)
        )
      const history = (at: number) =>
        runHistory({
          store,
          load,
          clock: { ...systemClock, now: () => at },
          deadline: at + 800_000,
        })
      await history(now)
      for (let to = FRIDAY - 12 * DAY; to <= FRIDAY; to += DAY)
        await saveIndexDay(store, "ETH", closingDay(to, repeats))
      const midnights = Array.from({ length: 13 }, (_, i) => FRIDAY - i * DAY)
      await addNights(
        store,
        "ETH",
        midnights.toReversed().map((ts) => nightOf(ts, 1, "ETH"))
      )
      await rememberNights(store, { nights: { ETH: FRIDAY } })
      const { did } = await history(now + MINUTE)
      expect(did.problem).toBeNull()
      expect(did.nightly["eth-15m"]).toBe(1)

      const manifest = await loadDataset(store, "eth-15m")
      // It ends with the last contract of the day.
      const evening = FRIDAY - 3 * HOUR
      const shard = manifest?.shards.find(({ to }) => to === evening)
      if (!manifest || !shard) throw new Error("The day was not saved.")
      const markets = unpackBars(
        (await readShard(store, manifest, shard)) ?? new Uint8Array()
      )
      // From 9:30 AM to 4 PM.
      expect(markets).toHaveLength(26)
      // The last bar ends with the contract, so nobody asks for its odds.
      for (const { nightly } of markets)
        expect(nightly?.odds.indexOf(0)).toBe(14)
      // That of the first contract too rests on the evening before, and no minute of the night makes it small.
      for (const { nightly } of markets)
        expect(nightly?.expectedMove).toBeGreaterThan(0.001)
      expect(markets[0]?.nightly?.lastWindowSd).toBeNull()
    }
  )
})
