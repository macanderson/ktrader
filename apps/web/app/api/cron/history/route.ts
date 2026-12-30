import { getDocuments } from "@ktrader/db"
import { createBarsLoader } from "@ktrader/live/bars"
import { runHistory } from "@ktrader/live/jobs/history"
import { bulkRest } from "@ktrader/live/jobs/kalshi"
import { withSavedBars } from "@ktrader/live/jobs/saved-bars"
import { createNightsOf } from "@ktrader/live/nights"

import { cronJob } from "../cron"

/** A day of hourly contracts takes more than three minutes to read, and several runs when Kalshi refuses most requests. */
export const maxDuration = 800

const load = withSavedBars(
  getDocuments,
  createBarsLoader(bulkRest(), createNightsOf(getDocuments))
)

/** Every quarter of an hour: adds finished days to the data that backtests run on. */
export const GET = cronJob("history", maxDuration, (tools) =>
  runHistory({ ...tools, load })
)
