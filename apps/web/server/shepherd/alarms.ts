/**
 * What rings for the shepherd: the alarms that the watch has written down
 * (`@ktrader/live/gap-signs`). An alarm keeps its id for ever, so that it wakes it once.
 */
import type { DocumentStore } from "@ktrader/db"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { readGapSigns } from "@ktrader/live/gap-signs"

import type { WatchAlarm } from "./wake"

const DAY = 86_400_000

/** "Ethereum, 15 minutes". A dataset that is in no list is named by its id. */
function contractsOf(dataset: string): string {
  const known = UPDOWN_SERIES.find((one) => one.dataset === dataset)
  return known ? `${known.coin.name}, ${known.minutes} minutes` : dataset
}

/** Every alarm that the watch still keeps, however old: `dueWake` says which of them can wake the shepherd. */
export async function readAlarms(store: DocumentStore): Promise<WatchAlarm[]> {
  const record = await readGapSigns(store)
  return Object.entries(record?.signs ?? {}).flatMap(([dataset, { alarms }]) =>
    alarms.map((place) => {
      const ts = (place + 1) * DAY
      return {
        id: `faded-gap-${dataset}-${ts}`,
        ts,
        title: "an edge may have faded",
        text: `Our odds lie closer to Kalshi's price than on days of the same kind in the weeks before (${contractsOf(dataset)}). Some alarms come by chance.`,
      }
    })
  )
}
