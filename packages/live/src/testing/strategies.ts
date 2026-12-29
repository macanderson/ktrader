/** Made-up results of strategies, saved the way the nightly job saves them. None of the numbers is market data. */
import { newYorkDay } from "@ktrader/core"
import type { DayTally } from "@ktrader/core/sim/stats"
import { CONTRACT } from "@ktrader/core/units"
import type { DocumentStore, Viewer } from "@ktrader/db"

import type { PastSeries } from "../bars"
import { CALCULATION, documentOf, type StrategiesRecord } from "../strategies"

const DAY = 86_400_000

/**
 * The last `days` days before `now` with `trades` trades each, one contract at a time.
 * Every contract cost `price`, and `wins(day)` of the day's trades won.
 */
export const sampleDays = (
  now: number,
  days: number,
  trades: number,
  price: number,
  wins: (day: number) => number
): DayTally[] =>
  Array.from({ length: days }, (_, n) => {
    const won = wins(n)
    const fee = 100
    return {
      day: newYorkDay(now - (days - n) * DAY),
      trades,
      markets: trades,
      wins: won,
      losses: trades - won,
      qty: trades * CONTRACT,
      squares: trades * CONTRACT ** 2,
      worstLoss: price + fee,
      paid: trades * price * CONTRACT,
      fees: trades * fee * CONTRACT,
      pnl: (won * 10_000 - trades * (price + fee)) * CONTRACT,
    }
  })

/** Writes a record in place of whatever is there. */
export async function saveStrategies(
  store: DocumentStore,
  viewer: Viewer,
  series: PastSeries,
  record: StrategiesRecord
): Promise<void> {
  const document = documentOf(viewer, series)
  const { etag } = await document.load(store)
  await document.replace(store, { calculation: CALCULATION, ...record }, etag)
}
