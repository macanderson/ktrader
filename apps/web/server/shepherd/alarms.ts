/**
 * What rings for the shepherd: the alarms that the watch has written down
 * (`@ktrader/live/gap-signs`). An alarm keeps its id for ever, so that it wakes it once.
 */
import type { DocumentStore } from "@ktrader/db"
import { readGapSigns } from "@ktrader/live/gap-signs"
import { GAP_MOVES, gapSignSeen } from "@ktrader/live/watch-state"

import type { WatchAlarm } from "./wake"

const DAY = 86_400_000

/** Follows what the sign has seen. The shepherd acts on bots, so it hears the same limits as the owner. */
const HOW_SURE = `Some alarms come by chance: how many a year all signs together aim at is the owner's choice. ${GAP_MOVES}`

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
        text: `${gapSignSeen(dataset)} ${HOW_SURE}`,
      }
    })
  )
}
