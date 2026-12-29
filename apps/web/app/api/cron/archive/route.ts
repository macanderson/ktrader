import { runArchive } from "@ktrader/live/jobs/archive"
import { bulkRest } from "@ktrader/live/jobs/kalshi"

import { cronJob } from "../cron"

/** A day of the hourly series takes four and a half minutes to read, and more when Kalshi is slow. */
export const maxDuration = 800

const rest = bulkRest()

/** Every hour: saves finished days of every crypto market before Kalshi forgets their minutes. */
export const GET = cronJob("archive", maxDuration, (tools) =>
  runArchive({ ...tools, rest })
)
