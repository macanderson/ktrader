/**
 * Kalshi's public API for the scheduled jobs.
 *
 * Kalshi counts requests by address, and the jobs share theirs with the live
 * prices. So they ask slowly, below 40 tokens a second between them and the
 * recorder's shifts (`SHIFT_PACE`): a job that is behind takes a few runs more,
 * and nothing on screen has to wait for it.
 */
import { createBudget } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"

/**
 * For reading the past in bulk: learning, the datasets and the archive. Only the
 * holder of `KALSHI_LEASE` reads, so this pace is all of them together.
 */
export const BULK_PACE = { capacity: 100, perSecond: 20 }

/**
 * How many refusals bulk reading bears on top of its tries. Kalshi gives an address 600
 * tokens and 200 more a second, and strangers behind the same one use them too. A list of
 * markets wants 100 at once, so Kalshi can send it away several times in a row, and a day
 * that is given up for that has to be read all over again.
 */
export const BULK_PATIENCE = 8

/**
 * For the few things that cannot wait behind a day of charts: Bitcoin's last
 * hours, a result, a list of markets. The capacity is one start from nothing.
 */
export const QUICK_PACE = { capacity: 300, perSecond: 10 }

/** Keep one for the process: everything it reads comes out of the same allowance. `signal` ends all of it. */
export const bulkRest = (signal?: AbortSignal): KalshiRest =>
  new KalshiRest({
    budget: createBudget(BULK_PACE),
    patience: BULK_PATIENCE,
    signal,
  })

/** Keep one of these as well. */
export const quickRest = (): KalshiRest =>
  new KalshiRest({ budget: createBudget(QUICK_PACE) })
