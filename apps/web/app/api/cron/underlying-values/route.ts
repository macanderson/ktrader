import { bulkRest } from "@ktrader/live/jobs/kalshi"
import { runUnderlyingValues } from "@ktrader/live/jobs/underlying-values"

import { cronJob } from "../cron"

/** It reads for four minutes at most, and may wait five for its turn before. */
export const maxDuration = 800

const rest = bulkRest()

/** Twice an hour: saves the prices that Kalshi settles its currency, index, yield, metal and oil contracts on. */
export const GET = cronJob("underlying-values", maxDuration, (tools) =>
  runUnderlyingValues({ ...tools, rest })
)
