import { getDb, getViewer } from "@ktrader/db"
import { openAccount, runBooks } from "@ktrader/live/jobs/books"
import { quickRest } from "@ktrader/live/jobs/kalshi"

import { cronJob, readKey } from "../cron"

/** A week of the account and of results on the first run. After that a day, or nothing. */
export const maxDuration = 300

/** For the results that Kalshi published. It holds no key. */
const rest = quickRest()

/**
 * Every hour: compares each day that is over with the account at Kalshi, and on paper
 * with the results that Kalshi published. Most runs find nothing to do. It only reads.
 */
export const GET = cronJob("books", maxDuration, async (tools) => {
  const [key, viewer] = await Promise.all([readKey(), getViewer()])
  return runBooks({
    ...tools,
    openDb: getDb,
    viewer,
    rest,
    account: openAccount(key, process.env),
  })
})
