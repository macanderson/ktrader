import { createBarsLoader } from "@ktrader/live/bars"
import { runHistory } from "@ktrader/live/jobs/history"
import { bulkRest } from "@ktrader/live/jobs/kalshi"

import { cronJob } from "../cron"

/** A day of hourly contracts takes four and a half minutes to read, and more when Kalshi is slow. */
export const maxDuration = 800

const load = createBarsLoader(bulkRest())

/** Every quarter of an hour: adds finished days to the data that backtests run on. */
export const GET = cronJob("history", maxDuration, (tools) =>
  runHistory({ ...tools, load })
)
