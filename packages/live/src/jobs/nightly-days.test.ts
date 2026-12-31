import type { MarketBars } from "@ktrader/core"
import type { DatasetManifest, DocumentStore } from "@ktrader/db"
import { loadDataset, readShard, unpackBars } from "@ktrader/db"
import { BITCOIN } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "../bars"
import type { Clock } from "../clock"
import { systemClock } from "../clock"
import type { IndexDay } from "../index-days"
import { removeIndexDays, saveIndexDay } from "../index-days"
import { keepNewsDays } from "../news-days"
import { addNights, readNights, rememberNights } from "../nights"
import { newsAt } from "../testing/calendar"
import { windowAt } from "../testing/fake-past"
import { indexDayOf, nightOf } from "../testing/nights"
import { readTrust } from "../trust"
import { readHistoryState, runHistory } from "./history"
import { runNights } from "./nights"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
const WINDOW = 15 * MINUTE
const utc = (month: number, day: number, hour = 0): number =>
  Date.UTC(2026, month - 1, day, hour)
/** A Friday at noon. The last full day has ended twelve hours ago. */
const NOW = utc(11, 20, 12)
const NEWEST = utc(11, 20)
/** The datasets go back 45 days, and their first full day begins here. */
const BEGIN = utc(10, 7)
const DAYS = (NEWEST - BEGIN) / DAY
const SERIES = "KXBTC15M"

function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return { ...systemClock, now: () => now, pass: (ms) => void (now += ms) }
}

/** Kalshi's past: windows on Bitcoin's index. The usual odds know nothing. */
function past(indexOf: (to: number) => IndexDay = (to) => indexDayOf(to)) {
  const days = new Map<number, IndexDay>()
  const at = (ts: number): number => {
    const to = Math.ceil(ts / DAY) * DAY
    const day = days.get(to) ?? indexOf(to)
    days.set(to, day)
    return day.closes[(ts - (to - DAY)) / MINUTE - 1] ?? 0
  }
  const asked: number[] = []
  const load: BarsLoader = ({ series, from, to }) => {
    asked.push(to)
    const bars: MarketBars[] = []
    const first = Math.ceil(from / WINDOW) * WINDOW
    for (let closeTs = first; closeTs <= to; closeTs += WINDOW) {
      const openTs = closeTs - WINDOW
      const strike = at(openTs)
      bars.push({
        ...windowAt(closeTs),
        ticker: `${series}-${closeTs}`,
        kind: series === "KXBTCD" ? "above" : "updown",
        floorStrike: strike,
        index: Float64Array.from({ length: 15 }, (_, i) =>
          at(openTs + (i + 1) * MINUTE)
        ),
        result: at(closeTs) >= strike ? "yes" : "no",
      })
    }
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

/** Every night of Bitcoin until `last`, and the days of its index that its markets need. */
async function saveNights(store: DocumentStore, last = NEWEST): Promise<void> {
  const nights = []
  for (let ts = BEGIN - DAY; ts <= last; ts += DAY)
    nights.push(nightOf(ts, 1.3))
  await addNights(store, "BTC", nights)
  for (let to = BEGIN - DAY; to <= last; to += DAY)
    await saveIndexDay(store, "BTC", indexDayOf(to))
  await rememberNights(store, { nights: { BTC: last } })
}

async function datasetIn(store: DocumentStore): Promise<DatasetManifest> {
  const manifest = await loadDataset(store, "btc-15m")
  if (!manifest) throw new Error("The dataset was not saved.")
  return manifest
}

/** The markets of every saved day, by the day's last midnight. */
async function marketsIn(
  store: DocumentStore
): Promise<Map<number, MarketBars[]>> {
  const manifest = await datasetIn(store)
  const days = manifest.shards.map(async (shard) => {
    const packed = await readShard(store, manifest, shard)
    return [shard.to, unpackBars(packed ?? new Uint8Array())] as const
  })
  return new Map(await Promise.all(days))
}

const nightlyTrust = (store: DocumentStore) =>
  readTrust(store, SERIES, "nightly")

describe("the odds of the nightly numbers in saved days", () => {
  it("are added once when the coin has nights, without asking Kalshi, and the trust begins with them", async () => {
    const store = blobLike()
    const { load, asked } = past()
    const cpi = newsAt("cpi", utc(11, 19, 14))
    await keepNewsDays(store, utc(11, 18, 20), [cpi])
    await run(store, load, clockAt(NOW))
    const { info, shards } = await datasetIn(store)
    const { id, quietFrom, quietTo } = cpi
    expect(shards.at(-1)).toMatchObject({
      missingEvents: 0,
      events: [{ id, quietFrom, quietTo, knownFrom: utc(11, 18, 20) }],
    })
    const before = await marketsIn(store)
    asked.length = 0
    await saveNights(store)
    const report = await run(store, load, clockAt(NOW + MINUTE))
    expect(report.did).toMatchObject({
      state: "up_to_date",
      days: {},
      // The other coins have no nights yet.
      nightly: { "btc-15m": DAYS, "btc-hourly": DAYS },
    })
    expect(report.left).toBeNull()
    expect(asked).toEqual([])

    // Everything else is as it was, bit for bit.
    const changed = await datasetIn(store)
    const { version, bytes } = changed.info
    expect(version).not.toBe(info.version)
    expect(changed.info).toEqual({ ...info, version, bytes })
    // So is what was written down with each day: the news that was due and how many events it lacks.
    expect(changed.shards).toEqual(
      shards.map((shard, at) => {
        const { name, bytes } = changed.shards[at] ?? shard
        expect(name).not.toBe(shard.name)
        return { ...shard, name, bytes }
      })
    )
    const after = await marketsIn(store)
    expect([...after.keys()]).toEqual([...before.keys()])
    for (const [to, markets] of after)
      expect(
        markets.map(({ nightly, ...market }) => {
          // The last bar ends with the contract, so nobody asks for its odds.
          expect(nightly?.odds.indexOf(0)).toBe(14)
          return market
        })
      ).toEqual(before.get(to))

    // They know where the index is, so there is something to trust.
    const trust = await nightlyTrust(store)
    expect(trust?.through).toBe(NEWEST)
    expect(trust?.nights.at(-1)?.trust.some(({ share }) => share > 0.3)).toBe(
      true
    )
    expect(await readTrust(store, SERIES)).toBeNull()

    // And then it is quiet.
    const lease = async () =>
      (await store.read("jobs/leases/kalshi.json"))?.etag
    const quiet = await lease()
    const again = await run(store, load, clockAt(NOW + 2 * MINUTE))
    expect(again.did).toMatchObject({ state: "up_to_date", nightly: {} })
    expect(await lease()).toBe(quiet)
  })

  it("are added a part at a time when the time is short, and nothing is learned before the last of them", async () => {
    const memory = blobLike()
    const { load } = past()
    await run(memory, load, clockAt(NOW))
    await saveNights(memory)
    const clock = clockAt(NOW + MINUTE)
    // Every day of the index takes five seconds.
    const store: DocumentStore = {
      ...memory,
      read(name) {
        if (name.startsWith("index/")) clock.pass(5 * SECOND)
        return memory.read(name)
      },
    }
    const added: number[] = []
    for (let i = 0; i < 9; i++) {
      const { did, left } = await run(store, load, clock, 600)
      added.push(
        (did.nightly["btc-15m"] ?? 0) + (did.nightly["btc-hourly"] ?? 0)
      )
      const reached = (await readHistoryState(store)).nightly?.["btc-15m"]
      expect((await nightlyTrust(store))?.through).toBe(
        reached === NEWEST ? NEWEST : undefined
      )
      if (did.state === "up_to_date") break
      expect(left).toBe(
        "There are finished days left to add. The next run carries on."
      )
      clock.pass(MINUTE)
    }
    // No day was worked on twice.
    expect(added.length).toBeGreaterThan(2)
    expect(added.reduce((sum, one) => sum + one, 0)).toBe(2 * DAYS)
    for (const markets of (await marketsIn(store)).values())
      expect(markets.every(({ nightly }) => nightly)).toBe(true)
  })

  it("stay away from a day whose index is no longer kept", async () => {
    const store = blobLike()
    const { load } = past()
    await run(store, load, clockAt(NOW))
    await saveNights(store)
    await removeIndexDays(store, "BTC", utc(10, 20))
    const report = await run(store, load, clockAt(NOW + MINUTE))
    const priced = [...(await marketsIn(store))]
      .filter(([, markets]) => markets.some(({ nightly }) => nightly))
      .map(([to]) => to)
    // The forecast needs two days of the index before the day itself.
    expect(priced[0]).toBe(utc(10, 22))
    expect(priced).toHaveLength((NEWEST - utc(10, 21)) / DAY)
    expect(report.did).toMatchObject({
      state: "up_to_date",
      nightly: { "btc-15m": priced.length },
    })
    expect((await nightlyTrust(store))?.through).toBe(NEWEST)
  })

  it("wait for the night of their day", async () => {
    const store = blobLike()
    const { load } = past()
    await run(store, load, clockAt(NOW))
    await saveNights(store, NEWEST - 2 * DAY)
    const withOdds = async () =>
      [...(await marketsIn(store))].flatMap(([to, markets]) =>
        markets.every(({ nightly }) => nightly) ? [to] : []
      )
    const first = await run(store, load, clockAt(NOW + MINUTE))
    expect(first.did).toMatchObject({
      state: "up_to_date",
      nightly: { "btc-15m": DAYS - 2 },
    })
    expect((await withOdds()).at(-1)).toBe(NEWEST - 2 * DAY)
    expect((await nightlyTrust(store))?.through).toBe(NEWEST - 2 * DAY)

    await saveNights(store)
    const report = await run(store, load, clockAt(NOW + 2 * MINUTE))
    expect(report.did.nightly).toEqual({ "btc-15m": 2, "btc-hourly": 2 })
    expect((await withOdds()).at(-1)).toBe(NEWEST)
    // Once it has begun, the trust goes on with the markets of the minute job.
    expect((await nightlyTrust(store))?.through).toBe(NEWEST - 2 * DAY)
  })

  it("know nothing of a later day: from the index to the trust, only the nights after it change", async () => {
    /** The day that ends here. The trust of its last midnight shows in the day after it. */
    const CHANGED = NEWEST - DAY
    /** Everything that is made of these days, by the job that makes it. */
    const make = async (indexOf: (to: number) => IndexDay) => {
      const store = blobLike()
      const { load } = past(indexOf)
      const clock = clockAt(NOW)
      const deadline = NOW + 800 * SECOND
      await runNights({
        store,
        clock,
        deadline,
        coins: [BITCOIN],
        openIndex: () => (to) => Promise.resolve(indexOf(to)),
      })
      await run(store, load, clock)
      return {
        nights: (await readNights(store, "BTC"))?.nights ?? [],
        markets: await marketsIn(store),
        trusted: (await nightlyTrust(store))?.nights ?? [],
      }
    }
    const usual = await make((to) => indexDayOf(to))
    const other = await make((to) =>
      indexDayOf(to, 50_000, to === CHANGED ? 6 : 1)
    )
    const before = <T extends { ts: number }>(nights: readonly T[]) =>
      nights.filter(({ ts }) => ts < CHANGED)
    const after = <T extends { ts: number }>(nights: readonly T[]) =>
      nights.find(({ ts }) => ts === CHANGED)
    expect(before(usual.nights).length).toBeGreaterThan(DAYS)
    expect(before(other.nights)).toEqual(before(usual.nights))
    expect(after(other.nights)?.hours).toHaveLength(48)
    expect(after(other.nights)).not.toEqual(after(usual.nights))

    expect(before(usual.trusted).length).toBeGreaterThan(20)
    expect(before(other.trusted)).toEqual(before(usual.trusted))
    expect(after(other.trusted)?.trust).toHaveLength(5)
    expect(after(other.trusted)).not.toEqual(after(usual.trusted))

    for (const [to, markets] of usual.markets)
      if (to < CHANGED) expect(other.markets.get(to)).toEqual(markets)
    // On the changed day itself the odds of its first minute rest on the night before it, and nothing else.
    const firstOf = ({ markets }: typeof usual) => markets.get(CHANGED)?.[0]
    expect(firstOf(other)?.nightly?.expectedMove).toBe(
      firstOf(usual)?.nightly?.expectedMove
    )
  })
})
