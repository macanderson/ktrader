import { quickRest } from "@ktrader/live/jobs/kalshi"
import { runScan } from "@ktrader/live/jobs/scan"
import { openHub } from "@ktrader/live/open-hub"

import { cronJob, readKey } from "../cron"

export const maxDuration = 60

const rest = quickRest()

/** Every five minutes: looks for the same bet at two prices, and lists the other coins' markets. */
export const GET = cronJob(maxDuration, async (tools) => {
  const key = await readKey()
  return runScan({ ...tools, openHub: () => openHub(key), rest })
})
