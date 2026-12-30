/**
 * Writes the strike of the 15-minute window that closes with each hour beside the levels
 * of that hour (`MarketBars.windowStrike`), in the saved days of the hourly dataset. The
 * history job (`runHistory`) calls it. With it a ladder rule is tested on that one dataset.
 *
 * Nothing is read from Kalshi: the window is in the saved day of the same date of the
 * 15-minute dataset (`DatasetPlan.windows`). An hour whose window is not in that day stays
 * without a strike, and it is no hour of a ladder rule's test.
 */
import type { MarketBars } from "@ktrader/core"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
import type { DatasetManifest, DocumentStore } from "@ktrader/db"
import { readShard, unpackBars } from "@ktrader/db"

import { type ChangedDays, changeSavedDays, endOf } from "./saved-days"

/** The levels of the UTC day that ends at `dayEnd`, with the strikes that the saved windows of that day tell. */
export async function withStrikesOfDay(
  store: DocumentStore,
  levels: readonly MarketBars[],
  windows: DatasetManifest | null,
  dayEnd: number
): Promise<MarketBars[]> {
  const shard = windows?.shards.find((one) => endOf(one) === dayEnd)
  const packed = windows && shard && (await readShard(store, windows, shard))
  return withWindowStrikes(levels, packed ? unpackBars(packed) : [])
}

/** Goes on after `from`: see `changeSavedDays`. */
export const addWindowStrikes = (
  store: DocumentStore,
  levels: DatasetManifest,
  windows: DatasetManifest | null,
  from: number,
  until: number,
  isOver: () => boolean
): Promise<ChangedDays> =>
  changeSavedDays(store, levels, from, until, isOver, async (day, dayEnd) => {
    if (day.every(({ windowStrike }) => windowStrike !== undefined)) return null
    const known = await withStrikesOfDay(store, day, windows, dayEnd)
    return known.some((level, at) => level !== day[at]) ? known : null
  })
