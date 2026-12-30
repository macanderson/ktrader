import type { Coin } from "@ktrader/kalshi/coins"
import { createIndexDays } from "@ktrader/live/index-days"
import {
  learnEarlierDays,
  openEarlierBars,
} from "@ktrader/live/jobs/earlier-days"
import { bulkRest } from "@ktrader/live/jobs/kalshi"
import { runNights } from "@ktrader/live/jobs/nights"

import { cronJob } from "../cron"

/** A coin that is new reads for one long turn in every run, and learning comes on top of it. */
export const maxDuration = 800

const rest = bulkRest()
const openIndex = (coin: Coin) => createIndexDays(rest, coin)
const openBars = openEarlierBars(rest)

/**
 * Every quarter of an hour: learns the numbers of the night that has just begun, nearly
 * always with nothing to do. The time that is left goes to the days from before learning
 * began, until there are none left.
 */
export const GET = cronJob("nights", maxDuration, async (tools) => {
  const report = await runNights({ ...tools, openIndex })
  return learnEarlierDays({ ...tools, openIndex, openBars }, report)
})
