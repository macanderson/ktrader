import type { MarketBars } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import {
  listDatasets,
  loadDataset,
  loadEarlierDataset,
  publishDataset,
  readShard,
  saveShard,
  unpackBars,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { windowAt } from "../testing/fake-past"
import { DATASETS, readDatasets } from "./history"
import {
  beginningOfDataset,
  keepEarlierDay,
  loadWholeDataset,
  loadWholeDatasets,
} from "./kept-days"
import { blobLike } from "./testing/market"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const DAY = 24 * 60 * MINUTE
/** The dataset begins here. */
const FIRST = Date.UTC(2026, 9, 7)
const LOCKED_FROM = FIRST + 2 * DAY

/** The windows that closed on the UTC day that ended at `to`. */
const dayTo = (to: number): MarketBars[] =>
  Array.from({ length: DAY / WINDOW }, (_, i) =>
    windowAt(to - DAY + (i + 1) * WINDOW)
  )

/** Three days, the last one locked. */
async function begun(
  ids: readonly string[] = ["btc-15m"]
): Promise<DocumentStore> {
  const store = blobLike()
  for (const plan of DATASETS.filter(({ id }) => ids.includes(id))) {
    const shards = []
    for (const day of [1, 2, 3])
      shards.push(await saveShard(store, plan.id, dayTo(FIRST + day * DAY)))
    await publishDataset(
      store,
      {
        id: plan.id,
        title: plan.title,
        kind: plan.kind,
        stepMs: MINUTE,
        lockedFrom: LOCKED_FROM,
        source: plan.source,
      },
      shards
    )
  }
  return store
}
/** Keeps the days that ended so many days before the dataset began. */
async function keep(
  store: DocumentStore,
  ago: readonly number[],
  bars: (to: number) => MarketBars[] | null = dayTo
): Promise<void> {
  for (const days of ago) {
    const to = FIRST - days * DAY
    expect(await keepEarlierDay(store, "btc-15m", to, bars(to))).toBe(true)
  }
}
const wholeOf = async (store: DocumentStore) => {
  const [reading] = await loadWholeDatasets(store)
  if (!reading) throw new Error("no dataset")
  return reading
}

describe("the days from before a dataset began", () => {
  it("stand before its own days for whoever tests a rule", async () => {
    const store = await begun()
    const own = await loadDataset(store, "btc-15m")
    await keep(store, [0, 1])
    const { whole, isComplete } = await wholeOf(store)
    expect(whole.shards.map(({ from }) => (from - FIRST) / DAY)).toEqual([
      -2, -1, 0, 1, 2,
    ])
    expect(whole.info).toMatchObject({
      from: FIRST - 2 * DAY,
      to: FIRST + 3 * DAY,
      markets: 5 * 96,
      lockedFrom: LOCKED_FROM,
    })
    expect(whole.info.version).not.toBe(own?.info.version)
    expect(isComplete).toBe(false)
    expect(await loadWholeDataset(store, "btc-15m")).toEqual(whole)
    const packed = await readShard(store, whole, whole.shards[0]!)
    expect(unpackBars(packed ?? new Uint8Array())).toHaveLength(96)
  })

  // A bot, what it learns from, the scores and the strategies read the dataset itself.
  it("change nothing for whoever learns, scores or trades", async () => {
    const store = await begun()
    const name = "datasets/manifests/btc-15m.json"
    const [before, readings] = [
      await store.read(name),
      await readDatasets(store),
    ]
    await keep(store, [0, 1, 2])
    expect(await store.read(name)).toEqual(before)
    expect(await readDatasets(store)).toEqual(readings)
    expect(await listDatasets(store)).toHaveLength(1)

    // Nor does the history job take their files for old ones of its own.
    const own = await loadDataset(store, "btc-15m")
    if (!own) throw new Error("no dataset")
    for (const drop of [1, 2])
      await publishDataset(store, own.info, own.shards.slice(drop))
    const earlier = await loadEarlierDataset(store, "btc-15m")
    for (const shard of earlier?.shards ?? [])
      expect(await readShard(store, own, shard)).not.toBeNull()
  })

  it("count back to the first day that was not read yet, and no further", async () => {
    const store = await begun()
    await keep(store, [0, 2])
    expect((await wholeOf(store)).whole.info.from).toBe(FIRST - DAY)
    await keep(store, [1])
    expect((await wholeOf(store)).whole.info.from).toBe(FIRST - 3 * DAY)
  })

  it("tell what is missing in them", async () => {
    const store = await begun()
    await keep(store, [0], (to) => dayTo(to).slice(6))
    await keep(store, [1], () => [])
    await keep(store, [2], () => null)
    await keep(store, [3])
    const { whole } = await wholeOf(store)
    expect(whole.shards.map(({ missingEvents = 0 }) => missingEvents)).toEqual([
      0, 6, 0, 0, 0,
    ])
    expect(whole.emptyDays).toEqual([
      {
        from: FIRST - 3 * DAY,
        to: FIRST - 2 * DAY,
        missingEvents: 96,
        isUnread: true,
      },
      { from: FIRST - 2 * DAY, to: FIRST - DAY, missingEvents: 96 },
    ])
  })

  it("are complete after a week without a market, and not after a week that nobody could read", async () => {
    const week = [1, 2, 3, 4, 5, 6, 7]
    const store = await begun()
    await keep(store, [0])
    await keep(store, week, () => [])
    const { whole, isComplete } = await wholeOf(store)
    expect(isComplete).toBe(true)
    // The week before the series is no hole in it.
    expect(whole.info.from).toBe(FIRST - DAY)
    expect(whole.emptyDays).toEqual([])

    const down = await begun()
    await keep(down, [0])
    await keep(down, week, () => null)
    expect((await wholeOf(down)).isComplete).toBe(false)
  })

  it("never replace a day, and never one of the dataset's own", async () => {
    const store = await begun()
    await keep(store, [0])
    const saved = await loadEarlierDataset(store, "btc-15m")
    await keep(store, [0], (to) => dayTo(to).slice(0, 5))
    expect(await loadEarlierDataset(store, "btc-15m")).toEqual(saved)
    const own = await loadDataset(store, "btc-15m")
    expect(own && beginningOfDataset(own)).toBe(FIRST)
    for (const to of [FIRST + DAY, FIRST + 5 * DAY])
      expect(await keepEarlierDay(store, "btc-15m", to, dayTo(to))).toBe(false)
    expect(await keepEarlierDay(store, "eth-15m", FIRST, dayTo(FIRST))).toBe(
      false
    )
  })

  it("give the price levels the strikes of the windows of that day", async () => {
    const store = await begun(["btc-15m", "btc-hourly"])
    await keep(store, [0])
    const levels = dayTo(FIRST)
      .filter(({ closeTs }) => closeTs % (4 * WINDOW) === 0)
      .map((bars): MarketBars => ({ ...bars, kind: "above" }))
    expect(await keepEarlierDay(store, "btc-hourly", FIRST, levels)).toBe(true)
    const whole = await loadWholeDataset(store, "btc-hourly")
    if (!whole) throw new Error("no dataset")
    const packed = await readShard(store, whole, whole.shards[0]!)
    const saved = unpackBars(packed ?? new Uint8Array())
    expect(saved).toHaveLength(24)
    expect(saved.every(({ windowStrike }) => windowStrike === 50_000)).toBe(
      true
    )
  })
})
