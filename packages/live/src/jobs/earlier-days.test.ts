import { learnFrom } from "@ktrader/core/learning/trust"
import { DAYS_BEHIND_A_NIGHT, learnNights } from "@ktrader/core/pricing/nightly"
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import {
  loadEarlierDataset,
  memoryStore,
  publishDataset,
  saveShard,
} from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import type { Coin, UpDownSeries } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { MarketRow } from "@ktrader/kalshi/rest"
import { parseMarket } from "@ktrader/kalshi/tickers"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { BarsRequest, BarsRest } from "../bars"
import { systemClock } from "../clock"
import { readEarlierDays, rememberEarlierDays } from "../earlier-days"
import { listIndexDays, minutesOf } from "../index-days"
import { withNightlyOdds } from "../nightly-odds"
import { fakeCharts } from "../testing/fake-charts"
import { windowAt } from "../testing/fake-past"
import { indexDayOf } from "../testing/nights"
import { windowSpec } from "../testing/specs"
import { beginNightlyTrust, readTrust } from "../trust"
import {
  EARLIER_SERIES,
  learnEarlierDays,
  openEarlierBars,
} from "./earlier-days"
import type { EarlierDaysRequest } from "./earlier-days"
import { KALSHI_LEASE, takeLease, waitForLease } from "./lease"
import { NIGHTLY_COINS } from "./nights"
import type { NightsDid } from "./nights"
import type { JobReport } from "./report"
import { sleep } from "./report"
import { blobLike, finish } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const WINDOW = 15 * MINUTE
const DAY = 24 * 60 * MINUTE
/** A Wednesday, two minutes after midnight. */
const NOW = Date.UTC(2027, 2, 10) + 2 * MINUTE
/** The app knows the days from here on by itself. */
const FIRST = Date.UTC(2027, 1, 8)
const LAST = Date.UTC(2027, 2, 9)
const BITCOIN = BITCOIN_15M.series

const seriesOf = (series: string): UpDownSeries => {
  const one = upDownOf(series)
  if (!one) throw new Error(`no such series: ${series}`)
  return one
}

/** The windows that closed in whole days, on the odds of the nightly numbers. */
const windows = (from: number, to: number, isInPlace = false) =>
  Array.from({ length: (to - from) / WINDOW }, (_, i) => {
    const closeTs = from + (i + 1) * WINDOW
    return isInPlace ? windowAt(closeTs, 0.7) : windowAt(closeTs, 0.5, 0.7)
  })

/** A store in which the trust of each series has begun, at its first day. */
async function begun(
  first: Readonly<Record<string, number>> = { [BITCOIN]: FIRST }
): Promise<DocumentStore> {
  const store = blobLike()
  for (const [series, from] of Object.entries(first))
    await beginNightlyTrust(
      store,
      series,
      (async function* () {
        yield await Promise.resolve({
          bars: windows(from, LAST),
          through: LAST,
        })
      })(),
      LAST
    )
  return store
}

interface PastOptions {
  /** The first midnight with markets, for every series. */
  begins?: number
  /** Days without any, by their first midnight. */
  gaps?: readonly number[]
  /** Called before every answer. What it throws is the answer. */
  onIndex?: (to: number, isPatient: boolean) => void
  onMarkets?: (request: BarsRequest) => void
}

/** Kalshi's archive and its charts, as slow as they are at the pace of the jobs. */
function past({ begins = 0, gaps = [], onIndex, onMarkets }: PastOptions = {}) {
  const asked = {
    index: [] as { coin: string; to: number }[],
    days: [] as { series: string; from: number }[],
    nights: [] as (readonly ModelNight[])[],
  }
  const openIndex: EarlierDaysRequest["openIndex"] =
    ({ id }: Coin) =>
    async (to, _now, isPatient) => {
      asked.index.push({ coin: id, to })
      await sleep(systemClock, 4 * SECOND)
      onIndex?.(to, isPatient)
      return indexDayOf(to)
    }
  const openBars: EarlierDaysRequest["openBars"] =
    (nightsOf) => async (request, signal) => {
      const { series, from, to } = request
      const midnight = from - MINUTE
      asked.days.push({ series, from: midnight })
      const isEmpty = midnight < begins || gaps.includes(midnight)
      await sleep(systemClock, (isEmpty ? 30 : 265) * SECOND)
      if (signal?.aborted) throw new Error("It took too long.")
      onMarkets?.(request)
      asked.nights.push((await nightsOf("", to)) ?? [])
      return isEmpty ? [] : windows(midnight, to)
    }
  return { openIndex, openBars, asked }
}

const nightsReport = (left: string | null = null): JobReport<NightsDid> => ({
  job: "nights",
  startedTs: Date.now(),
  tookMs: 0,
  missing: [],
  did: { state: "up_to_date", days: {}, nights: {}, problem: null },
  left,
})

const start = (
  store: DocumentStore,
  { openIndex, openBars }: Pick<EarlierDaysRequest, "openIndex" | "openBars">,
  series: readonly UpDownSeries[] = [BITCOIN_15M],
  seconds = 800
) =>
  learnEarlierDays(
    {
      store,
      clock: systemClock,
      deadline: Date.now() + seconds * SECOND,
      openIndex,
      openBars,
      series,
    },
    nightsReport()
  )
/** One run, and then the time until the next one. */
async function run(...call: Parameters<typeof start>) {
  const [, , , seconds = 800] = call
  const report = await finish(start(...call), seconds)
  vi.setSystemTime(Date.now() + 15 * MINUTE - report.tookMs)
  return report
}

/** Without the last digits: the same numbers were added up in another order. */
const rounded = (learned: unknown): unknown =>
  JSON.parse(
    JSON.stringify(learned, (_, value: unknown) =>
      typeof value === "number" ? Number(value.toPrecision(9)) : value
    )
  )
const known = async (store: DocumentStore, series = BITCOIN) =>
  rounded((await readTrust(store, series, "nightly"))?.learned)
/** What is known when all windows of these days were learned from in a row. */
const inARow = (from: number, gaps: readonly number[] = []) =>
  rounded(
    learnFrom(
      null,
      windows(from, LAST, true).filter(
        ({ openTs }) => !gaps.includes(Math.floor(openTs / DAY) * DAY)
      )
    ).learned
  )

beforeEach(() => void vi.useFakeTimers({ now: NOW }))
afterEach(() => void vi.useRealTimers())

describe("learnEarlierDays", () => {
  it("goes back from the first day that the trust knows, the newest first, and goes on where it stopped", async () => {
    const store = await begun()
    const { asked, ...kalshi } = past()
    // The first run reads the index behind the nights first. That leaves time for one day.
    const reports = [
      await run(store, kalshi),
      await run(store, kalshi),
      await run(store, kalshi),
    ]
    const did = reports.map((report) => report.did.earlier)
    expect(did).toEqual([{ [BITCOIN]: 1 }, { [BITCOIN]: 2 }, { [BITCOIN]: 2 }])
    expect(asked.days).toEqual(
      [1, 2, 3, 4, 5].map((day) => ({
        series: BITCOIN,
        from: FIRST - day * DAY,
      }))
    )
    // The nights of a day rest on 78 days of the index, and those of the day before on one more.
    const read = asked.index.map(({ to }) => to)
    expect(new Set(read).size).toBe(read.length)
    expect(read).toHaveLength(DAYS_BEHIND_A_NIGHT + 1 + 4)
    expect(Math.max(...read)).toBe(FIRST - DAY)

    expect(await known(store)).toEqual(inARow(FIRST - 5 * DAY))
    expect(reports.at(-1)).toMatchObject({
      job: "nights",
      did: { state: "up_to_date", problem: null },
      left: "There are earlier days left to learn from. The next run carries on.",
    })
    expect(reports.at(-1)?.tookMs).toBeGreaterThan(500 * SECOND)
  })

  it("gives the markets of a day the nights that were known then", async () => {
    const store = await begun()
    const { asked, ...kalshi } = past()
    await run(store, kalshi)
    const model = modelOf("BTC")
    const from = FIRST - DAY
    // The first window opens at midnight sharp, when the night before still held.
    const oldest = from - (DAYS_BEHIND_A_NIGHT + 1) * DAY
    const moved: number[] = []
    for (let to = oldest + DAY; to <= from; to += DAY)
      moved.push(...indexDayOf(to).moved)
    expect(asked.nights).toEqual([
      model &&
        learnNights(model, { from: oldest + MINUTE, moved }, from - DAY, from),
    ])
    expect(asked.nights[0]?.map(({ ts }) => ts)).toEqual([from - DAY, from])
    // Nothing of the index after the day began was even read for them.
    expect(Math.max(...asked.index.map(({ to }) => to))).toBe(from)

    // They cover the day from its first open to its last close.
    const bars = windows(from, FIRST, true)
    const minutes = minutesOf(
      [FIRST - 2 * DAY, from, FIRST].map((to) => indexDayOf(to))
    )
    const priced = withNightlyOdds(
      bars,
      minutes,
      asked.nights[0] ?? [],
      "always"
    )
    expect(priced).toHaveLength(96)
    for (const { nightly } of priced)
      expect(Array.from(nightly?.odds ?? []).slice(0, 14)).not.toContain(0)
    expect(priced.every(({ nightly }) => nightly)).toBe(true)
  })

  it("never touches what the rules with the usual numbers go by", async () => {
    const store = await begun()
    await store.write(`trust/${BITCOIN}.json`, "as it was")
    await run(store, past())
    const names = async (prefix: string): Promise<string[]> =>
      (await store.list(prefix, null)).documents.map(({ name }) => name).sort()
    expect(await names("trust/")).toEqual([
      `trust/${BITCOIN}.json`,
      `trust/nightly/${BITCOIN}.json`,
      `trust/nightly/earlier/${BITCOIN}.json`,
    ])
    const usual = (await store.read(`trust/${BITCOIN}.json`))?.body
    expect(new TextDecoder().decode(usual)).toBe("as it was")
    // Nor the nights that a bot reads.
    expect(await names("model/")).toEqual([])
    expect(await names("jobs/")).toEqual([
      "jobs/earlier-days.json",
      "jobs/leases/kalshi.json",
    ])
  })

  it("keeps the markets of each day for backtests, and learns the same when it cannot", async () => {
    const learned = []
    for (const canKeep of [true, false]) {
      const store = await begun()
      const shard = await saveShard(
        store,
        "btc-15m",
        windows(FIRST, FIRST + DAY)
      )
      await publishDataset(
        store,
        {
          id: "btc-15m",
          title: "Bitcoin, 15 minutes",
          kind: "updown",
          stepMs: MINUTE,
          lockedFrom: LAST,
          source: "Made up for a test.",
        },
        [shard]
      )
      if (!canKeep) await store.write("datasets/earlier/btc-15m.json", "{}")
      const { did } = await run(store, past())
      expect(did.earlier).toEqual({ [BITCOIN]: 1 })
      learned.push(await known(store))
      const earlier = await loadEarlierDataset(store, "btc-15m")
      expect(
        earlier?.shards.map(({ from, markets }) => [from, markets])
      ).toEqual(canKeep ? [[FIRST - DAY, 96]] : undefined)
      if (canKeep) expect(did.problem).toBeNull()
      else expect(did.problem).toContain("cannot be read")
      expect((await readEarlierDays(store))[BITCOIN]).toMatchObject({
        from: FIRST - DAY,
        failures: 0,
      })
    }
    expect(learned[1]).toEqual(learned[0])
  })

  it("stops for good at the first day of the series, and gets past a gap", async () => {
    const store = await begun()
    const gap = FIRST - 2 * DAY
    const { asked, ...kalshi } = past({ begins: FIRST - 4 * DAY, gaps: [gap] })
    let report = await run(store, kalshi)
    for (let runs = 1; report.left !== null && runs < 20; runs++)
      report = await run(store, kalshi)
    // Four days with the gap in them, and a week in which nothing traded yet.
    expect(asked.days).toHaveLength(4 + 7)
    expect(report).toMatchObject({ left: null, did: { problem: null } })
    expect(await known(store)).toEqual(inARow(FIRST - 4 * DAY, [gap]))

    asked.days.length = 0
    asked.index.length = 0
    const later = await run(store, kalshi)
    expect(later).toMatchObject({ left: null, tookMs: 0, did: { earlier: {} } })
    expect(asked).toMatchObject({ days: [], index: [] })
  })

  it("takes Bitcoin's newest days first, and then the newest of any coin", async () => {
    const coins = [BITCOIN, "KXETH15M", "KXSOL15M"].map(seriesOf)
    const store = await begun({
      [BITCOIN]: FIRST,
      KXETH15M: FIRST - DAY,
      KXSOL15M: FIRST,
    })
    // Two of its days are left until the other coins' first ones are worth more.
    const from = FIRST - 119 * DAY
    await rememberEarlierDays(store, BITCOIN, { from, empty: 0, failures: 0 })
    const { asked, ...kalshi } = past()
    while (asked.days.length < 7) await run(store, kalshi, coins)
    const days = asked.days.map(
      ({ series, from }) => `${series} ${(FIRST - from) / DAY}`
    )
    expect(days.slice(0, 7)).toEqual([
      `${BITCOIN} 120`,
      `${BITCOIN} 121`,
      "KXSOL15M 1",
      `${BITCOIN} 122`,
      "KXETH15M 2",
      "KXSOL15M 2",
      `${BITCOIN} 123`,
    ])
    expect(await known(store, "KXSOL15M")).toEqual(inARow(FIRST - 2 * DAY))
  })

  it("goes on before the days that somebody left, also when it has begun by then", async () => {
    const left = FIRST - 30 * DAY
    const { learned } = learnFrom(null, windows(left, FIRST, true))
    for (const seconds of [0, 600]) {
      const store = await begun()
      const { asked, ...kalshi } = past()
      // With ten minutes it reads some of the index and none of the markets.
      if (seconds > 0) await run(store, kalshi, [BITCOIN_15M], seconds)
      expect(asked.days).toEqual([])
      await store.write(
        `trust/nightly/earlier/${BITCOIN}.json`,
        JSON.stringify(learned)
      )
      await run(store, kalshi)
      expect(asked.days).toEqual([{ series: BITCOIN, from: left - DAY }])
      expect(await known(store)).toEqual(inARow(left - DAY))
    }
  })

  it("reads no day again that is in the trust, also when a run stopped before its note", async () => {
    const store = await begun()
    const { asked, ...kalshi } = past()
    await run(store, kalshi)
    const reached = { from: FIRST, empty: 0, failures: 0 }
    await rememberEarlierDays(store, BITCOIN, reached)
    await run(store, kalshi)
    expect(asked.days.map(({ from }) => (FIRST - from) / DAY)).toEqual([
      1, 2, 3,
    ])
    expect(await known(store)).toEqual(inARow(FIRST - 3 * DAY))
  })

  it("waits for a trust to begin, and asks for nothing until then", async () => {
    const store = blobLike()
    const { asked, ...kalshi } = past()
    const report = await run(store, kalshi)
    expect(report).toMatchObject({
      left: null,
      tookMs: 0,
      did: { earlier: {} },
    })
    expect(asked).toMatchObject({ days: [], index: [] })
    expect(await readEarlierDays(store)).toEqual({})
  })

  it("begins no day that it cannot finish", async () => {
    const store = await begun()
    const { asked, ...kalshi } = past()
    const report = await run(store, kalshi, [BITCOIN_15M], 370)
    expect(asked).toMatchObject({ days: [], index: [] })
    expect(report.left).toContain("The next run carries on.")
    // The index behind the nights takes most of this run. The days that were read stay.
    await run(store, kalshi, [BITCOIN_15M], 600)
    expect(asked.days).toEqual([])
    expect(asked.index).toHaveLength(DAYS_BEHIND_A_NIGHT + 1)
    await run(store, kalshi, [BITCOIN_15M], 600)
    expect(asked.days).toEqual([{ series: BITCOIN, from: FIRST - DAY }])
    expect(asked.index).toHaveLength(DAYS_BEHIND_A_NIGHT + 1)
  })

  it("leaves Kalshi to whoever reads there or waits for it", async () => {
    const store = await begun()
    const { asked, ...kalshi } = past()
    const other = await takeLease(store, KALSHI_LEASE, NOW, NOW + 10 * MINUTE)
    const busy = await run(store, kalshi)
    expect(asked).toMatchObject({ days: [], index: [] })
    expect(busy).toMatchObject({
      did: { earlier: {}, problem: null },
      left: "There are earlier days left to learn from. The next run carries on.",
    })
    await other?.release()

    // The history job comes while a day is read. It gets its turn before the next one.
    const events: string[] = []
    const second = past({ onMarkets: () => void events.push("a day") })
    const job = start(store, second, [BITCOIN_15M], 1_200)
    const history = async (): Promise<void> => {
      await sleep(systemClock, 5 * MINUTE)
      const until = Date.now() + 10 * MINUTE
      const clock = systemClock
      const lease = await waitForLease({
        store,
        job: KALSHI_LEASE,
        clock,
        until,
      })
      events.push("the history job")
      await sleep(systemClock, MINUTE)
      await lease?.release()
    }
    await finish(Promise.all([job, history()]), 1_200)
    expect(events).toEqual(["a day", "the history job", "a day"])
  })

  it("lets learning in between two days", async () => {
    const store = await begun()
    const free: number[] = []
    const { asked, ...kalshi } = past()
    const job = start(store, kalshi, [BITCOIN_15M], 1_200)
    let isOver = false
    const learning = async (): Promise<void> => {
      while (!isOver) {
        await sleep(systemClock, MINUTE)
        const now = Date.now()
        const lease = await takeLease(store, KALSHI_LEASE, now, now + MINUTE)
        if (lease) free.push(now)
        await lease?.release()
      }
    }
    await finish(
      Promise.all([job.then(() => void (isOver = true)), learning()]),
      1_300
    )
    expect(asked.days.length).toBeGreaterThan(1)
    expect(free.length).toBeGreaterThanOrEqual(asked.days.length - 1)
  })

  it("tries a day again that failed, and goes on with the other coins until then", async () => {
    const store = await begun({ [BITCOIN]: FIRST, KXETH15M: FIRST })
    let isDown = true
    const { asked, ...kalshi } = past({
      onMarkets: ({ series }) => {
        if (isDown && series === BITCOIN)
          throw new Error("Kalshi did not answer.")
      },
    })
    const coins = [BITCOIN, "KXETH15M"].map(seriesOf)
    const report = await run(store, kalshi, coins, 1_500)
    expect(report.did).toMatchObject({
      earlier: { KXETH15M: 1 },
      problem: `${BITCOIN}: Kalshi did not answer.`,
    })
    // The nights went well, and they are what the job is there for.
    expect(report.failed).toBeUndefined()
    expect(report.left).toContain("The next run carries on.")
    expect(await known(store)).toEqual(inARow(FIRST))
    expect((await readEarlierDays(store))[BITCOIN]).toEqual({
      from: FIRST,
      empty: 0,
      failures: 1,
    })

    isDown = false
    asked.days.length = 0
    await run(store, kalshi, coins)
    expect(asked.days[0]).toEqual({ series: BITCOIN, from: FIRST - DAY })
    expect(await known(store)).not.toEqual(inARow(FIRST))
    expect((await readEarlierDays(store))[BITCOIN]?.failures).toBe(0)
  })

  it("leaves a day out that has failed for six hours, and never takes that for the first of the series", async () => {
    const store = await begun()
    const broken = FIRST - DAY
    const { asked, ...kalshi } = past({
      onMarkets: ({ from }) => {
        if (from - MINUTE === broken) throw new Error("Kalshi sent nonsense.")
      },
    })
    const tries = 25
    for (let runs = 0; runs < tries; runs++) await run(store, kalshi)
    expect(asked.days).toHaveLength(tries)
    expect((await readEarlierDays(store))[BITCOIN]).toEqual({
      from: broken,
      empty: 0,
      failures: 0,
    })
    await run(store, kalshi)
    expect(asked.days.at(-1)).toEqual({
      series: BITCOIN,
      from: broken - 2 * DAY,
    })
    expect(await known(store)).toEqual(inARow(broken - 2 * DAY, [broken]))
  }, 60_000)

  it("goes on without a source of the index that has failed for six hours", async () => {
    const store = await begun()
    const patience: boolean[] = []
    const { asked, ...kalshi } = past({
      onIndex: (to, isPatient) => {
        if (to !== FIRST - 3 * DAY) return
        patience.push(isPatient)
        if (isPatient) throw new Error("Bitstamp did not answer.")
      },
    })
    for (let runs = 0; runs < 25; runs++) await run(store, kalshi)
    expect(patience).toHaveLength(25)
    expect(patience.lastIndexOf(true)).toBe(23)
    expect(asked.days[0]).toEqual({ series: BITCOIN, from: FIRST - DAY })
  }, 60_000)

  it("says what went wrong in the store, and keeps the report of the nights", async () => {
    const store = await begun()
    const { openIndex, openBars } = past()
    vi.spyOn(store, "list").mockRejectedValue(new Error("No storage."))
    const report = await finish(
      learnEarlierDays(
        {
          store,
          clock: systemClock,
          deadline: NOW + 800 * SECOND,
          openIndex,
          openBars,
          series: [BITCOIN_15M],
        },
        nightsReport("There are nights left to learn. The next run carries on.")
      )
    )
    expect(report.did.problem).toBe("No storage.")
    expect(report.left).toBe(
      "There are nights left to learn. The next run carries on."
    )
  })

  it("does nothing without file storage", async () => {
    const { asked, ...kalshi } = past()
    const report = await run(memoryStore(), kalshi)
    expect(report.did.earlier).toEqual({})
    expect(asked).toMatchObject({ days: [], index: [] })
  })

  it("covers the up-or-down contracts of every coin that has nights, Bitcoin's first", () => {
    expect(EARLIER_SERIES[0]).toBe(BITCOIN_15M)
    expect(new Set(EARLIER_SERIES.map(({ coin }) => coin))).toEqual(
      new Set(NIGHTLY_COINS)
    )
  })

  it("leaves the days of the index that it rests on to the nights job to keep", async () => {
    const store = await begun()
    const { openIndex, openBars } = past()
    await run(store, { openIndex, openBars }, [BITCOIN_15M], 600)
    expect((await readEarlierDays(store))[BITCOIN]?.from).toBe(FIRST)
    expect(await listIndexDays(store, "BTC")).toHaveLength(
      DAYS_BEHIND_A_NIGHT + 1
    )
  })
})

describe("openEarlierBars", () => {
  const to = FIRST
  const request = { series: BITCOIN, from: to - DAY + MINUTE, to }
  /** Kalshi's archive without a single market. `status` is its answer to every question about a chart. */
  const restWith = (status: number): BarsRest => ({
    markets: () => Promise.resolve([]),
    candles: () => Promise.resolve(new Map()),
    cutoff: () => Promise.resolve({ marketsTs: NOW, tradesTs: NOW }),
    read: () => Promise.reject(new KalshiError("No.", status, null)),
  })
  const nightsOf = () => Promise.resolve([])
  const flat = (value: number) => ({
    open: value,
    high: value,
    low: value,
    close: value,
  })

  it("takes a chart that Kalshi never had for a hole, and one that did not load for a failure", async () => {
    expect(await openEarlierBars(restWith(404))(nightsOf)(request)).toEqual([])
    await expect(
      openEarlierBars(restWith(500))(nightsOf)(request)
    ).rejects.toThrow("Kalshi's chart of the Bitcoin index did not load.")
  })

  it("leaves out a market whose prices the archive does not have, and keeps the others", async () => {
    const gone = windowSpec(to - 2 * WINDOW).ticker
    const asked: string[][] = []
    const rest: BarsRest = {
      ...restWith(404),
      read: fakeCharts(
        to,
        (ts) => 50_000 + 40 * Math.sin(ts / 2.3e6),
        () => false
      ).read,
      markets: ({ tickers = [] }) =>
        Promise.resolve(
          tickers.map((ticker): MarketRow => {
            const openTs = (parseMarket(ticker)?.closeTs ?? 0) - WINDOW
            const strike = { floorStrike: 50_000 } as const
            const ended = { status: "settled", result: "yes" } as const
            return {
              spec: { ...windowSpec(openTs), ...strike, ...ended },
              quote: {
                ticker,
                ts: to,
                bid: null,
                bidQty: 0,
                ask: null,
                askQty: 0,
                last: null,
              },
              volume: 1_000,
              openInterest: 0,
            }
          })
        ),
      candles: (tickers) => {
        asked.push([...tickers])
        if (tickers.includes(gone))
          return Promise.reject(new KalshiError("No.", 404, "not_found"))
        const prices = {
          bid: flat(4_900),
          ask: flat(5_100),
          price: flat(5_000),
        }
        return Promise.resolve(
          new Map(
            tickers.map((ticker) => {
              const endTs = (parseMarket(ticker)?.closeTs ?? 0) - 10 * MINUTE
              return [ticker, [{ endTs, ...prices, qty: 500 }]]
            })
          )
        )
      },
    }
    const bars = await openEarlierBars(rest)(nightsOf)(request)
    const tickers = bars.map(({ ticker }) => ticker)
    expect(tickers).toHaveLength(95)
    expect(tickers).not.toContain(gone)
    // One request for each market, as the archive wants it.
    expect(asked.map(({ length }) => length)).toEqual(Array(96).fill(1))
  })
})
