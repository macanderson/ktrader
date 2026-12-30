/**
 * Goes through the saved days of a dataset, for whatever a day gets after it was saved:
 * the odds of the nightly numbers (`nightly-days.ts`) and the strikes of the 15-minute
 * windows (`window-strikes.ts`). The history job does it while it holds the lease that
 * keeps others off its datasets, and publishes the days that changed.
 */
import type { MarketBars } from "@ktrader/core"
import type { DatasetManifest, DatasetShard, DocumentStore } from "@ktrader/db"
import { readShard, saveShard, unpackBars } from "@ktrader/db"

import type { Lessons } from "../trust"

const DAY = 86_400_000

/**
 * The UTC day that a close at `ts` belongs to, in days since 1970. A saved day holds
 * the markets that close after its midnight and by the next (`jobs/history.ts`), so a
 * close at a midnight belongs to the day that ends there.
 */
export const dayOfClose = (ts: number): number => Math.ceil(ts / DAY) - 1

/** The midnight at which the day of a shard ends. */
export const endOf = ({ to }: Pick<DatasetShard, "to">): number =>
  (dayOfClose(to) + 1) * DAY

export interface ChangedDays {
  /** Every shard of the dataset, with the new ones in their places. */
  shards: DatasetShard[]
  /** How many are new. */
  added: number
  /** Every day that ended by then was looked at. */
  through: number
}

/**
 * Works through the days that ended after `from` and by `until`, oldest first, for as
 * long as `isOver` says no.
 *
 * @param change The markets of a day as they are to be saved, or null to leave the day as it is.
 */
export async function changeSavedDays(
  store: DocumentStore,
  manifest: DatasetManifest,
  from: number,
  until: number,
  isOver: () => boolean,
  change: (
    markets: readonly MarketBars[],
    dayEnd: number
  ) => Promise<readonly MarketBars[] | null>
): Promise<ChangedDays> {
  const done: ChangedDays = {
    shards: [...manifest.shards],
    added: 0,
    through: from,
  }
  for (const [at, shard] of manifest.shards.entries()) {
    const dayEnd = endOf(shard)
    if (dayEnd <= from || dayEnd > until) continue
    if (isOver()) return done
    const packed = await readShard(store, manifest, shard)
    const changed = packed && (await change(unpackBars(packed), dayEnd))
    if (changed) {
      const saved = await saveShard(store, manifest.info.id, changed)
      done.shards[at] = { ...shard, ...saved }
      done.added += 1
    }
    done.through = dayEnd
  }
  done.through = until
  return done
}

/** The markets of a dataset, day by day, oldest first. */
export async function* savedDays(
  store: DocumentStore,
  manifest: DatasetManifest
): AsyncGenerator<Lessons> {
  for (const shard of manifest.shards) {
    const packed = await readShard(store, manifest, shard)
    if (packed) yield { bars: unpackBars(packed), through: endOf(shard) }
  }
}
