import { getDocuments } from "@ktrader/db"
import type { Coin } from "@ktrader/kalshi/coins"
import { createBarsLoader } from "@ktrader/live/bars"
import { createIndexDays } from "@ktrader/live/index-days"
import { openEarlierBars } from "@ktrader/live/jobs/earlier-days"
import { fillEarlierDatasets } from "@ktrader/live/jobs/earlier-datasets"
import { runHistory } from "@ktrader/live/jobs/history"
import { bulkRest } from "@ktrader/live/jobs/kalshi"
import { withSavedBars } from "@ktrader/live/jobs/saved-bars"
import { createNightsOf } from "@ktrader/live/nights"

import { cronJob } from "../cron"

/** A day of hourly contracts takes more than three minutes to read, and several runs when Kalshi refuses most requests. */
export const maxDuration = 800

const rest = bulkRest()
const load = withSavedBars(
  getDocuments,
  createBarsLoader(rest, createNightsOf(getDocuments))
)
const openIndex = (coin: Coin) => createIndexDays(rest, coin)
const openBars = openEarlierBars(rest)

/**
 * Every quarter of an hour: adds finished days to the data that backtests run on. The time
 * that is left goes to the days from before each dataset began, until there are none left.
 */
export const GET = cronJob("history", maxDuration, async (tools) =>
  fillEarlierDatasets(
    { ...tools, openIndex, openBars },
    await runHistory({ ...tools, load })
  )
)
