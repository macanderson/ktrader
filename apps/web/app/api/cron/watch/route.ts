import { getDb, getViewer } from "@ktrader/db"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import { runWatch } from "@ktrader/live/jobs/watch"

import { cronJob } from "../cron"

/** A sign that reads its saved days from the first one again takes minutes. A run that is cut off carries on in the next. */
export const maxDuration = 800

/**
 * Twice an hour, right after the journal is copied and while the database is awake: gives
 * the signs of the watch the rounds that the bots traded since, and the days that the
 * history job has saved.
 */
export const GET = cronJob("watch", maxDuration, async (tools) =>
  runWatch({
    ...tools,
    results: { viewer: await getViewer(), openDb: getDb, rest: quickRest() },
  })
)
