import { getDb, getViewer } from "@ktrader/db"
import { runBotRecords } from "@ktrader/live/jobs/bot-records"

import { cronJob } from "../cron"

/** The first run copies every hour since the first bot. Each one after it copies an hour. */
export const maxDuration = 300

/** Two minutes after the track, while the database is awake: copies what the bots wrote down for the lake. */
export const GET = cronJob("bot-records", maxDuration, async (tools) =>
  runBotRecords({ ...tools, viewer: await getViewer(), openDb: getDb })
)
