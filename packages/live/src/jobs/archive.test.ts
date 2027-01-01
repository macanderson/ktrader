import type { MarketSpec } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import type { Candle } from "@ktrader/kalshi/normalize"
import { COINS, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import type { MarketFilter, MarketRow } from "@ktrader/kalshi/rest"
import { windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Clock } from "../clock"
import { systemClock } from "../clock"
import {
  ARCHIVE_SERIES,
  readArchiveDay,
  readArchiveState,
  runArchive,
} from "./archive"
import type { ArchiveRest } from "./archive"
import { KALSHI_LEASE, takeLease } from "./lease"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const utc = (month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(2026, month - 1, day, hour, minute)
/** A Friday at noon. */
const NOW = utc(11, 20, 12)
const SERIES = ["KXBTC15M", "KXBTCD", "KXNOPE15M"]

function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return {
    ...systemClock,
    now: () => now,
    pass(ms) {
      now += ms
    },
  }
}

const row = (spec: MarketSpec): MarketRow => ({
  spec: { ...spec, status: "settled", result: "yes", settledAt: 60_010 },
  quote: {
    ticker: spec.ticker,
    ts: spec.closeTs,
    bid: null,
    bidQty: 0,
    ask: null,
    askQty: 0,
    last: 9_900,
  },
  volume: 1_200,
  openInterest: 300,
})

/** Three levels for every hour, and two contracts that trade for a week and close at 22:00. */
function levelsOn(dayEnd: number): MarketSpec[] {
  const level = (closeTs: number, openTs: number, strike: number) =>
    windowSpec(openTs, {
      ticker: `KXBTCD-${closeTs / HOUR}-T${strike}`,
      eventTicker: `KXBTCD-${closeTs / HOUR}`,
      seriesTicker: "KXBTCD",
      kind: "above",
      closeTs,
      floorStrike: strike,
    })
  const hours = Array.from(
    { length: 24 },
    (_, i) => dayEnd - 23 * HOUR + i * HOUR
  )
  return [
    ...hours.flatMap((closeTs) =>
      [59_999.99, 60_099.99, 60_199.99].map((strike) =>
        level(closeTs, closeTs - 2 * HOUR, strike)
      )
    ),
    ...[58_999.99, 61_999.99].map((strike) =>
      level(dayEnd - 2 * HOUR, dayEnd - 7 * DAY, strike)
    ),
  ]
}

/** Kalshi with the same markets every day, and a candle for every minute it is asked about. */
function fakeArchive(cutoffTs: number, onRead: () => void = () => undefined) {
  const asked = {
    markets: [] as MarketFilter[],
    candles: [] as { tickers: number; minutes: number }[],
    cutoff: 0,
  }
  let failure: Error | null = null
  const rest: ArchiveRest = {
    cutoff() {
      asked.cutoff += 1
      return Promise.resolve({ marketsTs: cutoffTs, tradesTs: cutoffTs })
    },
    markets(filter) {
      asked.markets.push(filter)
      onRead()
      if (failure) return Promise.reject(failure)
      const { seriesTicker, closesFrom = 0, closesTo = 0 } = filter
      const dayEnd = Math.ceil(closesTo / DAY) * DAY
      const windows = (): MarketSpec[] =>
        Array.from({ length: 96 }, (_, i) =>
          windowSpec(dayEnd - DAY + i * 15 * MINUTE)
        )
      const specs =
        seriesTicker === "KXBTC15M"
          ? windows()
          : seriesTicker === "KXBTCD"
            ? levelsOn(dayEnd)
            : []
      return Promise.resolve(
        specs
          .filter(({ closeTs }) => closeTs >= closesFrom && closeTs <= closesTo)
          .map(row)
      )
    },
    candles(tickers, { fromTs, toTs }) {
      const first = Math.ceil(fromTs / MINUTE) * MINUTE
      const count = Math.floor((toTs - first) / MINUTE) + 1
      asked.candles.push({ tickers: tickers.length, minutes: count })
      const candles: Candle[] = Array.from({ length: count }, (_, i) => {
        const endTs = first + i * MINUTE
        // A trade in every even minute.
        const traded = (endTs / MINUTE) % 2 === 0
        return {
          endTs,
          bid: { open: 4_800, high: 4_950, low: 4_800, close: 4_900 },
          ask: { open: 5_200, high: 5_200, low: 5_050, close: 5_100 },
          price: traded
            ? { open: 5_000, high: 5_100, low: 4_900, close: 5_050 }
            : null,
          qty: traded ? 700 : 0,
        }
      })
      return Promise.resolve(
        new Map(tickers.map((ticker) => [ticker, candles]))
      )
    },
  }
  return {
    rest,
    asked,
    fail(error: Error | null) {
      failure = error
    },
  }
}

afterEach(() => void vi.useRealTimers())

const run = (
  store: DocumentStore,
  rest: ArchiveRest,
  clock: Clock,
  seconds = 800,
  series: readonly string[] = SERIES
) =>
  runArchive({
    store,
    rest,
    clock,
    series,
    deadline: clock.now() + seconds * SECOND,
  })

describe("runArchive", () => {
  it("saves every finished day of every series, the oldest day first", async () => {
    const store = blobLike()
    // Kalshi's quick endpoints have the last three and a half days.
    const { rest, asked } = fakeArchive(NOW - 3 * DAY - 12 * HOUR)
    const report = await run(store, rest, clockAt(NOW))

    expect(report).toMatchObject({
      job: "archive",
      missing: [],
      left: null,
      did: {
        state: "up_to_date",
        days: { KXBTC15M: 2, KXBTCD: 2, KXNOPE15M: 2 },
        markets: 2 * (96 + 74),
        empty: ["KXNOPE15M"],
        problem: null,
      },
    })
    expect(asked.cutoff).toBe(1)
    expect(
      asked.markets.map(({ seriesTicker, closesTo }) => [
        seriesTicker,
        closesTo,
      ])
    ).toEqual(
      [18, 19].flatMap((day) => [
        ["KXBTC15M", utc(11, day + 1)],
        // Price levels are far more markets. They come in parts of three hours.
        ...[3, 6, 9, 12, 15, 18, 21, 24].map((hour) => [
          "KXBTCD",
          utc(11, day, hour),
        ]),
        ["KXNOPE15M", utc(11, day + 1)],
      ])
    )
    expect(asked.markets[0]?.closesFrom).toBe(utc(11, 18) + 1)
    // Never more than Kalshi answers at once.
    for (const { tickers, minutes } of asked.candles) {
      expect(tickers).toBeLessThanOrEqual(100)
      expect(tickers * (minutes + 1)).toBeLessThanOrEqual(10_000)
    }
    // Nothing is left of the parts once their day is saved.
    expect((await store.list("jobs/parts/")).documents).toEqual([])
    // 96 windows fit into four questions, not 96.
    expect(asked.candles.length).toBeLessThan(2 * (4 + 24 + 3))

    expect(await readArchiveState(store)).toEqual({
      through: {
        KXBTC15M: utc(11, 20),
        KXBTCD: utc(11, 20),
        KXNOPE15M: utc(11, 20),
      },
      days: { KXBTC15M: 2, KXBTCD: 2, KXNOPE15M: 0 },
      cleanedTs: NOW,
    })
    expect(
      (await store.list("archive/")).documents.map(({ name }) => name)
    ).toEqual([
      "archive/KXBTC15M/2026-11-18.json.gz",
      "archive/KXBTC15M/2026-11-19.json.gz",
      "archive/KXBTCD/2026-11-18.json.gz",
      "archive/KXBTCD/2026-11-19.json.gz",
    ])
  })

  it("keeps each market's own minutes, its result and what it settled on", async () => {
    const store = blobLike()
    const { rest } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    await run(store, rest, clockAt(NOW))

    const windows = await readArchiveDay(
      store,
      "KXBTC15M",
      "2026-11-19",
      NOW,
      "person"
    )
    expect(windows).toMatchObject({
      series: "KXBTC15M",
      day: "2026-11-19",
      savedTs: NOW,
    })
    expect(windows?.markets).toHaveLength(96)
    const [first] = windows?.markets ?? []
    expect(first).toMatchObject({
      kind: "updown",
      openTs: utc(11, 19),
      closeTs: utc(11, 19, 0, 15),
      floorStrike: 60_000,
      result: "yes",
      settledAt: 60_010,
      volume: 12,
      openInterest: 3,
    })
    expect(first?.minutes).toHaveLength(15)
    // A minute without a trade has prices and no trades.
    expect(first?.minutes.slice(0, 2)).toEqual([
      [utc(11, 19, 0, 1), 4_900, 5_100, null, null, null, 0],
      [utc(11, 19, 0, 2), 4_900, 5_100, 4_900, 5_100, 5_050, 700],
    ])
    expect(first?.minutes.at(-1)?.[0]).toBe(utc(11, 19, 0, 15))
    expect(windows?.markets.at(-1)?.closeTs).toBe(utc(11, 20))

    const levels = await readArchiveDay(
      store,
      "KXBTCD",
      "2026-11-19",
      NOW,
      "person"
    )
    expect(levels?.markets).toHaveLength(74)
    const hourly = levels?.markets.find(
      ({ closeTs }) => closeTs === utc(11, 19, 5)
    )
    expect(hourly?.minutes).toHaveLength(120)
    // A contract that traded for a week is kept for its last day.
    const weekly = levels?.markets.find(({ openTs }) => openTs < utc(11, 14))
    expect(weekly?.minutes).toHaveLength(24 * 60)
    expect(weekly?.minutes.at(-1)?.[0]).toBe(weekly?.closeTs)

    expect(
      await readArchiveDay(store, "KXBTCD", "2026-11-20", NOW, "person")
    ).toBeNull()
    expect(
      await readArchiveDay(store, "KXNOPE15M", "2026-11-19", NOW, "person")
    ).toBeNull()
  })

  it("begins 45 days back when Kalshi still has that much", async () => {
    const store = blobLike()
    const { rest, asked } = fakeArchive(NOW - 50 * DAY)
    await run(store, rest, clockAt(NOW), 800, ["KXNOPE15M"])
    expect(asked.markets).toHaveLength(45)
    expect(asked.markets[0]?.closesTo).toBe(utc(10, 7))
    expect(asked.markets.at(-1)?.closesTo).toBe(utc(11, 20))
  })

  it("adds a day once its results are in, and touches nothing before", async () => {
    const store = blobLike()
    const { rest, asked } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    await run(store, rest, clockAt(NOW))
    asked.markets.length = 0
    const lease = async () =>
      (await store.read("jobs/leases/kalshi.json"))?.etag
    const before = await lease()

    const early = await run(store, rest, clockAt(utc(11, 21, 3) - 1))
    expect(early.did).toMatchObject({ state: "up_to_date", days: {} })
    expect(asked.markets).toEqual([])
    expect(await lease()).toBe(before)

    const due = await run(store, rest, clockAt(utc(11, 21, 3)))
    expect(due.did.days).toEqual({ KXBTC15M: 1, KXBTCD: 1, KXNOPE15M: 1 })
    expect(asked.cutoff).toBe(1)
    expect((await readArchiveState(store)).days.KXBTC15M).toBe(2)
    expect(
      await readArchiveDay(store, "KXBTC15M", "2026-11-20", NOW, "person")
    ).not.toBeNull()
  })

  it("goes on after the last part of a day that a run had no time for", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    // Kalshi is so slow that a run has time for three parts, and a day has eight.
    const { rest, asked } = fakeArchive(NOW - 2 * DAY - 12 * HOUR, () =>
      clock.pass(100 * SECOND)
    )
    const slow: ArchiveRest = {
      ...rest,
      markets(filter, signal) {
        if (clock.now() + 100 * SECOND > until)
          return Promise.reject(new Error("The request was stopped."))
        return rest.markets(filter, signal)
      },
    }
    let until = 0
    const next = () => {
      until = clock.now() + 330 * SECOND
      return run(store, slow, clock, 340, ["KXBTCD"])
    }
    expect((await next()).did.days).toEqual({})
    expect((await next()).did.days).toEqual({})
    expect((await next()).did).toMatchObject({
      state: "up_to_date",
      days: { KXBTCD: 1 },
      markets: 74,
    })
    // Every part was read once.
    expect(asked.markets.map(({ closesTo }) => closesTo)).toEqual(
      [3, 6, 9, 12, 15, 18, 21, 24].map((hour) => utc(11, 19, hour))
    )
    const day = await readArchiveDay(
      store,
      "KXBTCD",
      "2026-11-19",
      NOW,
      "person"
    )
    expect(day?.markets.map(({ closeTs }) => closeTs)).toEqual(
      day?.markets.map(({ closeTs }) => closeTs).toSorted((a, b) => a - b)
    )
    expect(day?.markets).toHaveLength(74)
  })

  it("asks again for a part that came without a market, and saves the day as it is after six hours", async () => {
    const { rest, asked } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    const hole = utc(11, 19, 12)
    let isAway = true
    const forgetful: ArchiveRest = {
      ...rest,
      markets: async (filter, signal) => {
        const rows = await rest.markets(filter, signal)
        return isAway && filter.closesTo === hole ? [] : rows
      },
    }
    const runNow = (store: DocumentStore, clock: Clock) =>
      run(store, forgetful, clock, 800, ["KXBTCD"])
    const saved = async (store: DocumentStore) =>
      (await readArchiveDay(store, "KXBTCD", "2026-11-19", NOW, "person"))
        ?.markets.length
    const waits = {
      did: { state: "behind", days: {}, problem: null },
      left: "There are finished days left to save. Kalshi sent no markets of KXBTCD for a part of 2026-11-19, so that day waits. The next run carries on.",
    }

    const store = blobLike()
    const clock = clockAt(NOW)
    const first = await runNow(store, clock)
    expect(first).toMatchObject(waits)
    // Nothing went wrong, so nobody is told that the run failed.
    expect(first.failed).toBeUndefined()
    expect(await saved(store)).toBeUndefined()
    expect((await readArchiveState(store)).through.KXBTCD).toBeUndefined()
    asked.markets.length = 0
    clock.pass(15 * MINUTE)
    isAway = false
    expect((await runNow(store, clock)).did.days).toEqual({ KXBTCD: 1 })
    expect(asked.markets.map(({ closesTo }) => closesTo)).toEqual([hole])
    expect(await saved(store)).toBe(74)

    // Kalshi never has them.
    isAway = true
    const other = blobLike()
    const later = clockAt(NOW)
    await runNow(other, later)
    later.pass(6 * HOUR - MINUTE)
    expect(await runNow(other, later)).toMatchObject(waits)
    later.pass(MINUTE)
    expect((await runNow(other, later)).did).toMatchObject({
      state: "up_to_date",
      days: { KXBTCD: 1 },
    })
    expect(await saved(other)).toBe(74 - 9)
  })

  it("does not wait for the part of a Thursday in which the weekly maintenance lets nothing close", async () => {
    // 2, 3 and 4 AM in New York. In summer it is 3, 4 and 5 AM.
    const { rest } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    const paused: ArchiveRest = {
      ...rest,
      markets: async (filter, signal) =>
        filter.closesTo === utc(11, 19, 9) ? [] : rest.markets(filter, signal),
    }
    const store = blobLike()
    const { did } = await run(store, paused, clockAt(NOW), 800, ["KXBTCD"])
    expect(did).toMatchObject({ state: "up_to_date", days: { KXBTCD: 1 } })
    const day = await readArchiveDay(
      store,
      "KXBTCD",
      "2026-11-19",
      NOW,
      "person"
    )
    expect(day?.markets).toHaveLength(74 - 9)
  })

  it("removes the parts of a day that a run left behind", async () => {
    const memory = blobLike()
    let isCutOff = true
    const store: DocumentStore = {
      ...memory,
      // The function ends after the day was saved, before its parts are gone.
      remove: (names) =>
        isCutOff && names.some((name) => name.startsWith("jobs/parts/"))
          ? Promise.reject(new Error("The function was stopped."))
          : memory.remove(names),
    }
    const { rest, asked } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    await run(store, rest, clockAt(NOW), 800, ["KXBTCD"])
    expect((await readArchiveState(store)).through.KXBTCD).toBe(utc(11, 20))
    const parts = async () => (await store.list("jobs/parts/")).documents
    expect(await parts()).toHaveLength(8)

    isCutOff = false
    asked.markets.length = 0
    await run(store, rest, clockAt(utc(11, 21, 3)), 800, ["KXBTCD"])
    expect(asked.markets).toHaveLength(8)
    expect(await parts()).toEqual([])
  })

  it("starts another day only when there is time for a part of it", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { rest, asked } = fakeArchive(NOW - 5 * DAY, () =>
      clock.pass(100 * SECOND)
    )
    const report = await run(store, rest, clock, 230)
    expect(report.did).toMatchObject({ state: "behind", days: { KXBTC15M: 1 } })
    expect(report.left).toBe(
      "There are finished days left to save. The next run carries on."
    )
    expect(asked.markets).toHaveLength(1)
    await run(store, rest, clock, 230)
    expect(asked.markets[1]?.seriesTicker).toBe("KXBTCD")
  })

  it("leaves the work to a run that is already at it", async () => {
    const store = blobLike()
    const { rest, asked } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    vi.useFakeTimers({ now: NOW })
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 6 * MINUTE)
    const running = run(store, rest, systemClock)
    await vi.advanceTimersByTimeAsync(6 * MINUTE)
    const report = await running
    expect(report.did.state).toBe("busy")
    expect(report.left).toBe(
      "Another job is reading Kalshi's past right now. The next run tries again."
    )
    expect(asked.markets).toEqual([])
  })

  it("does a day again after a crash, and counts it once", async () => {
    const memory = blobLike()
    let failures = 0
    const store: DocumentStore = {
      ...memory,
      compareAndSwap(name, body, expected) {
        if (name === "jobs/archive.json" && failures-- > 0)
          return Promise.reject(new Error("The Blob store did not answer."))
        return memory.compareAndSwap(name, body, expected)
      },
    }
    const { rest, asked } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    await run(store, rest, clockAt(NOW), 800, ["KXBTC15M"])
    failures = 1
    const crashed = await run(store, rest, clockAt(utc(11, 21, 3)), 800, [
      "KXBTC15M",
    ])
    expect(crashed.did).toMatchObject({
      state: "behind",
      problem: "The Blob store did not answer.",
    })
    // The day is in the store, but nobody remembers.
    expect(
      await readArchiveDay(store, "KXBTC15M", "2026-11-20", NOW, "person")
    ).not.toBeNull()
    expect((await readArchiveState(store)).days.KXBTC15M).toBe(1)

    const again = await run(store, rest, clockAt(utc(11, 21, 4)), 800, [
      "KXBTC15M",
    ])
    expect(again.did.state).toBe("up_to_date")
    expect(asked.markets.at(-1)).toEqual(asked.markets.at(-2))
    expect(await readArchiveState(store)).toMatchObject({
      through: { KXBTC15M: utc(11, 21) },
      days: { KXBTC15M: 2 },
    })
  })

  it("says what went wrong when Kalshi does not answer", async () => {
    const store = blobLike()
    const kalshi = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    kalshi.fail(new Error("Kalshi answered 503."))
    const report = await run(store, kalshi.rest, clockAt(NOW))
    expect(report.did).toMatchObject({
      state: "behind",
      days: {},
      problem: "Kalshi answered 503.",
    })
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()
  })

  it("goes on with the other series when Kalshi refuses one, and names it", async () => {
    const store = blobLike()
    // Kalshi's quick endpoints have the last three and a half days: two finished days to save.
    const { rest } = fakeArchive(NOW - 3 * DAY - 12 * HOUR)
    let refused = 0
    const refusing: ArchiveRest = {
      ...rest,
      markets(filter, signal) {
        if (filter.seriesTicker !== "KXBAD") return rest.markets(filter, signal)
        refused += 1
        return Promise.reject(new Error("Kalshi answered 404."))
      },
    }
    // The refused series comes first, and it has the oldest day in every round.
    const report = await run(store, refusing, clockAt(NOW), 800, [
      "KXBAD",
      "KXBTC15M",
      "KXBTCD",
    ])
    expect(report.did).toMatchObject({
      state: "behind",
      days: { KXBTC15M: 2, KXBTCD: 2 },
      problem: "KXBAD: Kalshi answered 404.",
    })
    expect(report.did.days.KXBAD).toBeUndefined()
    // Something was saved, so the run did not fail as a whole.
    expect(report.failed).toBeUndefined()
    expect(report.left).toBe(
      "There are finished days left to save. The next run carries on."
    )
    const state = await readArchiveState(store)
    expect(state.through).toMatchObject({
      KXBTC15M: utc(11, 20),
      KXBTCD: utc(11, 20),
    })
    // The refused series was asked once in this run, not once for every day of the others.
    expect(refused).toBe(1)
    // Nothing counts as saved for it, so the next run asks again.
    expect(state.days.KXBAD).toBeUndefined()
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()
  })

  it("keeps every coin's up-or-down series and hourly levels, each once", () => {
    expect(new Set(ARCHIVE_SERIES).size).toBe(ARCHIVE_SERIES.length)
    for (const { series } of UPDOWN_SERIES)
      expect(ARCHIVE_SERIES).toContain(series)
    for (const { chart } of COINS) expect(ARCHIVE_SERIES).toContain(chart)
    // Bitcoin's ranges and the contract on which coin leads have no row of their own.
    expect(ARCHIVE_SERIES).toEqual(
      expect.arrayContaining(["KXBTC", "KXCRYPTOLEAD15M"])
    )
    // Bitcoin's come first: of two days that are equally old, the earlier series is read first.
    expect(ARCHIVE_SERIES.slice(0, 3)).toEqual(["KXBTC15M", "KXBTCD", "KXBTC"])
  })

  it("reads nothing when there is nowhere to keep it", async () => {
    const { rest, asked } = fakeArchive(NOW - 5 * DAY)
    const report = await run(memoryStore(), rest, clockAt(NOW))
    expect(report.missing).toEqual(["file_storage"])
    expect(report.did.state).toBe("no_file_storage")
    expect(asked.markets).toEqual([])
    expect(asked.cutoff).toBe(0)
  })

  it("clears out journal minutes nobody could read, a month later and once a day", async () => {
    const store = blobLike()
    const { rest } = fakeArchive(NOW - 2 * DAY - 12 * HOUR)
    const names = [
      "journal-damaged/2026-10-19/13-05.json",
      "journal-damaged/2026-10-21/00-00.json",
      "journal-damaged/2026-11-19/23-59.json",
      "journal/2026-10-01/13-05.json",
    ]
    for (const name of names) await store.write(name, "{}")
    const report = await run(store, rest, clockAt(NOW))
    expect(report.did.removed).toBe(1)
    const left = async () =>
      (await store.list("journal")).documents.map(({ name }) => name)
    // The journal's own minutes are the journal's business.
    expect(await left()).toEqual(names.slice(1))

    // An hour later nothing is due: no listing, no lease.
    await store.write(names[0]!, "{}")
    const lease = (await store.read("jobs/leases/kalshi.json"))?.etag
    await run(store, rest, clockAt(NOW + HOUR))
    expect(await left()).toEqual(names)
    expect((await store.read("jobs/leases/kalshi.json"))?.etag).toBe(lease)

    const tomorrow = await run(store, rest, clockAt(NOW + DAY))
    expect(tomorrow.did.removed).toBe(2)
    expect(await left()).toEqual(names.slice(2))
  })

  it("saves the sealed weeks and lets nobody read them before they are opened", async () => {
    const store = blobLike()
    const late = utc(12, 20, 12)
    const { rest } = fakeArchive(late - 3 * DAY - 12 * HOUR)
    const report = await run(store, rest, clockAt(late), 800, [
      "KXBTC15M",
      "KXNOPE15M",
    ])
    expect(report.did.days).toEqual({ KXBTC15M: 2, KXNOPE15M: 2 })
    const saved = await store.list("archive/KXBTC15M/")
    expect(saved.documents.map(({ name }) => name)).toEqual([
      "archive/KXBTC15M/2026-12-18.json.gz",
      "archive/KXBTC15M/2026-12-19.json.gz",
    ])
    expect(
      await readArchiveDay(store, "KXBTC15M", "2026-12-19", late, "person")
    ).toBeNull()
    // The owner opened them on 28 December 2026.
    const opened = await readArchiveDay(
      store,
      "KXBTC15M",
      "2026-12-19",
      Date.UTC(2026, 11, 28),
      "person"
    )
    expect(opened?.markets).toHaveLength(96)
  })

  it("does not keep a damaged day for a good one", async () => {
    const store = blobLike()
    await store.write("archive/KXBTC15M/2026-11-19.json.gz", "not gzip")
    expect(
      await readArchiveDay(store, "KXBTC15M", "2026-11-19", NOW, "person")
    ).toBeNull()
  })
})
