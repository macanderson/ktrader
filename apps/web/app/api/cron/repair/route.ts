import { getDb } from "@ktrader/db"
import { runRepair } from "@ktrader/live/jobs/repair"

import { cronJob } from "../cron"

/** One question to the database per day it looks at. The first run looks at 45 of them. */
export const maxDuration = 120

/**
 * A minute after the journal is copied, while the database is awake: finds
 * predictions without a result and has the minute job look them up.
 */
export const GET = cronJob("repair", maxDuration, (tools) =>
  runRepair({ ...tools, openDb: getDb })
)
