/**
 * Kalshi's public API for the scheduled jobs.
 *
 * Kalshi counts requests by address, and the jobs share theirs with the live
 * prices. So they ask slowly, below 40 tokens a second between them and the
 * recorder's shifts (`SHIFT_PACE`): a job that is behind takes a few runs more,
 * and nothing on screen has to wait for it.
 */
import { AsyncLocalStorage } from "node:async_hooks"

import { createBudget } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"

/**
 * For reading the past in bulk. Only the holder of `KALSHI_LEASE` reads, so this pace is
 * all of its jobs together: lease.ts names them.
 */
export const BULK_PACE = { capacity: 100, perSecond: 20 }

/**
 * How many refusals bulk reading bears on top of its tries. Kalshi gives an address 600
 * tokens and 200 more a second, and strangers behind the same one use them too. A list of
 * markets wants 100 at once, so Kalshi can send it away many times in a row. When it
 * refuses seven of eight, one request in three hundred still fails after this many. Each
 * is at least a second apart, longer when Kalshi says so, and the pace stays the same.
 * The end of a run cuts all of it off.
 */
export const BULK_PATIENCE = 40

/**
 * For the few things that cannot wait behind a day of charts: Bitcoin's last
 * hours, a result, a list of markets. The capacity is one start from nothing.
 */
export const QUICK_PACE = { capacity: 300, perSecond: 10 }

/** Requests of one kind. */
interface Answers {
  /** Every request that went out, the ones that were sent again too. */
  asked: number
  /** How many Kalshi refused with "too many requests". */
  refused: number
}
/**
 * What Kalshi answered one run: at the two paces above, at the one of the shifts, to the
 * signed requests for the owner's account (`books-account.ts`), and to the capabilities that
 * the shepherd uses (`apps/web/server/capabilities/tools.ts`).
 */
export type KalshiAnswers = Record<
  "bulk" | "quick" | "shift" | "account" | "capabilities",
  Answers
>

export const noAnswers = (): KalshiAnswers => ({
  bulk: { asked: 0, refused: 0 },
  quick: { asked: 0, refused: 0 },
  shift: { asked: 0, refused: 0 },
  account: { asked: 0, refused: 0 },
  capabilities: { asked: 0, refused: 0 },
})

/** Vercel runs several jobs in one process, and they share clients. This tells whose request it is. */
const asking = new AsyncLocalStorage<KalshiAnswers>()

/** Counts in `answers` what Kalshi answers to `run`, and to nothing else that runs at the same time. */
export const countAnswers = <T>(answers: KalshiAnswers, run: () => T): T =>
  asking.run(answers, run)

/** The `fetch` of a client whose requests are counted while `countAnswers` runs. Outside of it, it only fetches. */
export const countedFetch =
  (kind: keyof KalshiAnswers): typeof fetch =>
  async (...request) => {
    const count = asking.getStore()?.[kind]
    if (count) count.asked += 1
    const response = await fetch(...request)
    if (count && response.status === 429) count.refused += 1
    return response
  }

/** Keep one for the process: everything it reads comes out of the same allowance. `signal` ends all of it. */
export const bulkRest = (signal?: AbortSignal): KalshiRest =>
  new KalshiRest({
    budget: createBudget(BULK_PACE),
    patience: BULK_PATIENCE,
    fetch: countedFetch("bulk"),
    signal,
  })

/** Keep one of these as well. */
export const quickRest = (): KalshiRest =>
  new KalshiRest({
    budget: createBudget(QUICK_PACE),
    fetch: countedFetch("quick"),
  })
