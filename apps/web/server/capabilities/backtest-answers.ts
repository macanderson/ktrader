/**
 * The answers of the backtests that run on the server: one document for each run, "running"
 * from its start and the whole answer from its end. So a run can go on after its request was
 * answered, and an answer that got lost on the way is read again. A second run instead would
 * count as another try. The record of runs (`lib/backtest/server/record.ts`) stays what
 * counts them.
 */
import type { DocumentStore, Viewer } from "@ktrader/db"
import {
  type Check,
  isId,
  isMoment,
  isNumber,
  isText,
  orNull,
  shape,
} from "@ktrader/db/check"
import { jsonDocument } from "@ktrader/db/documents"

import { type Answer, isObject, type Refusal } from "../http"

import { no, yes } from "./handler"
import { at } from "./plain"

export interface RunAnswer {
  run: string
  startedTs: number
  /** The function that works on it is cut off then. */
  cutOffTs: number
  /** What `backtest_run` answers. Null while the run is at work. */
  answer: Answer<object> | null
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
  startedTs: isMoment,
  cutOffTs: isMoment,
  answer: orNull(isAnswer),
})

/** @param run Letters, digits and dashes: the contract of `backtest_result` lets nothing else through. */
const documentOf = ({ userId }: Viewer, run: string) =>
  jsonDocument(`backtest/${userId}/answers/${run}.json`, (saved) =>
    isRunAnswer(saved) ? saved : null
  )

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

/** What is said of a run that is still at work. */
export const atWork = ({
  run,
  startedTs,
  cutOffTs,
}: Omit<RunAnswer, "answer">): Answer<object> =>
  yes({
    state: "running",
    run,
    started: at(startedTs),
    endsBy: at(cutOffTs),
    next: "Ask backtest_result with this run in a moment. Do not start the run a second time: that would count as another try.",
  })

/** What is said of a run that ended without an answer. */
export const brokeOff = (): Answer<never> =>
  no(
    409,
    "broke_off",
    "This run broke off before it had a result, and it counts as a try. Run it again, on fewer days or without the checks when it took too long."
  )

/** The answer of a run: what `backtest_run` answered or would have, or how it stands. */
export async function readAnswer(
  store: DocumentStore,
  viewer: Viewer,
  run: string,
  now: number
): Promise<Answer<object>> {
  const { value } = await documentOf(viewer, run).load(store)
  if (value === null)
    return no(
      404,
      "no_run",
      "The server has no answer of a run with this id. It keeps those of backtest_run and backtest_look. What a run on the Backtest page came to is under newestRuns in backtest_setup."
    )
  if (value.answer) return value.answer
  return now < value.cutOffTs ? atWork(value) : brokeOff()
}
