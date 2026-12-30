/**
 * Gives the saved days of a dataset the odds of the nightly numbers. The history job
 * (`runHistory`) calls it.
 *
 * A day that is saved now has them from the start, because the loader knows the nights.
 * This is for days from before their coin had nights, and for a day whose night came
 * late. Nothing is read from Kalshi: the prices are in the dataset, and the index is in
 * the days that the nights job keeps (`index-days.ts`).
 */
import type { DatasetManifest, DocumentStore } from "@ktrader/db"

import { minutesOf, readIndexDays } from "../index-days"
import { withNightlyOdds } from "../nightly-odds"
import { readNights } from "../nights"
import { type ChangedDays, changeSavedDays } from "./saved-days"

const DAY = 86_400_000
/** The day itself and two before it: the forecast at the first open needs a whole day, and maintenance leaves a hole. */
export const INDEX_DAYS = 3

/** Goes on after `from`: see `changeSavedDays`. A day whose index is no longer kept stays as it is. */
export async function addNightlyOdds(
  store: DocumentStore,
  coin: string,
  manifest: DatasetManifest,
  from: number,
  until: number,
  isOver: () => boolean
): Promise<ChangedDays> {
  const nights = (await readNights(store, coin))?.nights ?? []
  return changeSavedDays(
    store,
    manifest,
    from,
    until,
    isOver,
    async (markets, dayEnd) => {
      if (markets.every(({ nightly }) => nightly)) return null
      const first = dayEnd - INDEX_DAYS * DAY
      const days = await readIndexDays(store, coin, first, dayEnd)
      const priced = days && withNightlyOdds(markets, minutesOf(days), nights)
      return priced?.some(({ nightly }) => nightly) ? priced : null
    }
  )
}
