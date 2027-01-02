/**
 * A test that the Backtest page hands to the server, so that a long one ends although the
 * page is closed. It is `backtest_run` with `asJob`, read again as `backtest_result` reads it,
 * with two differences. It is for the person who looks at the page and not for an agent, so
 * the days are those that a test in the browser has (`Caller`). And it answers with the whole
 * result (`PageResult`), from which the page draws what it draws of a test of its own.
 * The page can open every run that the server did this way, those of agents too.
 */
import type { AccountSettings } from "@ktrader/core"
import type { EdgeFollowing } from "@ktrader/core/edge-track"
import type { MoneySizing } from "@ktrader/core/money"
import { MOST_CASH } from "@ktrader/core/units"
import {
  byKind,
  type Check,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isInteger,
  isMoment,
  listOf,
  orNull,
  shape,
} from "@ktrader/db/check"
import { isStats, isVerdict } from "@ktrader/live/result-checks"

import type { JobRequest, JobView, PageResult } from "../../lib/backtest/api"
import { readRecord } from "../../lib/backtest/server/record"
import { offersFor } from "../../lib/backtest/server/service"
import { type Answer, isObject } from "../http"

import { keptAnswer, readAnswer } from "./backtest-answers"
import { runHere } from "./backtests"
import { type Context, no, yes } from "./handler"

type Money = AccountSettings["money"]

/** No `isCount`: that ends at 2,147,483,647, which is $2,147.48 in `Micros`. */
const isWhole: Check<number> = (value): value is number =>
  isInteger(value) && value >= 0
/** As much as the form of the page takes (`checkAccount`). */
const isCash: Check<number> = (value): value is number =>
  isWhole(value) && value <= MOST_CASH

/** Its form. What the numbers may be is the engine's to say, in words, as in the browser. */
const isAccount = shape<
  Pick<AccountSettings, "start" | "mostContracts"> & { money: Money }
>({
  start: isCash,
  money: shape<Money>({
    sizing: byKind<MoneySizing>({
      kelly: { fraction: isAmount },
      percent: { percent: isAmount },
      dollars: { dollars: isCash },
      contracts: { contracts: isAmount },
    }),
    minTrade: isCash,
    maxTrade: orNull(isCash),
    edge: shape<EdgeFollowing>({
      follows: isBoolean,
      priorOrders: isWhole,
      halfLifeDays: isWhole,
    }),
  }),
  mostContracts: orNull(isAmount),
})

/** Of `start` only that it is no look at the locked weeks. `startRun` checks the rest. */
const isJobRequest = (body: unknown): body is JobRequest =>
  isObject(body) &&
  isObject(body.start) &&
  body.start.locked === false &&
  isAccount(body.account)

const isThing: Check<object> = (value): value is object => isObject(value)

/**
 * Enough of the form that the page can draw it. The rule is not looked at: it is taken from
 * the record of runs, which brings every rule into the shape of today.
 */
const isPageResult: Check<PageResult> = (value): value is PageResult =>
  shape<{ ticket: object; result: object; bar: object; isSaved: boolean }>({
    ticket: shape({
      run: shape({ id: isId }),
      tried: isCount,
      dataset: shape({ id: isId, from: isMoment, to: isMoment }),
      days: listOf(isThing),
    }),
    result: shape({
      all: isStats,
      firstHalf: isStats,
      secondHalf: isStats,
      verdict: isVerdict,
      byMonth: listOf(isThing),
      byPrice: listOf(isThing),
      bySecondsLeft: listOf(isThing),
      equity: listOf(isThing),
      trades: listOf(isThing),
      unfilled: isCount,
    }),
    bar: shape({ tries: isCount, clears: isBoolean }),
    isSaved: isBoolean,
  })(value)

const NO_JOB = no(
  404,
  "no_run",
  "The server has no result of this test. It keeps those of the tests that it ran itself."
)
const NUMBERS_ONLY = no(
  409,
  "numbers_only",
  "Only the numbers of this test were kept. They are in the list of rules tried."
)

/** Counts a run, starts it and answers at once. The run goes on without the page. */
export async function startJob(
  body: unknown,
  context: Context
): Promise<Answer<JobView>> {
  if (!isJobRequest(body))
    return no(
      400,
      "bad_request",
      "The server could not read this request. Load the page again and start the test once more."
    )
  const { money, start, mostContracts } = body.account
  const started = await runHere(
    body.start,
    { account: { start, money, mostContracts }, checks: true, asJob: true },
    context
  )
  if (!started.ok) return started
  const { run } = started.value as { run: string }
  return readJob(run, context)
}

/** How a run on the server stands, and its whole result once it is over. */
export async function readJob(
  run: string,
  { viewer, tools: { backtest } }: Context
): Promise<Answer<JobView>> {
  // The id names a document, so nothing else may be in it.
  if (!/^[\w-]{1,100}$/.test(run)) return NO_JOB
  const { store, caller } = backtest
  const answer = await readAnswer(store, viewer, run, backtest.now(), caller)
  if (!answer.ok) return answer.refusal.reason === "no_run" ? NO_JOB : answer
  const kept = await keptAnswer(store, viewer, run)
  if (kept === null) return NO_JOB
  if ("state" in answer.value && answer.value.state === "running")
    return yes({
      state: "running",
      run,
      startedTs: kept.startedTs,
      endsBy: kept.cutOffTs,
    })
  const { page } = kept
  const record = await readRecord(store, viewer, kept.datasetId)
  const recorded =
    record === "damaged" ? undefined : record.runs.find(({ id }) => id === run)
  if (!recorded || !isPageResult(page)) return NUMBERS_ONLY
  return yes({
    state: "done",
    page: {
      ...page,
      ticket: {
        ...page.ticket,
        run: recorded,
        // As they are now, for the same test with other money.
        offers: await offersFor(backtest),
      },
      result: { ...page.result, rule: recorded.rule },
    },
  })
}
