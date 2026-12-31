/**
 * Made-up saved days for the tests of the gap signs: finished 15-minute markets with a
 * gap that a test sets, a sign small enough to follow by hand, and a store that holds
 * the days as the history job saves them.
 */
import type { MarketBars } from "@ktrader/core"
import { barsFrom } from "@ktrader/core/sim/testing"
import type { Row } from "@ktrader/core/sim/testing"
import type { DaySignRule } from "@ktrader/core/watch/day-sign"
import type { DatasetShard, DocumentStore, EmptyDay } from "@ktrader/db"
import { publishDataset, saveShard } from "@ktrader/db"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"

import { startSavedGapSign, takeGapDay } from "../gap-signs"
import type { GapSignPlan, SavedGapSign } from "../gap-signs"

export const MINUTE = 60_000
export const DAY = 86_400_000
/** Midnight UTC of the first made-up day: ten days before the first day that the signs score as they are set. */
export const BEGIN = Date.UTC(2026, 11, 20)

/** The made-up day `day`, in days since 1970. */
export const placeAt = (day: number): number => BEGIN / DAY + day

/** A 15-minute window in which Kalshi says 50% and we say `ours` percent in every minute. */
export const still = (
  openTs: number,
  ours: number,
  changes: Partial<MarketBars> = {}
): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, (): Row => [49.5, 50.5]),
    {
      ticker: `MADE-UP-${openTs}`,
      openTs,
      odds: new Uint16Array(15).fill(Math.round(ours * 100)),
      expectedMove: 0.0015,
      ...changes,
    }
  )

/**
 * The markets of the made-up day `day`: one where we agree with the price and one where
 * we say `ours` percent. They give 26 gaps, enough to be read, and the further `ours`
 * is from 50, the further the gaps spread.
 */
export const dayOf = (
  day: number,
  ours: number,
  changes: Partial<MarketBars> = {}
): MarketBars[] => [
  still(BEGIN + day * DAY, 50, changes),
  still(BEGIN + day * DAY + 15 * MINUTE, ours, changes),
]

/** Days whose gaps spread the same, give or take a little that depends on the day. */
export const steady = (days: number, from = 0): MarketBars[][] =>
  Array.from({ length: days }, (_, at) =>
    dayOf(from + at, 70 + ((7 * (from + at)) % 5))
  )

/** A sign small enough to follow by hand: three days fill its past, and a day is compared with the eight before it. */
export const SMALL: DaySignRule = {
  windowDays: 8,
  gapDays: 0,
  leastSame: 1,
  fillDays: 3,
  step: 0.001,
  side: "down",
  runLength: 100,
  seed: 1,
}

/** A small sign for `dataset` that scores from the made-up day `firstDay` on. Null: it has not begun. */
export const planOf = (
  dataset: string,
  firstDay: number | null = 0,
  sign: Partial<DaySignRule> = {}
): GapSignPlan => ({
  series:
    UPDOWN_SERIES.find((one) => one.dataset === dataset)?.series ?? dataset,
  dataset,
  coin: dataset,
  rule: {
    sign: { ...SMALL, ...sign },
    leastGaps: 20,
    firstPlace: firstDay === null ? null : placeAt(firstDay),
  },
})

/** What a sign comes to when it takes these days one by one, the first of them being the made-up day `from`. */
export function signAfter(
  plan: GapSignPlan,
  days: readonly (readonly MarketBars[])[],
  from = 0
): SavedGapSign {
  let saved = startSavedGapSign()
  for (const [at, markets] of days.entries()) {
    const next = takeGapDay(plan, saved, placeAt(from + at), markets)
    if (!next) throw new Error(`The sign refused the made-up day ${from + at}.`)
    saved = next
  }
  return saved
}

/**
 * Saves these days as the history job does, the first of them being the made-up day
 * `from`: a shard for each day with markets, and a day without is written down as
 * empty. Says in "jobs/history.json" that the first `through` of them are in.
 */
export async function saveDays(
  store: DocumentStore,
  dataset: string,
  days: readonly (readonly MarketBars[])[],
  { from = 0, through = days.length }: { from?: number; through?: number } = {}
): Promise<void> {
  const shards: DatasetShard[] = []
  const emptyDays: EmptyDay[] = []
  for (const [at, markets] of days.entries()) {
    const start = BEGIN + (from + at) * DAY
    if (markets.length > 0)
      shards.push(await saveShard(store, dataset, markets))
    else emptyDays.push({ from: start, to: start + DAY, missingEvents: 96 })
  }
  await publishDataset(
    store,
    {
      id: dataset,
      title: dataset,
      kind: "updown",
      stepMs: MINUTE,
      lockedFrom: BEGIN + (from + days.length) * DAY,
      source: "Made up for a test.",
    },
    shards,
    emptyDays
  )
  await sayThrough(store, dataset, from + through)
}

/** Says in "jobs/history.json" that every made-up day before `day` is in for `dataset`. */
export async function sayThrough(
  store: DocumentStore,
  dataset: string,
  day: number
): Promise<void> {
  const found = await store.read("jobs/history.json")
  const before = found
    ? (JSON.parse(new TextDecoder().decode(found.body)) as {
        through?: Record<string, number>
      })
    : null
  await store.write(
    "jobs/history.json",
    JSON.stringify({
      through: { ...before?.through, [dataset]: BEGIN + day * DAY },
      lockedFrom: {},
    })
  )
}
