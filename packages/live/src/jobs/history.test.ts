import type { CalendarEvent, MarketBars } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { calendarOf } from "@ktrader/core/live/calendar"
import { runBacktest } from "@ktrader/core/sim/backtest"
import { ruleWith } from "@ktrader/core/sim/testing"
import type { DocumentStore } from "@ktrader/db"
import {
  isLocked,
  listDatasets,
  loadDataset,
  memoryStore,
  readShard,
  unpackBars,
} from "@ktrader/db"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { BarsLoader, BarsRequest } from "../bars"
import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { keepNewsDays, newsDayDocument } from "../news-days"
import { newsAt } from "../testing/calendar"
import { windowAt } from "../testing/fake-past"
import {
  DATASETS,
  lockedFromAt,
  readDatasets,
  readHistoryState,
  runHistory,
} from "./history"
import { KALSHI_LEASE, takeLease } from "./lease"
import { runNews } from "./news"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WINDOW = 15 * MINUTE
const utc = (month: number, day: number, hour = 0, year = 2026): number =>
  Date.UTC(year, month - 1, day, hour)
/** A Friday at noon, weeks before anything is sealed. */
const NOW = utc(11, 20, 12)
/** Every dataset: Bitcoin's two, then the up-or-down contracts of each other coin in the list of coins. */
const IDS = DATASETS.map(({ id }) => id)
const forEach = <T>(value: T): Record<string, T> =>
  Object.fromEntries(IDS.map((id) => [id, value]))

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

/** Four markets an hour for either series, of the kind the series has. */
function past(onLoad: () => void = () => undefined) {
  const asked: BarsRequest[] = []
  const load: BarsLoader = (request) => {
    asked.push(request)
    onLoad()
    const bars: MarketBars[] = []
    const first = Math.ceil(request.from / WINDOW) * WINDOW
    for (let closeTs = first; closeTs <= request.to; closeTs += WINDOW)
      bars.push({
        ...windowAt(closeTs),
        ticker: `${request.series}-${closeTs}`,
        kind: request.series === "KXBTCD" ? "above" : "updown",
      })
    return Promise.resolve(bars)
  }
  return { load, asked }
}

const run = (
  store: DocumentStore,
  load: BarsLoader,
  clock: Clock,
  seconds = 800
) =>
  runHistory({ store, load, clock, deadline: clock.now() + seconds * SECOND })

afterEach(() => void vi.useRealTimers())

describe("runHistory", () => {
  it("saves one shard for every finished day and locks the newest four weeks", async () => {
    const store = blobLike()
    const { load, asked } = past()
    const report = await run(store, load, clockAt(NOW))

    // From 45 days back to last midnight: 44 whole days.
    expect(report).toMatchObject({
      job: "history",
      missing: [],
      left: null,
      did: {
        state: "up_to_date",
        days: forEach(44),
        markets: IDS.length * 44 * 96,
        relocked: [],
        problem: null,
      },
    })
    expect(asked[0]).toEqual({
      series: "KXBTC15M",
      from: utc(10, 7) + MINUTE,
      to: utc(10, 8),
    })
    // One dataset after the other, each from its own series. Bitcoin's two come first.
    const series = [...new Set(asked.map((request) => request.series))]
    expect(series).toEqual(DATASETS.map((plan) => plan.series))
    expect(series.slice(0, 2)).toEqual(["KXBTC15M", "KXBTCD"])
    expect(series).toEqual(
      expect.arrayContaining(["KXETH15M", "KXSOL15M", "KXXRP15M"])
    )
    expect(asked.at(-1)).toEqual({
      series: series.at(-1),
      from: utc(11, 19) + MINUTE,
      to: utc(11, 20),
    })

    const manifests = await listDatasets(store)
    // The page gets Bitcoin's two first, whatever the other coins are called, and opens on the first.
    const named = (await readDatasets(store)).map(({ manifest: { info } }) => [
      info.id,
      info.kind,
      info.title,
    ])
    expect(named.slice(0, 2)).toEqual([
      ["btc-15m", "updown", "Bitcoin, 15 minutes"],
      ["btc-hourly", "above", "Bitcoin, hourly levels"],
    ])
    expect(named.map(([id]) => id)).toEqual(IDS)
    // A coin's dataset is named after the coin and the length of its contracts.
    expect(named).toEqual(
      expect.arrayContaining([
        ["eth-15m", "updown", "Ethereum, 15 minutes"],
        ["sol-15m", "updown", "Solana, 15 minutes"],
        ["xrp-15m", "updown", "XRP, 15 minutes"],
        ["bnb-15m", "updown", "BNB, 15 minutes"],
        ["zec-15m", "updown", "Zcash, 15 minutes"],
      ])
    )
    expect(manifests).toHaveLength(DATASETS.length)
    const sourceOf = (id: string) =>
      manifests.find(({ info }) => info.id === id)?.info.source
    expect(sourceOf("btc-15m")).toContain("Bitcoin is Kalshi's chart")
    expect(sourceOf("sol-15m")).toContain("Solana is Kalshi's chart")
    for (const manifest of manifests) {
      const { info, shards } = manifest
      expect(info).toMatchObject({
        markets: 44 * 96,
        stepMs: MINUTE,
        from: utc(10, 7),
        to: utc(11, 20),
        // The Monday of this week, 16 November, less four weeks.
        lockedFrom: utc(10, 19),
      })
      expect(shards).toHaveLength(44)
      expect(shards.filter((shard) => isLocked(info, shard))).toHaveLength(32)
      // The day that ends where the lock begins is still open.
      expect(shards[11]).toMatchObject({ to: utc(10, 19), markets: 96 })
      expect(isLocked(info, shards[11] ?? shards[0]!)).toBe(false)

      const packed = await readShard(store, manifest, shards[0]!)
      const markets = unpackBars(packed ?? new Uint8Array())
      expect(markets).toHaveLength(96)
      expect(markets[0]?.closeTs).toBe(utc(10, 7) + WINDOW)
      expect(markets.at(-1)?.closeTs).toBe(utc(10, 8))
    }
    expect(await readHistoryState(store)).toEqual({
      through: forEach(utc(11, 20)),
      lockedFrom: forEach(utc(10, 19)),
      strikes: { "btc-hourly": utc(11, 20) },
    })
    // The same manifests, in the order of the job's list.
    expect(await readDatasets(store)).toEqual(
      IDS.map((id) => ({
        manifest: manifests.find(({ info }) => info.id === id),
        through: utc(11, 20),
      }))
    )
  })

  it("adds a day once its results are in, and touches nothing before", async () => {
    const store = blobLike()
    const { load, asked } = past()
    await run(store, load, clockAt(NOW))
    asked.length = 0
    const lease = async () =>
      (await store.read("jobs/leases/kalshi.json"))?.etag
    const before = await lease()

    const early = await run(store, load, clockAt(utc(11, 21, 3) - 1))
    expect(early.did).toMatchObject({ state: "up_to_date", days: {} })
    expect(asked).toEqual([])
    expect(await lease()).toBe(before)

    const due = await run(store, load, clockAt(utc(11, 21, 3)))
    expect(due.did.days).toEqual(forEach(1))
    expect(asked.map(({ to }) => to)).toEqual(IDS.map(() => utc(11, 21)))
    expect((await loadDataset(store, "btc-15m"))?.shards).toHaveLength(45)
  })

  it("moves the lock on when a new week begins, without reading anything", async () => {
    const store = blobLike()
    const { load, asked } = past()
    await keepNewsDays(store, utc(11, 20, 20), [newsAt("cpi", utc(11, 21, 14))])
    await run(store, load, clockAt(utc(11, 22, 12)))
    const before = await loadDataset(store, "btc-15m")
    expect(before?.shards.at(-1)?.events).toMatchObject([{ id: "cpi" }])
    asked.length = 0

    // Monday, half an hour in: Sunday is not due yet, but the lock is.
    const report = await run(store, load, clockAt(utc(11, 23) + 30 * MINUTE))
    expect(report.did).toMatchObject({
      state: "up_to_date",
      days: {},
      relocked: IDS,
    })
    expect(asked).toEqual([])
    const after = await loadDataset(store, "btc-15m")
    expect(before?.info.lockedFrom).toBe(utc(10, 19))
    expect(after?.info.lockedFrom).toBe(utc(10, 26))
    expect(after?.shards).toEqual(before?.shards)
    // And then it is quiet again.
    const again = await run(store, load, clockAt(utc(11, 23) + 31 * MINUTE))
    expect(again.did.relocked).toEqual([])
  })

  it("keeps the sealed weeks out until they are opened", async () => {
    const store = blobLike()
    const { load, asked } = past()
    const report = await run(store, load, clockAt(utc(12, 26, 12)))
    expect(report.did).toMatchObject({ state: "up_to_date", problem: null })
    expect((await loadDataset(store, "btc-15m"))?.info.to).toBe(utc(12, 6))
    const newest = (wanted: string): number =>
      Math.max(
        ...asked.filter(({ series }) => series === wanted).map(({ to }) => to)
      )
    expect(newest("KXBTC15M")).toBe(utc(12, 6))
    // The hourly contracts are not sealed: theirs go up to the last full day.
    expect((await loadDataset(store, "btc-hourly"))?.info.to).toBe(utc(12, 26))
    expect(newest("KXBTCD")).toBe(utc(12, 26))
    // Nor are the contracts of the other coins. Only Bitcoin's windows were set aside.
    expect((await loadDataset(store, "eth-15m"))?.info.to).toBe(utc(12, 26))
    expect(newest("KXETH15M")).toBe(utc(12, 26))

    // The day before they are opened: still not one of Bitcoin's windows.
    asked.length = 0
    await run(store, load, clockAt(utc(12, 27, 23)))
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.some(({ series }) => series === "KXBTC15M")).toBe(false)
    expect((await loadDataset(store, "btc-15m"))?.info.to).toBe(utc(12, 6))

    // From 28 December on they are days like any other.
    await run(store, load, clockAt(utc(12, 28, 3)))
    expect(Math.min(...asked.map(({ from }) => from))).toBe(utc(12, 6) + MINUTE)
    for (const id of IDS)
      expect((await loadDataset(store, id))?.info.to).toBe(utc(12, 28))
    // The newest four weeks are locked as always, and these days are all among them.
    const { info, shards } = (await loadDataset(store, "btc-15m"))!
    expect(info.lockedFrom).toBe(utc(11, 30))
    const sealed = shards.filter(({ to }) => to > utc(12, 6))
    expect(sealed).toHaveLength(22)
    expect(sealed.filter((shard) => isLocked(info, shard))).toHaveLength(22)
  })

  it("says how many events were left out for want of a result", async () => {
    const { load } = past()
    const late: BarsLoader = (request, signal, onWaiting) => {
      // Two levels of one event are one event.
      if (request.to === utc(11, 20))
        for (const closeTs of [utc(11, 20), utc(11, 20)]) onWaiting?.(closeTs)
      return load(request, signal)
    }
    const report = await run(blobLike(), late, clockAt(NOW))
    // One event in each dataset.
    expect(report.did).toMatchObject({
      state: "up_to_date",
      unsettled: IDS.length,
    })
    expect(report.failed).toBeUndefined()
  })

  it("adds a market that was settled between yes and no, and says how many there were", async () => {
    const { load } = past()
    const store = blobLike()
    const odd: BarsLoader = async (request, signal, onWaiting) => {
      const bars = await load(request, signal, onWaiting)
      return request.series === "KXBTC15M" && request.to === utc(11, 20)
        ? bars.map((one, i) => (i === 3 ? { ...one, result: 4_000 } : one))
        : bars
    }
    const report = await run(store, odd, clockAt(NOW))
    expect(report.did).toMatchObject({ unsettled: 0, between: 1 })
    const manifest = await loadDataset(store, "btc-15m")
    if (!manifest) throw new Error("The dataset was not saved.")
    const last = manifest.shards.at(-1)
    const packed = last && (await readShard(store, manifest, last))
    const saved = unpackBars(packed ?? new Uint8Array())
    expect(saved.map(({ result }) => result).filter(Number)).toEqual([4_000])
  })

  /** `past`, but the 15-minute day that ends at `dayEnd` has nothing to give. */
  const pastWithout = (dayEnd: number) => {
    const { load, asked } = past()
    const gone: BarsLoader = async (request, signal, onWaiting) => {
      const bars = await load(request, signal, onWaiting)
      return request.series === "KXBTC15M" && request.to === dayEnd ? [] : bars
    }
    return { load, gone, asked }
  }

  it("saves when news was due with each day, so that a test stays out when the bot did", async () => {
    const cpi = newsAt("cpi", utc(11, 19, 14))
    // The office announces it when its quiet time has begun.
    const speech = newsAt("speech", utc(11, 19, 7))
    const [first, second] = [utc(11, 18, 20), utc(11, 19, 6) + 40 * MINUTE]

    /** What the two jobs left: the news job first with one calendar and then with another. */
    const storeAfter = async (...calendars: CalendarEvent[][]) => {
      const store = blobLike()
      for (const [i, now] of [first, second].entries())
        await runNews({
          store,
          clock: clockAt(now),
          deadline: now + MINUTE,
          pollNews: () =>
            Promise.resolve({ items: [], statuses: [], state: {} }),
          loadCalendar: () =>
            Promise.resolve({ events: calendars[i] ?? [], statuses: [] }),
        })
      await run(store, past().load, clockAt(NOW))
      return store
    }
    /** A rule that buys in every window, on the newest days of what the history job saved. */
    const testOn = async (
      store: DocumentStore,
      days: number,
      skipNews = true
    ) => {
      const saved = await loadDataset(store, "btc-15m")
      const shards = saved?.shards.slice(-days) ?? []
      const markets = await Promise.all(
        shards.map((shard) => readShard(store, saved!, shard))
      )
      return runBacktest({
        rule: ruleWith({ filters: { skipNews } }),
        markets: markets.flatMap((day) => unpackBars(day!)),
        calendar: calendarOf(shards),
        reaction: BOT_REACTION,
        dataset: { id: "btc-15m", version: "any", lockedFrom: Infinity },
        locked: false,
        tried: 1,
      })
    }

    const busy = await storeAfter([cpi], [cpi, speech])
    const calm = await storeAfter([], [])
    const eventsOf = async (store: DocumentStore) =>
      (await loadDataset(store, "btc-15m"))?.shards.map(({ events }) => events)
    // Nobody wrote anything down before the evening of the 18th, so that day does not know.
    const unknown = Array.from({ length: 43 }, () => undefined)
    expect(await eventsOf(busy)).toEqual([
      ...unknown,
      [
        {
          id: "cpi",
          quietFrom: utc(11, 19, 13),
          quietTo: utc(11, 19, 15),
          knownFrom: first,
        },
        {
          id: "speech",
          quietFrom: utc(11, 19, 6),
          quietTo: utc(11, 19, 8),
          knownFrom: second,
        },
      ],
    ])
    expect(await eventsOf(calm)).toEqual([...unknown, []])

    const [withNews, without] = [await testOn(busy, 1), await testOn(calm, 1)]
    expect(without.trades).toHaveLength(96)
    const kept = new Set(withNews.trades.map(({ ticker }) => ticker))
    const left = without.trades.filter(({ ticker }) => !kept.has(ticker))
    // Two hours around the number, and of the speech only what came after it was known.
    const quiet = [
      ...Array.from({ length: 5 }, (_, i) => second + 5 * MINUTE + i * WINDOW),
      ...Array.from({ length: 8 }, (_, i) => utc(11, 19, 13) + i * WINDOW),
    ]
    expect(
      left.map(({ entryTs }) => Math.floor(entryTs / WINDOW) * WINDOW)
    ).toEqual(quiet)
    expect(withNews.ignored).toEqual([])
    // The same rule without the filter trades on both days alike, and a day more is one that does not know.
    expect(await testOn(busy, 1, false)).toEqual(await testOn(calm, 1, false))
    expect((await testOn(busy, 2)).ignored).toEqual(["skipNews"])
  })

  it("gives a saved day its news once the calendar of that day is there, and never makes one up", async () => {
    const store = blobLike()
    const { load, asked } = past()
    const place = utc(11, 19) / DAY
    const cpi = newsAt("cpi", utc(11, 19, 14))
    // The first reading came after the day had begun, so nobody knows its first hours.
    await keepNewsDays(store, utc(11, 19, 1), [cpi])
    await run(store, load, clockAt(NOW))
    const before = await loadDataset(store, "eth-15m")
    expect(before?.shards.at(-1)).not.toHaveProperty("events")
    asked.length = 0

    const again = await run(store, load, clockAt(NOW + HOUR))
    expect(again.did.news).toEqual({})
    expect(await loadDataset(store, "eth-15m")).toEqual(before)

    // The reading that held at midnight is found.
    const { value } = await newsDayDocument(place).load(store)
    await newsDayDocument(place).save(store, {
      readings: [
        { ts: utc(11, 18, 20), events: [cpi] },
        ...(value?.readings ?? []),
      ],
    })
    const later = await run(store, load, clockAt(NOW + 2 * HOUR))
    expect(later.did).toMatchObject({ news: forEach(1), problem: null })
    const after = await loadDataset(store, "eth-15m")
    expect(after?.shards.at(-1)?.events).toMatchObject([
      { id: "cpi", knownFrom: utc(11, 18, 20) },
    ])
    // The markets, the version and every other day stay as they were.
    expect(after?.info).toEqual(before?.info)
    expect(after?.shards.slice(0, -1)).toEqual(before?.shards.slice(0, -1))
    expect(asked).toEqual([])
    const last = await run(store, load, clockAt(NOW + 3 * HOUR))
    expect(last.did.news).toEqual({})
  })

  it("saves how many events a day lacks with the day", async () => {
    const store = blobLike()
    const { load } = past()
    const lacking: BarsLoader = async (request, signal, onWaiting) => {
      const bars = await load(request, signal, onWaiting)
      if (request.series !== "KXBTC15M" || request.to !== utc(11, 20))
        return bars
      const unsettled = bars.slice(10, 13).map(({ closeTs }) => closeTs)
      // Two levels of one event are one event.
      for (const closeTs of [...unsettled, ...unsettled]) onWaiting?.(closeTs)
      return bars.filter(({ closeTs }) => !unsettled.includes(closeTs))
    }
    const report = await run(store, lacking, clockAt(NOW))
    expect(report.did).toMatchObject({ state: "up_to_date", unsettled: 3 })
    const lacks = async () => {
      const { shards = [] } = (await loadDataset(store, "btc-15m")) ?? {}
      return shards.map(({ missingEvents }) => missingEvents)
    }
    const expected = [...Array.from({ length: 43 }, () => 0), 3]
    expect(await lacks()).toEqual(expected)

    // The number stays when the lock moves on.
    await run(store, load, clockAt(utc(11, 23) + 30 * MINUTE))
    expect((await lacks()).slice(0, 44)).toEqual(expected)
  })

  it("asks again for a day that nothing came back for, and adds it when it comes", async () => {
    const store = blobLike()
    const { load, gone, asked } = pastWithout(utc(11, 20))
    const report = await run(store, gone, clockAt(NOW))
    expect(report.did).toMatchObject({
      state: "waiting",
      days: { "btc-15m": 43, "btc-hourly": 44 },
      unsettled: 0,
    })
    expect(report.left).toBe(
      "Nothing came back for the newest finished day yet. The next run asks again."
    )
    expect(report.failed).toBeUndefined()
    expect((await readHistoryState(store)).through["btc-15m"]).toBe(utc(11, 19))

    asked.length = 0
    const next = await run(store, load, clockAt(NOW + 15 * MINUTE))
    expect(asked.map(({ to }) => to)).toEqual([utc(11, 20)])
    expect(next.did).toMatchObject({
      state: "up_to_date",
      days: { "btc-15m": 1 },
    })
    const manifest = await loadDataset(store, "btc-15m")
    expect(manifest?.shards).toHaveLength(44)
    expect(manifest?.emptyDays).toEqual([])
  })

  it("gives an empty day up once the next one is due, and says that all of it is missing", async () => {
    const store = blobLike()
    const { gone } = pastWithout(utc(11, 20))
    const last = await run(store, gone, clockAt(utc(11, 21, 3) - 1))
    expect(last.did.state).toBe("waiting")

    const report = await run(store, gone, clockAt(utc(11, 21, 3)))
    expect(report.did).toMatchObject({
      state: "up_to_date",
      days: { "btc-15m": 2, "btc-hourly": 1 },
      unsettled: 96,
    })
    const emptyDays = [
      { from: utc(11, 19), to: utc(11, 20), missingEvents: 96 },
    ]
    const manifest = await loadDataset(store, "btc-15m")
    // From 8 October to 20 November: 44 days, and one of them is empty.
    expect(manifest?.shards).toHaveLength(43)
    expect(manifest?.emptyDays).toEqual(emptyDays)

    // It is still there after the lock has moved on and more days came in.
    await run(store, gone, clockAt(utc(11, 24, 12)))
    expect((await loadDataset(store, "btc-15m"))?.emptyDays).toEqual(emptyDays)
  })

  it("starts another day only when there is time for a part of it", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { load, asked } = past(() => clock.pass(100 * SECOND))
    const report = await run(store, load, clock, 230)
    expect(report.did).toMatchObject({
      state: "behind",
      days: { "btc-15m": 1 },
    })
    expect(report.left).toBe(
      "There are finished days left to add. The next run carries on."
    )
    expect(asked).toHaveLength(1)
    // The next run goes on where this one stopped.
    await run(store, load, clock, 230)
    expect(asked[1]?.from).toBe(utc(10, 8) + MINUTE)
  })

  it("leaves the work to a run that is already at it", async () => {
    const store = blobLike()
    const { load, asked } = past()
    vi.useFakeTimers({ now: NOW })
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 6 * MINUTE)
    const running = run(store, load, systemClock)
    await vi.advanceTimersByTimeAsync(6 * MINUTE)
    const report = await running
    expect(report.did.state).toBe("busy")
    expect(report.left).toBe(
      "Another job is reading Kalshi's past right now. The next run tries again."
    )
    expect(asked).toEqual([])

    // Of two at once the second one waits, and then finds the work done.
    const both = Promise.all([
      run(store, load, systemClock),
      run(store, load, systemClock),
    ])
    await vi.advanceTimersByTimeAsync(MINUTE)
    const days = (await both).map(({ did }) => did.days["btc-15m"] ?? 0)
    expect(days.sort()).toEqual([0, 44])
    expect(asked).toHaveLength(IDS.length * 44)
    expect((await loadDataset(store, "btc-15m"))?.shards).toHaveLength(44)
  })

  it("takes its turn after learning, and leaves hourly contracts in Kalshi's archive out", async () => {
    const store = blobLike()
    const { load, asked } = past()
    vi.useFakeTimers({ now: NOW })
    const learning = await takeLease(store, KALSHI_LEASE, NOW, NOW + 5 * MINUTE)
    const running = run(
      store,
      Object.assign(load, {
        archiveEnd: () => Promise.resolve(utc(10, 13)),
      }),
      systemClock
    )
    await vi.advanceTimersByTimeAsync(90 * SECOND)
    await learning?.release()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    // The windows of a day in the archive fit into a run, its hourly contracts do not.
    expect((await running).did).toMatchObject({
      state: "up_to_date",
      days: { "btc-15m": 44, "btc-hourly": 37 },
    })
    expect(asked.find(({ series }) => series === "KXBTCD")?.from).toBe(
      utc(10, 14) + MINUTE
    )
  })

  it("does a day again after a crash, without keeping it twice", async () => {
    const memory = blobLike()
    let failures = 1
    const store: DocumentStore = {
      ...memory,
      compareAndSwap(name, body, expected) {
        if (name === "jobs/history.json" && failures-- > 0)
          return Promise.reject(new Error("The Blob store did not answer."))
        return memory.compareAndSwap(name, body, expected)
      },
    }
    const { load, asked } = past()
    const crashed = await run(store, load, clockAt(NOW))
    expect(crashed.did).toMatchObject({
      state: "behind",
      problem: "The Blob store did not answer.",
    })
    // The shard was published, but nobody remembers.
    expect((await loadDataset(store, "btc-15m"))?.shards).toHaveLength(1)

    const report = await run(store, load, clockAt(NOW + MINUTE))
    expect(report.did.state).toBe("up_to_date")
    expect(asked[1]).toEqual(asked[0])
    const shards = (await loadDataset(store, "btc-15m"))?.shards ?? []
    expect(shards).toHaveLength(44)
    expect(new Set(shards.map(({ to }) => to)).size).toBe(44)
  })

  it("goes on with the other datasets when one cannot be read, and names it", async () => {
    const store = blobLike()
    const { load } = past()
    let refused = 0
    const withoutEther: BarsLoader = (request, signal, onWaiting) => {
      if (request.series !== "KXETH15M") return load(request, signal, onWaiting)
      refused += 1
      return Promise.reject(new Error("Kalshi answered 404."))
    }
    const clock = clockAt(NOW)
    const report = await run(store, withoutEther, clock)
    const others = IDS.filter((id) => id !== "eth-15m")
    expect(report.did).toMatchObject({
      state: "behind",
      days: Object.fromEntries(others.map((id) => [id, 44])),
      problem: "eth-15m: Kalshi answered 404.",
    })
    expect(report.did.days["eth-15m"]).toBeUndefined()
    // The datasets after the one that failed are complete, and the run as a whole did not fail.
    expect(report.failed).toBeUndefined()
    expect(
      (await listDatasets(store)).map(({ info }) => info.id).sort()
    ).toEqual([...others].sort())
    // Asked once, and left alone for the rest of the run.
    expect(refused).toBe(1)
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()

    // The next run adds it, and touches none of the others.
    clock.pass(MINUTE)
    const next = await run(store, load, clock)
    expect(next.did).toMatchObject({
      state: "up_to_date",
      days: { "eth-15m": 44 },
      problem: null,
    })
    expect(
      (await listDatasets(store)).map(({ info }) => info.id).sort()
    ).toEqual([...IDS].sort())
  })

  it("reads nothing when there is nowhere to keep it", async () => {
    const { load, asked } = past()
    const report = await run(memoryStore(), load, clockAt(NOW))
    expect(report.missing).toEqual(["file_storage"])
    expect(report.did.state).toBe("no_file_storage")
    expect(report.left).toBe(
      "The datasets need file storage. Nothing was read."
    )
    expect(asked).toEqual([])
  })

  it("says what went wrong when Kalshi does not answer", async () => {
    const store = blobLike()
    const report = await run(
      store,
      () => Promise.reject(new Error("Kalshi answered 503.")),
      clockAt(NOW)
    )
    expect(report.did).toMatchObject({
      state: "behind",
      days: {},
      problem: "Kalshi answered 503.",
    })
    expect(report.failed).toBe(
      "Nothing was added to the datasets. Kalshi answered 503."
    )
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()
  })
})

describe("lockedFromAt", () => {
  it("is a Monday at midnight, four weeks before this week began", () => {
    // 28 December 2026 is a Monday.
    expect(lockedFromAt(utc(12, 28))).toBe(utc(11, 30))
    expect(lockedFromAt(utc(12, 28) - 1)).toBe(utc(11, 23))
    expect(lockedFromAt(utc(1, 3, 23, 2027))).toBe(utc(11, 30))
    expect(new Date(lockedFromAt(NOW)).getUTCDay()).toBe(1)
    expect(lockedFromAt(NOW) % DAY).toBe(0)
  })
})
