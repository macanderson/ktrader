import { runArchive } from "@ktrader/live/jobs/archive"
import { bulkRest } from "@ktrader/live/jobs/kalshi"

import { cronJob } from "../cron"

export const maxDuration = 300

const rest = bulkRest()

/** Every hour: saves finished days of every crypto market before Kalshi forgets their minutes. */
export const GET = cronJob(maxDuration, (tools) =>
  runArchive({ ...tools, rest })
)
