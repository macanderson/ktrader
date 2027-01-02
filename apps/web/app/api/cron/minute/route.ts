import { getDocuments, getViewer } from "@ktrader/db"
import { watchExchanges } from "@ktrader/feeds/exchanges/watch"
import { createBarsLoader } from "@ktrader/live/bars"
import { createMinuteHistories } from "@ktrader/live/history"
import { bulkRest, quickRest } from "@ktrader/live/jobs/kalshi"
import { runMinute } from "@ktrader/live/jobs/minute"
import { withSavedBars } from "@ktrader/live/jobs/saved-bars"
import { createNightsOf } from "@ktrader/live/nights"
import { openHub } from "@ktrader/live/open-hub"

import { cronJob, readKey } from "../cron"

/** Learning is what takes long while it catches up. Most runs are done in twenty seconds. */
export const maxDuration = 300

/** Learning reads whole days. The odds of this minute do not wait behind it. */
const load = withSavedBars(
  getDocuments,
  createBarsLoader(bulkRest(), createNightsOf(getDocuments))
)
const rest = quickRest()
/** The job asks for the coin of its hub, so a hub of another coin gets that coin's hours. */
const history = createMinuteHistories(rest)

/** Every minute: learns from what has finished, writes the odds down and looks up results. */
export const GET = cronJob("minute", maxDuration, async (tools) => {
  const [key, viewer] = await Promise.all([readKey(), getViewer()])
  return runMinute({
    ...tools,
    openHub: (watch) => openHub({ ...key, watchExchanges: watch }),
    watchExchanges,
    rest,
    load,
    history,
    viewer,
    hasDatabase: Boolean(process.env.DATABASE_URL),
  })
})
