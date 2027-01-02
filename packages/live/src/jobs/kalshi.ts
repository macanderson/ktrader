/**
 * Kalshi's public API for the scheduled jobs.
 *
 * Kalshi counts requests by address, and the jobs share theirs with the live
 * prices. So the few quick reads and the recorder's shifts (`SHIFT_PACE`) have a small
 * allowance each, and reading the past in bulk takes what Kalshi shows that it can spare
 * (`learnedPace`): it gives way at the first refusal, whichever job is refused.
 */
import { AsyncLocalStorage } from "node:async_hooks"

import { createBudget } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"

import { SHIFT_PACE } from "./record/settings"

const DAY = 86_400_000

/** What Kalshi takes from one address at once, and what it gives back a second. */
export const KALSHI_ADDRESS = { capacity: 600, perSecond: 200 }

/**
 * For reading the past in bulk. Only the holder of `KALSHI_LEASE` reads, so this pace is
 * all of its jobs together: lease.ts names them. `perSecond` is where `learnedPace` starts
 * and the least that it goes back to.
 */
export const BULK_PACE = { capacity: 100, perSecond: 20 }

/**
 * How many refusals bulk reading bears on top of its tries. Kalshi gives an address 600
 * tokens and 200 more a second, and strangers behind the same one use them too. A list of
 * markets wants 100 at once, so Kalshi can send it away many times in a row. When it
 * refuses seven of eight, one request in three hundred still fails after this many. Each
 * is at least a second apart, longer when Kalshi says so.
 * The end of a run cuts all of it off.
 */
export const BULK_PATIENCE = 40

/**
 * For the few things that cannot wait behind a day of charts: Bitcoin's last
 * hours, a result, a list of markets. The capacity is one start from nothing.
 */
export const QUICK_PACE = { capacity: 300, perSecond: 10 }

/**
 * The fastest that bulk reading ever asks: what Kalshi gives back a second, less what the
 * quick reads and the start of a shift may ask in the same second. So the jobs of one
 * process together never ask for more than Kalshi gives (`record/settings.test.ts`).
 */
export const BULK_MOST =
  KALSHI_ADDRESS.perSecond - SHIFT_PACE.burst.perSecond - QUICK_PACE.perSecond

/** A pace in tokens a second that Kalshi's own answers set. */
export interface LearnedPace {
  now: () => number
  /** Kalshi answered a bulk request. */
  answered: () => void
  /** Kalshi refused a request of this address, whoever sent it. */
  refused: () => void
}

/**
 * No fixed number sets the pace of reading the past: Kalshi's refusals teach it. (Decided on
 * 1 January 2027 by the session that leads the work. The owner had left it to the agents.) Every answer makes it a token a second faster. A refusal
 * halves it, and for a day it stays below the pace at which Kalshi refused. Not for ever:
 * strangers and our own pages use the same address, so a refusal says little about the next day.
 * It never goes below `least`. Where strangers use up an address, it stays there, and refusals
 * cost time and nothing else.
 */
export function learnedPace(
  least: number,
  most: number,
  now: () => number = Date.now
): LearnedPace {
  let pace = least
  let ceiling = most
  let refusedTs = -Infinity
  return {
    now: () => pace,
    answered() {
      if (now() - refusedTs >= DAY) ceiling = most
      pace = Math.min(ceiling, pace + 1)
    },
    refused() {
      refusedTs = now()
      ceiling = Math.max(least, Math.min(ceiling, pace - 1))
      pace = Math.max(least, pace / 2)
    },
  }
}

/** One for the process, because all of its jobs ask from one address. */
const bulkPace = learnedPace(BULK_PACE.perSecond, BULK_MOST)
/** Tokens a second that bulk reading asks for now. */
export const bulkPaceNow = bulkPace.now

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

/**
 * The `fetch` of a client whose requests are counted while `countAnswers` runs. Every answer
 * teaches `bulkPaceNow`, counted or not.
 */
export const countedFetch =
  (kind: keyof KalshiAnswers): typeof fetch =>
  async (...request) => {
    const count = asking.getStore()?.[kind]
    if (count) count.asked += 1
    const response = await fetch(...request)
    if (response.status === 429) {
      if (count) count.refused += 1
      // Signed requests come out of the account's allowance, not out of the address's.
      if (kind !== "account") bulkPace.refused()
    } else if (response.ok && kind === "bulk") bulkPace.answered()
    return response
  }

const inBulk = (
  budget: Parameters<typeof createBudget>[0],
  signal?: AbortSignal
): KalshiRest =>
  new KalshiRest({
    budget: createBudget(budget),
    patience: BULK_PATIENCE,
    fetch: countedFetch("bulk"),
    signal,
  })

/** For the jobs of the web app. Keep one for the process: everything it reads comes out of the same allowance. */
export const bulkRest = (): KalshiRest =>
  inBulk({ ...BULK_PACE, perSecondNow: bulkPaceNow })

/**
 * For the bot's server, which learns in the web app's place from the address that the bot
 * reads Kalshi from: always `BULK_PACE`. A refusal that only the bot sees teaches this process
 * nothing, so it must not find out how much there is to take. `signal` ends all of it.
 */
export const steadyBulkRest = (signal?: AbortSignal): KalshiRest =>
  inBulk(BULK_PACE, signal)

/** Keep one of these as well. */
export const quickRest = (): KalshiRest =>
  new KalshiRest({
    budget: createBudget(QUICK_PACE),
    fetch: countedFetch("quick"),
  })
