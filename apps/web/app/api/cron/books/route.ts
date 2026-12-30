import { getDb, getViewer } from "@ktrader/db"
import { runBooks } from "@ktrader/live/jobs/books"
import { openAccount } from "@ktrader/live/jobs/books-account"
import { bulkRest } from "@ktrader/live/jobs/kalshi"

import { cronJob, readKey } from "../cron"

/** It may wait five minutes for its turn at Kalshi. A day takes about one. */
export const maxDuration = 800

/** For the results that Kalshi published. It holds no key. */
const rest = bulkRest()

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
