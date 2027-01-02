import { getDb } from "@ktrader/db"
import { runOddsSkill } from "@ktrader/live/jobs/odds-skill"

import { cronJob } from "../cron"

/** One day of the journal takes seconds. The first run has four weeks of them. */
export const maxDuration = 300

/** Once an hour, mostly with nothing to do: scores the odds of the day that ended against Kalshi's prices. */
export const GET = cronJob("odds-skill", maxDuration, (tools) =>
  runOddsSkill({ ...tools, openDb: getDb })
)
