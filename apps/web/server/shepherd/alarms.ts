/**
 * What rings for the shepherd: every alarm that the watch has written down, of the gap signs
 * and of the signs that read the bots, in the words of `watchNews`. An alarm keeps its id
 * for ever, so that it wakes it once.
 *
 * It reads the documents of the signs and not the news of "watch/state.json": there a
 * doubt stands beside the alarms when the owner wants to hear of it, and a doubt wakes nobody.
 */
import type { DocumentStore } from "@ktrader/db"
import { readGapSigns } from "@ktrader/live/gap-signs"
import { readResultSigns } from "@ktrader/live/result-signs"
import { watchNews } from "@ktrader/live/watch-state"

import type { WatchAlarm } from "./wake"

/** The newest alarms of the watch, oldest first: `dueWake` says which of them can wake the shepherd. */
export async function readAlarms(store: DocumentStore): Promise<WatchAlarm[]> {
  const [gaps, results] = await Promise.all([
    readGapSigns(store),
    readResultSigns(store),
  ])
  return watchNews(gaps, results, false)
}
