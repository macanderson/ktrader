import { createIndexDays } from "@ktrader/live/index-days"
import { bulkRest } from "@ktrader/live/jobs/kalshi"
import { runNights } from "@ktrader/live/jobs/nights"

import { cronJob } from "../cron"

/** A coin that is new reads for one long turn in every run, and learning comes on top of it. */
export const maxDuration = 800

const rest = bulkRest()

/** Every quarter of an hour, nearly always with nothing to do: learns the numbers of the night that has just begun. */
export const GET = cronJob("nights", maxDuration, (tools) =>
  runNights({ ...tools, openIndex: (coin) => createIndexDays(rest, coin) })
)
