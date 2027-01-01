/** What the results, the experiments and the changes of the Lab show: what `lab_overview`, `experiments_list`, `experiment_read` and `changes_list` answer, for the owner as a person. */
import type { LabOverview } from "@ktrader/core/lab-overview"
import { type DocumentStore, getDb, getDocuments } from "@ktrader/db"

import { requireViewerPage } from "@/app/owner"
import {
  type LoggedChange,
  readChangeLog,
} from "@/server/capabilities/change-log"
import {
  type ExperimentsPage,
  experimentsPage,
  experimentWith,
  type RegistryContext,
  type WholeExperiment,
} from "@/server/capabilities/experiments-read"
import { overviewOf } from "@/server/capabilities/lab-overview"
import type { Answer } from "@/server/http"
import { logError } from "@/server/log"

import { type ExperimentsAsked, isVerdict, REPEATED } from "./address"

/** Experiments and changes on one page. */
const MOST = 30
/** Experiments in each group of the results. */
const MOST_RESULTS = 12

export interface ResultsAsked {
  /** Every result that held up and is not used yet, and not only the first ones. */
  isUnusedWhole: boolean
}

export interface ChangesAsked {
  before: string | null
}

export interface LabContext extends RegistryContext {
  store: DocumentStore
  now: number
}

/** What could not be read, as a sentence, or the answer. */
export type Told<T> = { ok: true; value: T } | { ok: false; problem: string }

export interface ChangesPage {
  problems: string[]
  changes: LoggedChange[]
  older: string | null
}

/** For the request at hand. Null when the account does not include what these capabilities ask for. */
export async function requestLab(): Promise<LabContext | null> {
  // `practice_bot` is what `changes_list` asks for, `backtest` what the registry does.
  const viewer =
    (await requireViewerPage("practice_bot")) &&
    (await requireViewerPage("backtest"))
  return (
    viewer && {
      viewer,
      tools: { openDb: getDb },
      caller: "person",
      store: getDocuments(),
      now: Date.now(),
    }
  )
}

const NO_ANSWER: Told<never> = {
  ok: false,
  problem:
    "The database did not answer, so the experiments are missing. Load the page again in a minute.",
}

async function told<T>(work: Promise<Answer<T>>): Promise<Told<T>> {
  try {
    const answer = await work
    return answer.ok ? answer : { ok: false, problem: answer.refusal.error }
  } catch (error) {
    logError("reading the experiment registry", error)
    return NO_ANSWER
  }
}

export const readLabResults = (
  { isUnusedWhole }: ResultsAsked,
  context: LabContext
): Promise<Told<LabOverview>> =>
  told(
    overviewOf({ now: context.now, most: MOST_RESULTS, isUnusedWhole }, context)
  )

export const readLabExperiments = (
  { text, subject, status, partOf, before }: ExperimentsAsked,
  context: LabContext
): Promise<Told<ExperimentsPage>> =>
  told(
    experimentsPage(
      {
        ...(text !== null && { text }),
        ...(subject !== null && { subject }),
        ...(partOf !== null && { partOf }),
        ...(status !== null &&
          (status === REPEATED
            ? { isRepeated: true }
            : isVerdict(status)
              ? { verdict: status }
              : { status })),
        cursor: before,
        limit: MOST,
      },
      context
    )
  )

/** `value` is null when there is no such experiment. */
export const readLabExperiment = (
  id: string,
  context: LabContext
): Promise<Told<WholeExperiment | null>> =>
  told<WholeExperiment | null>(
    experimentWith(id, context).then((answer) =>
      !answer.ok && answer.status === 404 ? { ok: true, value: null } : answer
    )
  )

export async function readLabChanges(
  { before }: ChangesAsked,
  { store, viewer, now, caller, tools }: LabContext
): Promise<ChangesPage> {
  const { page, problems } = await readChangeLog(
    { before, most: MOST },
    { store, viewer, now, caller, openDb: tools.openDb }
  )
  return { problems, changes: page.rows, older: page.next }
}
