/**
 * Gives the saved days of a dataset the odds of the nightly numbers. The history job
 * (`runHistory`) calls it while it holds the lease that keeps others off its datasets.
 *
 * A day that is saved now has them from the start, because the loader knows the nights.
 * This is for days from before their coin had nights, and for a day whose night came
 * late. Nothing is read from Kalshi: the prices are in the dataset, and the index is in
 * the days that the nights job keeps (`index-days.ts`).
 */
import type { DatasetManifest, DatasetShard, DocumentStore } from "@ktrader/db"
import { readShard, saveShard, unpackBars } from "@ktrader/db"

import { minutesOf, readIndexDays } from "../index-days"
import { withNightlyOdds } from "../nightly-odds"
import { readNights } from "../nights"
import type { Lessons } from "../trust"

const DAY = 86_400_000
/** The day itself and two before it: the forecast at the first open needs a whole day, and maintenance leaves a hole. */
export const INDEX_DAYS = 3

/** The midnight at which the day of a shard ends. */
const endOf = ({ to }: Pick<DatasetShard, "to">): number =>
  Math.ceil(to / DAY) * DAY

export interface NightlyDays {
  /** Every shard of the dataset, with the new ones in their places. */
  shards: DatasetShard[]
  /** How many are new. */
  added: number
  /** Every day that ended by then has the odds, or can never get them. */
  through: number
}

/**
 * Works through the days that ended after `from` and by `until`, oldest first, for as
 * long as `isOver` says no. A day whose index is no longer kept stays as it is.
 */
export async function addNightlyOdds(
  store: DocumentStore,
  coin: string,
  manifest: DatasetManifest,
  from: number,
  until: number,
  isOver: () => boolean
): Promise<NightlyDays> {
  const nights = (await readNights(store, coin))?.nights ?? []
  const done: NightlyDays = {
    shards: [...manifest.shards],
    added: 0,
    through: from,
  }
  for (const [at, shard] of manifest.shards.entries()) {
    const dayEnd = endOf(shard)
    if (dayEnd <= from || dayEnd > until) continue
    if (isOver()) return done
    const packed = await readShard(store, manifest, shard)
    const markets = packed ? unpackBars(packed) : []
    const days = markets.every(({ nightly }) => nightly)
      ? null
      : await readIndexDays(store, coin, dayEnd - INDEX_DAYS * DAY, dayEnd)
    const priced = days && withNightlyOdds(markets, minutesOf(days), nights)
    if (priced?.some(({ nightly }) => nightly)) {
      const saved = await saveShard(store, manifest.info.id, priced)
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
