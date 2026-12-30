import type { MarketBars } from "@ktrader/core"
import {
  type BitcoinDay,
  bitcoinDays,
} from "@ktrader/core/testing/bitcoin-days"
import type { DocumentStore } from "@ktrader/db"
import {
  loadDataset,
  publishDataset,
  readShard,
  saveShard,
  unpackBars,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "../bars"
import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { keepNewsDays } from "../news-days"
import { newsAt } from "../testing/calendar"
import { DATASETS, lockedFromAt, readHistoryState, runHistory } from "./history"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
/** A Friday at noon. The last full day has ended twelve hours ago. */
const NOW = Date.UTC(2026, 10, 20, 12)
const NEWEST = Date.UTC(2026, 10, 20)
const DAYS = 4
const BEGIN = NEWEST - DAYS * DAY
const MADE = bitcoinDays({ seed: 3, days: DAYS, firstDay: BEGIN, levels: 4 })

const [WINDOWS, LEVELS] = ["btc-15m", "btc-hourly"]

function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return { ...systemClock, now: () => now, pass: (ms) => void (now += ms) }
}

const run = (
  store: DocumentStore,
  load: BarsLoader,
  clock: Clock = clockAt(NOW),
  seconds = 800
) =>
  runHistory({ store, load, clock, deadline: clock.now() + seconds * SECOND })

/** Kalshi's past: Bitcoin on the made-up days, and nothing of any other coin. */
function past(days: readonly BitcoinDay[] = MADE) {
  const asked: { series: string; to: number }[] = []
  const load: BarsLoader = ({ series, from, to }) => {
    asked.push({ series, to })
    const markets =
      series === "KXBTC15M"
        ? days.flatMap((day) => day.windows)
        : series === "KXBTCD"
          ? days.flatMap((day) => day.hourly)
          : []
    return Promise.resolve(
      markets.filter(({ closeTs }) => closeTs >= from && closeTs <= to)
    )
  }
  return { load, asked }
}
const nothing: BarsLoader = () =>
  Promise.reject(new Error("Kalshi is not to be asked."))

/** Every saved day, by its last midnight. */
async function saved(
  store: DocumentStore,
  id = LEVELS
): Promise<Map<number, MarketBars[]>> {
  const manifest = await loadDataset(store, id)
  if (!manifest) throw new Error(`${id} was not saved.`)
  const days = manifest.shards.map(async (shard) => {
    const packed = await readShard(store, manifest, shard)
    return [shard.to, unpackBars(packed ?? new Uint8Array())] as const
  })
  return new Map(await Promise.all(days))
}

/** What the job had saved before it knew of the strikes. */
async function saveOldDays(
  store: DocumentStore,
  days: readonly BitcoinDay[] = MADE
): Promise<void> {
  const lockedFrom = lockedFromAt(NOW)
  for (const [id, kind, markets] of [
    [WINDOWS, "updown", days.map(({ windows }) => windows)],
    [LEVELS, "above", days.map(({ hourly }) => hourly)],
  ] as const) {
    const shards = []
    for (const day of markets)
      if (day.length > 0) shards.push(await saveShard(store, id, day))
    await publishDataset(
      store,
      { id, title: id, kind, stepMs: MINUTE, lockedFrom, source: "Made up." },
      shards
    )
  }
  const each = (value: number) =>
    Object.fromEntries(DATASETS.map(({ id }) => [id, value]))
  const state = { through: each(NEWEST), lockedFrom: each(lockedFrom) }
  await store.write(
    "jobs/history.json",
    new TextEncoder().encode(JSON.stringify(state))
  )
}

const strikeOf = (
  days: readonly BitcoinDay[],
  closeTs: number
): number | undefined =>
  days
    .flatMap(({ windows }) => windows)
    .find((window) => window.closeTs === closeTs)?.floorStrike

describe("the strikes of the 15-minute windows in saved hours", () => {
  it("are in a new day from the start, and Kalshi is asked for nothing more", async () => {
    const store = blobLike()
    const { load, asked } = past()
    const { did } = await run(store, load)
    expect(did).toMatchObject({ strikes: {}, problem: null })
    // Once for the windows of a day and once for its levels.
    const last = asked.filter(({ to }) => to === NEWEST)
    expect(last.map(({ series }) => series)).toEqual(
      DATASETS.map(({ series }) => series)
    )
    const days = await saved(store)
    expect([...days.values()].flat()).toHaveLength(DAYS * 24 * 4)
    for (const market of [...days.values()].flat())
      expect(market.windowStrike).toBe(strikeOf(MADE, market.closeTs))
    // The windows themselves have no such field.
    const windows = [...(await saved(store, WINDOWS)).values()].flat()
    expect(windows.some((one) => "windowStrike" in one)).toBe(false)
  })

  it("are added once to the days that were saved without them, and nothing else changes", async () => {
    const store = blobLike()
    await saveOldDays(store)
    const before = await saved(store)
    const version = async () => (await loadDataset(store, LEVELS))?.info.version
    const old = await version()
    const { did, left } = await run(store, nothing)
    expect(did).toMatchObject({
      state: "up_to_date",
      days: {},
      strikes: { [LEVELS]: DAYS },
      problem: null,
    })
    expect(left).toBeNull()
    // The browser keeps days by the version of their dataset.
    expect(await version()).not.toBe(old)
    const after = await saved(store)
    expect([...after.keys()]).toEqual([...before.keys()])
    for (const [to, markets] of after)
      expect(
        markets.map(({ windowStrike, ...market }) => {
          expect(windowStrike).toBe(strikeOf(MADE, market.closeTs))
          return market
        })
      ).toEqual(before.get(to))

    // And then it is quiet: not even the lease is taken.
    const lease = async () =>
      (await store.read("jobs/leases/kalshi.json"))?.etag
    const quiet = await lease()
    const again = await run(store, nothing, clockAt(NOW + MINUTE))
    expect(again.did).toMatchObject({ state: "up_to_date", strikes: {} })
    expect(await lease()).toBe(quiet)
  })

  it("stay away from an hour whose window has no saved day, or is missing in it", async () => {
    const store = blobLike()
    const gone = BEGIN + DAY + 5 * 60 * MINUTE
    const days = MADE.map(({ windows, hourly }, day) => ({
      hourly,
      windows:
        day === 0 ? [] : windows.filter(({ closeTs }) => closeTs !== gone),
    }))
    await saveOldDays(store, days)
    expect((await run(store, nothing)).did).toMatchObject({
      state: "up_to_date",
      strikes: { [LEVELS]: DAYS - 1 },
    })
    const without = [...(await saved(store)).values()]
      .flat()
      .filter((level) => !("windowStrike" in level))
      .map(({ closeTs }) => closeTs)
    expect([...new Set(without)]).toEqual([
      ...Array.from({ length: 24 }, (_, i) => BEGIN + (i + 1) * 60 * MINUTE),
      gone,
    ])
    // Those days are finished. No later run looks for the windows again.
    expect((await readHistoryState(store)).strikes).toEqual({
      [LEVELS]: NEWEST,
    })
  })

  it("wait for a day of windows that comes later than its hours", async () => {
    const store = blobLike()
    const { load } = past()
    let isDown = true
    const late: BarsLoader = (request, ...rest) =>
      isDown && request.series === "KXBTC15M" && request.to === NEWEST
        ? Promise.reject(new Error("Kalshi did not answer."))
        : load(request, ...rest)
    const known = async () =>
      ((await saved(store)).get(NEWEST) ?? []).every(
        ({ windowStrike }) => windowStrike !== undefined
      )
    const lastDay = async () =>
      (await loadDataset(store, LEVELS))?.shards.at(-1)
    await keepNewsDays(store, NEWEST - 26 * 60 * MINUTE, [
      newsAt("cpi", NEWEST - 10 * 60 * MINUTE),
    ])
    expect((await run(store, late)).did.strikes).toEqual({})
    expect(await known()).toBe(false)
    const before = await lastDay()
    expect(before?.events).toMatchObject([{ id: "cpi" }])
    isDown = false
    const next = await run(store, late, clockAt(NOW + MINUTE))
    expect(next.did).toMatchObject({
      days: { [WINDOWS]: 1 },
      strikes: { [LEVELS]: 1 },
      problem: null,
    })
    expect(await known()).toBe(true)
    // The day is a new file now, and what was written down with it is still there.
    const after = await lastDay()
    expect(after?.name).not.toBe(before?.name)
    expect(after).toEqual({ ...before, name: after?.name, bytes: after?.bytes })
  })

  it("go on with the next run where the time was over", async () => {
    const memory = blobLike()
    await saveOldDays(memory)
    const clock = clockAt(NOW)
    // Every saved day of the levels takes twenty seconds.
    const store: DocumentStore = {
      ...memory,
      read(name) {
        if (name.startsWith(`datasets/shards/${LEVELS}/`))
          clock.pass(20 * SECOND)
        return memory.read(name)
      },
    }
    const added: number[] = []
    for (let i = 0; i < DAYS; i++) {
      const { did } = await run(store, nothing, clock, 120)
      added.push(did.strikes[LEVELS] ?? 0)
      if (did.state === "up_to_date") break
      expect(did.state).toBe("behind")
    }
    expect(added.length).toBeGreaterThan(1)
    expect(added.reduce((sum, one) => sum + one, 0)).toBe(DAYS)
  })
})
