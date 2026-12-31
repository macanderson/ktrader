/**
 * Gives the saved days of a dataset the odds of the nightly numbers. The history job
 * (`runHistory`) calls it.
 *
 * A day that is saved now has them from the start, because the loader knows the nights.
 * This is for days from before their coin had nights, and for a day whose night came
 * late. Nothing is read from Kalshi: the prices are in the dataset, and the index is in
 * the days that the nights job keeps (`index-days.ts`).
 */
import { tradingSince } from "@ktrader/core/trading-hours"
import type { DatasetManifest, DocumentStore } from "@ktrader/db"
import type { Coin } from "@ktrader/kalshi/coins"

import { TRADING_BEFORE_MS } from "../bars"
import { minutesOf, readIndexDays } from "../index-days"
import { withNightlyOdds } from "../nightly-odds"
import { readNights } from "../nights"
import { type ChangedDays, changeSavedDays } from "./saved-days"

const DAY = 86_400_000

/** The first midnight of the days of the index that the forecasts of a day rest on: two days before it for a coin, and a week or more for a price that closes at night. */
export const indexFrom = ({ tradingHours }: Coin, dayEnd: number): number =>
  Math.floor(
    tradingSince(tradingHours, dayEnd - DAY, TRADING_BEFORE_MS) / DAY
  ) * DAY

/** Goes on after `from`: see `changeSavedDays`. A day whose index is no longer kept stays as it is. */
export async function addNightlyOdds(
  store: DocumentStore,
  coin: Coin,
  manifest: DatasetManifest,
  from: number,
  until: number,
  isOver: () => boolean
): Promise<ChangedDays> {
  const nights = (await readNights(store, coin.id))?.nights ?? []
  return changeSavedDays(
    store,
    manifest,
    from,
    until,
    isOver,
    async (markets, dayEnd) => {
      if (markets.every(({ nightly }) => nightly)) return null
      const first = indexFrom(coin, dayEnd)
      const days = await readIndexDays(store, coin.id, first, dayEnd)
      const priced =
        days &&
        withNightlyOdds(markets, minutesOf(days), nights, coin.tradingHours)
      return priced?.some(({ nightly }) => nightly) ? priced : null
    }
  )
}
