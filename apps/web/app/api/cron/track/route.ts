import { getDb, getViewer } from "@ktrader/db"
import { runTrack } from "@ktrader/live/jobs/track"

import { MODES_OF } from "../../../bot/side"
import { cronJob } from "../cron"

/** A few questions to the database, and one document for each month. */
export const maxDuration = 120

/** After the strategies were followed and tested: writes down how each one does with paper and with real money. */
export const GET = cronJob("track", maxDuration, async (tools) =>
  runTrack({
    ...tools,
    viewer: await getViewer(),
    openDb: getDb,
    modes: MODES_OF,
  })
)
