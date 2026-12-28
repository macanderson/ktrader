import { createBarsLoader } from "@ktrader/live/bars"
import { runHistory } from "@ktrader/live/jobs/history"
import { bulkRest } from "@ktrader/live/jobs/kalshi"

import { cronJob } from "../cron"

/** A day of hourly contracts takes about three minutes to read. */
export const maxDuration = 300

const load = createBarsLoader(bulkRest())

/** Every quarter of an hour: adds finished days to the data that backtests run on. */
export const GET = cronJob(maxDuration, (tools) =>
  runHistory({ ...tools, load })
)
