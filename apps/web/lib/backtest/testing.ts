/**
 * Made-up data for the tests of the Backtest page. Nothing in the app imports
 * this, and none of the numbers is market data.
 */
import type { MarketBars } from "@ktrader/core"
import { fairMarkets } from "@ktrader/core/sim/testing"
import type { DatasetManifest, DocumentStore, EmptyDay } from "@ktrader/db"
import {
  addToEarlierDataset,
  memoryStore,
  publishDataset,
  saveShard,
} from "@ktrader/db"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const LIFE = 15 * MINUTE

export interface SampleDays {
  /** The first UTC day, at midnight. */
  firstDay: number
  days: number
  /** 15-minute markets on each day, 96 at most. */
  perDay: number
  seed?: number
  /** With odds of our own that are better than the prices. Without any when it is left out. */
  withOdds?: boolean
  /** The same odds by the numbers of each night too, which ktrader's newest strategies trade by. */
  withNightlyOdds?: boolean
}

/** How far our odds lean from the price toward the result. */
const LEAN = 0.2
/** The same for the numbers of each night: ktrader's strategies buy favorites by them, and there is less left to lean. */
const NIGHTLY_LEAN = 0.5

/**
 * Made-up odds of ours that already know a little of the result. So a rule that learns
 * how far to trust them has something to learn and to trade.
 */
const knowingOdds = (
  { bid, ask, result }: MarketBars,
  lean: number
): Uint16Array => {
  const target = result === "yes" ? 9_900 : 100
  return bid.map((price, bar) => {
    const middle = (price + (ask[bar] ?? price)) / 2
    return Math.round(middle + lean * (target - middle))
  })
}

/**
 * 15-minute markets in which every price is fair, the same number on each UTC
 * day, grouped by the day they close in. A market closes at a quarter of an
 * hour, the last one of a day at its last midnight.
 */
export function sampleDays({
  firstDay,
  days,
  perDay,
  seed = 7,
  withOdds = false,
  withNightlyOdds = false,
}: SampleDays): MarketBars[][] {
  const markets = fairMarkets({
    seed,
    count: days * perDay,
    bars: LIFE / MINUTE,
    stepMs: MINUTE,
  })
  return Array.from({ length: days }, (_, day) =>
    markets.slice(day * perDay, (day + 1) * perDay).map((market, slot) => {
      const closeTs = firstDay + (day + 1) * DAY - (perDay - 1 - slot) * LIFE
      return {
        ...market,
        openTs: closeTs - LIFE,
        closeTs,
        ...(withOdds && { odds: knowingOdds(market, LEAN) }),
        ...(withNightlyOdds && {
          nightly: {
            odds: knowingOdds(market, NIGHTLY_LEAN),
            expectedMove: market.expectedMove,
            lastWindowSd: market.lastWindowSd,
          },
        }),
      }
    })
  )
}

export const SAMPLE_DATASET = "sample-15m"

/** Saves these days as a dataset of their kind, whose days that end after `lockedFrom` are locked. */
export async function publishSample(
  store: DocumentStore,
  days: readonly MarketBars[][],
  lockedFrom: number,
  id = SAMPLE_DATASET,
  /** How many events a day lacks, by its place in the list. The others lack none. */
  missingEvents: Readonly<Record<number, number>> = {},
  /** Days that nothing came back for. They are not in `days`. */
  emptyDays: readonly EmptyDay[] = []
): Promise<DatasetManifest> {
  const kind = days.flat()[0]?.kind ?? "updown"
  const shards = []
  for (const [at, markets] of days.entries())
    shards.push({
      ...(await saveShard(store, id, markets)),
      missingEvents: missingEvents[at] ?? 0,
    })
  return publishDataset(
    store,
    {
      id,
      title: kind === "updown" ? "Sample contracts" : "Sample hourly levels",
      kind,
      stepMs: MINUTE,
      lockedFrom,
      source: "Made up for a test.",
    },
    shards,
    emptyDays
  )
}

/** A store that keeps its documents in memory and says that it is file storage. */
export const sampleStore = (): DocumentStore => ({
  ...memoryStore(),
  kind: "folder",
})

/** Adds days from before a published sample began. They have to end where it begins. */
export async function publishEarlierSample(
  store: DocumentStore,
  { info }: DatasetManifest,
  days: readonly MarketBars[][]
): Promise<void> {
  const shards = []
  for (const day of days) shards.push(await saveShard(store, info.id, day))
  await addToEarlierDataset(store, info, shards, [], (a, b) => a.to === b.to)
}
