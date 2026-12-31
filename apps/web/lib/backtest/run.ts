/**
 * One run, as it happens inside the worker: loads the days the server allowed,
 * a few at a time, replays the rule with `runBacktest` and works out what the
 * tries so far ask of the result. Every number is the engine's.
 */
import type { AccountSettings, BacktestResult, MarketBars } from "@ktrader/core"
import { calendarOf } from "@ktrader/core/live/calendar"
import { hasNightlyOdds } from "@ktrader/core/pricing/nightly"
import { backtestProblem, runBacktest } from "@ktrader/core/sim/backtest"
import type { BacktestInput } from "@ktrader/core/sim/backtest"
import { triesBar, verdictAfterTries } from "@ktrader/core/tries"
import { unpackBars } from "@ktrader/db/bars"

import type { DayView, RunTicket } from "./api"
import { postChecks } from "./checks-run"
import type { FromWorker } from "./messages"
import {
  nightlyDaysOf,
  nightlyDaysWords,
  strikeDaysOf,
  strikeDaysWords,
} from "./nights"

/** Days asked for at once: enough to keep a fast line busy, and few enough for a phone. */
const AT_ONCE = 3

export interface RunTools {
  /** One day's packed markets. Rejects with a sentence for the owner. */
  loadDay(day: DayView): Promise<Uint8Array>
  /**
   * What it gives back after `done` is waited for before the checks start: they keep this
   * thread busy, so a result that is not written down by then waits for them.
   */
  post(message: FromWorker): unknown
  /** Whether to go on after the result and say how far it can be trusted, as `checks`. */
  checks?: boolean
}

const wordsOf = (error: unknown, otherwise: string): string =>
  error instanceof Error && error.message !== "" ? error.message : otherwise

function unpack(packed: Uint8Array): MarketBars[] {
  try {
    return unpackBars(packed)
  } catch {
    throw new Error("A day of the data arrived damaged. Start the run again.")
  }
}

/** Never rejects while `post` does not: whatever goes wrong is posted as `failed`. */
export async function runTicket(
  ticket: RunTicket,
  account: AccountSettings,
  { loadDay, post, checks = false }: RunTools
): Promise<void> {
  const { run, days, dataset, tried } = ticket
  const runId = run.id
  const total = days.reduce((sum, day) => sum + day.bytes, 0)
  const byDay = new Array<MarketBars[]>(days.length)
  let loaded = 0
  let done = 0
  let next = 0
  let failed = false
  const progress = (): void => {
    if (failed) return
    post({
      type: "loading",
      runId,
      loaded,
      total,
      days: done,
      ofDays: days.length,
    })
  }

  async function loadNext(): Promise<void> {
    for (let at = next++; at < days.length; at = next++) {
      const day = days[at]
      if (!day) return
      byDay[at] = unpack(await loadDay(day))
      loaded += day.bytes
      done += 1
      progress()
    }
  }

  const fail = (problem: string): void => {
    failed = true
    post({ type: "failed", runId, problem })
  }

  progress()
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, loadNext))
  } catch (error) {
    // The others stop asking for more, and say nothing after this.
    next = days.length
    return fail(
      wordsOf(
        error,
        "A day of the data could not be loaded. Check the connection and start the run again."
      )
    )
  }

  post({ type: "running", runId })
  const loadedMarkets = byDay.flat()
  const isTested = ({ closeTs }: MarketBars): boolean =>
    closeTs > dataset.lockedFrom === run.locked
  const nights = nightlyDaysOf(run.rule, loadedMarkets.filter(isTested))
  const fewerNights = nights && nightlyDaysWords(nights)
  if (nights?.ready === 0 && fewerNights) return fail(fewerNights)
  const markets = nights ? loadedMarkets.filter(hasNightlyOdds) : loadedMarkets
  const strikes = strikeDaysOf(run.rule, markets.filter(isTested))
  const fewerDays = [fewerNights, strikes && strikeDaysWords(strikes)]
    .filter((words) => words !== null)
    .join(" ")
  let input: BacktestInput
  let result: BacktestResult
  let noMoney: string | undefined
  try {
    const tested = markets.filter(isTested)
    // A size that this data cannot give must not cost the result of a rule that runs without it.
    // What is wrong with the rule itself is said first, by the engine.
    const canRun = backtestProblem(run.rule, tested) === null
    if (canRun)
      noMoney = backtestProblem(run.rule, tested, account) ?? undefined
    input = {
      rule: run.rule,
      reaction: run.reaction,
      dataset,
      markets,
      calendar: calendarOf(days),
      locked: run.locked,
      tried,
      account:
        canRun && noMoney === undefined
          ? { ...account, offers: ticket.offers }
          : undefined,
    }
    result = runBacktest(input)
  } catch (error) {
    return fail(wordsOf(error, "The rule could not be replayed on this data."))
  }
  const bar = triesBar(result.all, tried)
  await post({
    type: "done",
    runId,
    result: { ...result, verdict: verdictAfterTries(result.verdict, bar) },
    bar,
    ...(noMoney !== undefined && { noMoney }),
    ...(fewerDays !== "" && { fewerDays }),
  })
  if (checks) await postChecks(runId, input, post)
}
