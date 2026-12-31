/**
 * `underlying_values_list`: which days of which underlying the job `underlying-values`
 * has saved. It never gives a value: those are for the owner's studies alone
 * (`@ktrader/live/underlying-values`).
 */
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"
import {
  firstDayOf,
  hasAllOf,
  readUnderlyingsKept,
} from "@ktrader/live/underlyings-kept"

import { type Readers, yes } from "./handler"
import { at } from "./plain"

export const underlyingReaders: Pick<Readers, "underlying_values_list"> = {
  underlying_values_list: async (_, { tools }) => {
    const { kept } = await readUnderlyingsKept(tools.store)
    return yes({
      underlyings: UNDERLYING_CHARTS.map((row) => {
        const own = kept[row.id]
        return {
          id: row.id,
          name: row.name,
          source: row.source,
          every: row.seconds === null ? "minute" : "second",
          // All null and empty before the first run has come to it.
          firstDay: own ? firstDayOf(row, own) : null,
          lastDay: own?.to ?? null,
          openDays: Object.keys(own?.open ?? {}).sort(),
          daysWithoutPrices: own?.empty ?? [],
          oldestPrice: at(own?.firstTs ?? null),
          newestPrice: at(own?.newestTs ?? null),
          isGoingBack: own ? !hasAllOf(row, own) : true,
        }
      }),
    })
  },
}
