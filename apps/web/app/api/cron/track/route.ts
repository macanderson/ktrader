import { getDb, getViewer } from "@ktrader/db"
import { finishedBy } from "@ktrader/live/jobs/report"
import { runTrack } from "@ktrader/live/jobs/track"

import { logError } from "../../../../server/log"
import { refreshSharedResults } from "../../../../server/sharing/owner"
import { MODES_OF } from "../../../bot/side"
import { botTools } from "../../bot/tools"
import { cronJob } from "../cron"

/** A few questions to the database, and one document for each month. */
export const maxDuration = 120

/** How long before the end the job stops waiting for what users read. `cronJob` calls it cut off 2 seconds before. */
const ENOUGH_MS = 5_000

/** After the strategies were followed and tested: writes down how each one does with paper and with real money. */
export const GET = cronJob("track", maxDuration, async (tools) => {
  const viewer = await getViewer()
  const report = await runTrack({
    ...{ ...tools, viewer, openDb: getDb, modes: MODES_OF },
  })
  // For the users that strategies are shared with. The record above is written, and the job does not fail or run out of time over this.
  const shared = refreshSharedResults({
    ...{ viewer, openDb: getDb, now: () => Date.now() },
    bots: async () => ({
      paper: await botTools("paper", viewer),
      real: await botTools("real", viewer),
    }),
  }).catch((error: unknown) => {
    logError("writing down what the shared strategies made", error)
  })
  await finishedBy(tools.clock, tools.deadline - ENOUGH_MS, shared)
  return report
})
