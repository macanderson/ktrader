import { getDb, getViewer } from "@ktrader/db"
import { runSearch } from "@ktrader/live/search/loop"

import { cronJob } from "../cron"

/** A round computes for minutes and rests as long in between. What is left goes on with the next run. */
export const maxDuration = 800

/** Twice an hour, mostly with nothing to do: carries the search for strategies on, when it is on (`docs/search.md`). */
export const GET = cronJob("search", maxDuration, async (tools) =>
  runSearch({ ...tools, openDb: getDb, viewer: await getViewer() })
)
