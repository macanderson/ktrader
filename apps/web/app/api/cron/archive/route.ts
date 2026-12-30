import { runArchive } from "@ktrader/live/jobs/archive"
import { bulkRest } from "@ktrader/live/jobs/kalshi"

import { cronJob } from "../cron"

/** A day of the largest series takes more than three minutes to read, and several runs when Kalshi refuses most requests. */
export const maxDuration = 800

const rest = bulkRest()

/** Every quarter of an hour: saves finished days of every crypto market before Kalshi forgets their minutes. */
export const GET = cronJob("archive", maxDuration, (tools) =>
  runArchive({ ...tools, rest })
)
