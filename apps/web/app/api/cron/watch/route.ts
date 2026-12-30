import { runWatch } from "@ktrader/live/jobs/watch"

import { cronJob } from "../cron"

/** A sign that reads its saved days from the first one again takes minutes. A run that is cut off carries on in the next. */
export const maxDuration = 800

/** Twice an hour, mostly with nothing to do: gives the signs of the watch the days that the history job has saved since. */
export const GET = cronJob("watch", maxDuration, runWatch)
