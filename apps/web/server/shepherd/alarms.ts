/**
 * What rings for the shepherd: every alarm that the watch has written down, of the gap signs
 * and of the signs that read the bots, in the words of `watchNews`. An alarm keeps its id
 * for ever, so that it wakes it once.
 *
 * It reads the documents of the signs and not the news of "watch/state.json": there a
 * doubt stands beside the alarms when the owner wants to hear of it, and a doubt wakes nobody.
 * A sign that has failed its test wakes nobody either: `watchNews` leaves it out.
 */
import type { DocumentStore } from "@ktrader/db"
import { readWatchRecords } from "@ktrader/live/sign-tests"
import { watchNews } from "@ktrader/live/watch-state"

import type { WatchAlarm } from "./wake"

/** The newest alarms of the watch, oldest first: `dueWake` says which of them can wake the shepherd. */
export const readAlarms = async (
  store: DocumentStore,
  now: number
): Promise<WatchAlarm[]> => watchNews(await readWatchRecords(store), false, now)
