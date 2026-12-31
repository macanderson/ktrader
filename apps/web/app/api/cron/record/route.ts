import { createBudget } from "@ktrader/kalshi/budget"
import { LIVE_HOSTS } from "@ktrader/kalshi/hosts"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { countedFetch } from "@ktrader/live/jobs/kalshi"
import { readShiftMinutes } from "@ktrader/live/jobs/record/plan"
import { runRecord } from "@ktrader/live/jobs/record/record"
import { readSecondCopy } from "@ktrader/live/jobs/record/second"
import { keyProblemOf, SHIFT_PACE } from "@ktrader/live/jobs/record/settings"
import { LATEST_END, readShiftSettings, Shift } from "recorder/shift"

import { cronJob, readKey } from "../cron"

/** A shift records for eleven minutes. The rest is for its last parts and the answer. */
export const maxDuration = 800

/**
 * Only for the lists of markets, which anybody may read. It holds no key: the
 * shifts of one process share its allowance.
 */
const rest = new KalshiRest({
  budget: createBudget(SHIFT_PACE),
  fetch: countedFetch("shift"),
})

/** `cronJob` logs one line per run. What went wrong is in the shift's report and in its note in the store. */
const quiet = (): void => undefined

/**
 * Every five minutes: one shift of the recorder. It writes down order books,
 * trades, the official index and prices from Kraken and Bitstamp, and only
 * reads. See `docs/recorder-on-vercel.md`.
 */
export const GET = cronJob("record", maxDuration, async (tools) => {
  const key = await readKey()
  const settings = readShiftSettings(process.env)
  const length = readShiftMinutes(process.env)
  const { credentials } = key
  return runRecord({
    ...tools,
    keyProblem: keyProblemOf(key),
    forbidden: settings.forbidden,
    settingsProblems: [
      ...settings.problems,
      ...(length.problem === null ? [] : [length.problem]),
    ],
    minutes: length.minutes,
    latestEndMs: LATEST_END,
    oneCopyWhy: readSecondCopy(process.env).why,
    open(plan) {
      if (!credentials) throw new Error("There is no API key.")
      return new Shift({
        credentials,
        socketUrl: LIVE_HOSTS.socket,
        rest,
        store: tools.store,
        clock: tools.clock,
        random: Math.random,
        log: quiet,
        families: settings.families,
        coins: settings.coins,
        indexIds: settings.indexIds,
        verifyMs: settings.verifyMs,
        listMs: settings.listMs,
        endTs: plan.endTs,
        lastWriteTs: plan.lastWriteTs,
      })
    },
  })
})
