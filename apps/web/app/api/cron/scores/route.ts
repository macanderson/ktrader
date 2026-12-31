import { getDb, getViewer } from "@ktrader/db"
import { runScoreStrategies } from "@ktrader/live/jobs/score-strategies"

import { cronJob } from "../cron"

/** A first pass over every strategy and dataset takes many minutes. */
export const maxDuration = 800

/** Twice an hour, mostly with nothing to do: tests every strategy again on the datasets that have a new day. */
export const GET = cronJob("scores", maxDuration, async (tools) =>
  runScoreStrategies({ ...tools, openDb: getDb, viewer: await getViewer() })
)
