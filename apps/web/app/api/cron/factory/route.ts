import { getDb } from "@ktrader/db"
import { runFactory } from "@ktrader/live/jobs/factory"

import { cronJob } from "../cron"

/** A few questions to the database and some rows. */
export const maxDuration = 120

/** Every five minutes, a third of a lease: gives the tickets of dead workers to others. It does nothing until it is on. */
export const GET = cronJob("factory", maxDuration, async (tools) =>
  runFactory({ ...tools, openDb: getDb })
)
