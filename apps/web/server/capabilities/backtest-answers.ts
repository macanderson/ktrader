/**
 * The answers of the backtests that run on the server: one document for each run, "running"
 * from its start and the whole answer from its end. So a run can go on after its request was
 * answered, and an answer that got lost on the way is read again. A second run instead would
 * count as another try. The record of runs (`lib/backtest/server/record.ts`) stays what
 * counts them, and it has the result of a run whose answer could not be kept.
 */
import type { BacktestStats, BacktestVerdict } from "@ktrader/core"
import { triesBar, type TriesBar } from "@ktrader/core/tries"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import {
  type Check,
  isBoolean,
  isCount,
  isId,
  isMoment,
  isNumber,
  isText,
  orNull,
  shape,
} from "@ktrader/db/check"
import { jsonDocument } from "@ktrader/db/documents"
import {
  sealedAfterIn,
  usedSealedBooks,
} from "@ktrader/live/jobs/backtest-history"
import { type Caller, SEALED_WORDS } from "@ktrader/live/jobs/seal"

import type { RunEnd, RunView } from "../../lib/backtest/api"
import { triesWords } from "../../lib/backtest/results"
import { readRecord } from "../../lib/backtest/server/record"
import { type Answer, isObject, type Refusal } from "../http"

import { no, yes } from "./handler"
import {
  at,
  inCents,
  plainMoney,
  plainRule,
  plainStats,
  sizesField,
} from "./plain"

/** How long after its end a run may still be putting its answer away. More than a slow write takes. */
const KEEPING_MS = 60_000

export interface RunAnswer {
  run: string
  /** The dataset whose record of runs has this one. */
  datasetId: string
  /** Runs that counted when it started, this one included. */
  tried: number
  startedTs: number
  /** Nobody works on it from then on: its function is cut off, or it broke off before. */
  cutOffTs: number
  /** What `backtest_run` answers. Null while there is no result. */
  answer: Answer<object> | null
  /** The answer has the result, and nothing of the checks yet: they are still at work. */
  isChecking: boolean
  /**
   * The same result as the Backtest page shows it, for `readJob` in `backtest-jobs.ts`, which
   * alone checks its form. No capability gives it to anybody. Missing without a result, and in
   * an answer from before 2 January 2027.
   */
  page?: unknown
}

const isAnswer: Check<Answer<object>> = (value): value is Answer<object> =>
  isObject(value) &&
  (value.ok === true
    ? isObject(value.value)
    : value.ok === false &&
      isNumber(value.status) &&
      shape<Refusal>({ reason: isText, error: isText })(value.refusal))
const isRunAnswer = shape<RunAnswer>({
  run: isId,
  datasetId: isId,
  tried: isCount,
  startedTs: isMoment,
  cutOffTs: isMoment,
  answer: orNull(isAnswer),
  isChecking: isBoolean,
  page: (value): value is unknown => true,
})

/** @param run Letters, digits and dashes: the contract of `backtest_result` lets nothing else through. */
const documentOf = (viewer: Viewer, run: string) =>
  jsonDocument(
    `${tenantFolder("backtest", viewer)}answers/${run}.json`,
    (saved) => (isRunAnswer(saved) ? saved : null)
  )

/** What is kept of a run, as it was written down. Null when there is nothing. */
export const keptAnswer = async (
  store: DocumentStore,
  viewer: Viewer,
  run: string
): Promise<RunAnswer | null> =>
  (await documentOf(viewer, run).load(store)).value

export const saveAnswer = (
  store: DocumentStore,
  viewer: Viewer,
  one: RunAnswer
): Promise<void> =>
  documentOf(viewer, one.run).save(
    store,
    // As the answer goes out over HTTP: a number that is not finite is null there.
    JSON.parse(JSON.stringify(one)) as RunAnswer
  )

/** How many runs came before, and what that many ask of this result. */
export const plainTries = (
  stats: BacktestStats,
  bar: TriesBar,
  verdict: BacktestVerdict
) => ({
  runsSoFar: bar.tries,
  neededCentsAboveZero: inCents(bar.margin),
  neededCentsHadThisBeenTheFirstRun: inCents(triesBar(stats, 1).margin),
  isAboveThat: bar.clears,
  whatTheRunsSoFarAsk: triesWords(stats, bar, verdict),
})

/** What is said of a run that is still at work. */
export const atWork = ({
  run,
  startedTs,
  cutOffTs,
}: Pick<RunAnswer, "run" | "startedTs" | "cutOffTs">): Answer<object> =>
  yes({
    state: "running",
    run,
    started: at(startedTs),
    endsBy: at(cutOffTs),
    next: "Ask backtest_result with this run in a moment. Do not start the run a second time: that would count as another try.",
  })

const brokeOff = (isLockedLook: boolean): Answer<never> =>
  no(
    409,
    "broke_off",
    isLockedLook
      ? "This look at the locked weeks broke off before it had a result. A rule gets one look, so it cannot be run again."
      : "This run broke off before it had a result, and it counts as a try. Run it again, on fewer days or without the checks when it took too long."
  )

/** What the record of runs knows of a result, in the names that the whole answer has for it. */
const fromRecord = (
  { id, rule, locked }: RunView,
  { stats, verdict, account }: Extract<RunEnd, { kind: "result" }>,
  tried: number,
  datasetId: string
): Answer<object> =>
  yes({
    state: "done",
    run: id,
    rule: plainRule(rule),
    isLockedLook: locked,
    verdict,
    ...plainTries(stats, triesBar(stats, tried), verdict),
    all: plainStats(stats),
    account: account ? plainMoney(account, datasetId) : null,
    isSaved: true,
    leftOut:
      "The whole answer could not be kept, and this is what the record of runs has. Which days were tested, the halves, the months, the checks and the rest of the account are missing.",
  })

/** A kept answer from before 1 January 2027, 12:00 UTC does not say that its sums are too large. */
const withSizesField = (
  answer: Answer<object>,
  datasetId: string
): Answer<object> =>
  answer.ok &&
  "account" in answer.value &&
  typeof answer.value.account === "object" &&
  answer.value.account !== null
    ? yes({
        ...answer.value,
        account: { ...sizesField(datasetId), ...answer.value.account },
      })
    : answer

/** The answer of a run whose sums of money rest on sealed order books. What a contract made does not. */
const withoutMoney = (answer: Answer<object> | null): Answer<object> =>
  answer?.ok
    ? yes({
        ...answer.value,
        account: SEALED_WORDS,
        ...("checks" in answer.value && { checks: SEALED_WORDS }),
      })
    : no(403, "sealed", SEALED_WORDS)

/**
 * The answer of a run: what `backtest_run` answered or would have, or how it stands. A run
 * that was cut off during its checks has the answer without them. Without a kept answer the
 * record of runs decides, so a run that has a result never passes for one that broke off.
 * An agent gets no answer of a run that read sealed days.
 */
export async function readAnswer(
  store: DocumentStore,
  viewer: Viewer,
  run: string,
  now: number,
  caller: Caller
): Promise<Answer<object>> {
  const { value } = await documentOf(viewer, run).load(store)
  if (value === null)
    return no(
      404,
      "no_run",
      "The server has no answer of a run with this id. It keeps those of backtest_run and backtest_look. What a run on the Backtest page came to is under newestRuns in backtest_setup."
    )
  const record = await readRecord(store, viewer, value.datasetId)
  const recorded =
    record === "damaged" ? undefined : record.runs.find(({ id }) => id === run)
  // The record alone says which days it read. Without it nobody knows that they were open.
  if ((recorded?.to ?? Infinity) > sealedAfterIn(value.datasetId, caller))
    return no(403, "sealed", SEALED_WORDS)
  const end = recorded?.end ?? null
  const account = end?.kind === "result" ? end.account : undefined
  if (usedSealedBooks(value.datasetId, account?.kScores?.basis?.looks, caller))
    return withoutMoney(value.answer)
  const isOver = now >= value.cutOffTs
  if (value.answer)
    return value.isChecking && !isOver
      ? atWork(value)
      : withSizesField(value.answer, value.datasetId)
  if (!isOver && (end === null || now < end.ts + KEEPING_MS))
    return atWork(value)
  if (recorded && end?.kind === "result")
    return fromRecord(recorded, end, value.tried, value.datasetId)
  if (end?.kind === "problem") return no(422, "no_result", end.problem)
  return brokeOff(recorded?.locked ?? false)
}
