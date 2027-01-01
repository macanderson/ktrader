/** What the Research pages show: what `experiments_list`, `experiment_read` and `changes_list` answer, for the owner as a person. */
import { type DocumentStore, getDb, getDocuments } from "@ktrader/db"

import {
  type LoggedChange,
  readChangeLog,
} from "../../server/capabilities/change-log"
import {
  type ExperimentsPage,
  experimentsPage,
  experimentWith,
  type RegistryContext,
  type WholeExperiment,
} from "../../server/capabilities/experiments-read"
import type { Answer } from "../../server/http"
import { logError } from "../../server/log"
import { requireViewerPage } from "../owner"

import { type ExperimentsAsked, REPEATED } from "./address"

/** Experiments and changes on one page. */
const MOST = 30

export interface ChangesAsked {
  before: string | null
}

export interface ResearchContext extends RegistryContext {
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
export async function requestResearch(): Promise<ResearchContext | null> {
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

export const readResearchExperiments = (
  { text, subject, status, partOf, before }: ExperimentsAsked,
  context: ResearchContext
): Promise<Told<ExperimentsPage>> =>
  told(
    experimentsPage(
      {
        ...(text !== null && { text }),
        ...(subject !== null && { subject }),
        ...(partOf !== null && { partOf }),
        ...(status === REPEATED
          ? { isRepeated: true }
          : status !== null && { status }),
        cursor: before,
        limit: MOST,
      },
      context
    )
  )

/** `value` is null when there is no such experiment. */
export const readResearchExperiment = (
  id: string,
  context: ResearchContext
): Promise<Told<WholeExperiment | null>> =>
  told<WholeExperiment | null>(
    experimentWith(id, context).then((answer) =>
      !answer.ok && answer.status === 404 ? { ok: true, value: null } : answer
    )
  )

export async function readResearchChanges(
  { before }: ChangesAsked,
  { store, viewer, now, caller, tools }: ResearchContext
): Promise<ChangesPage> {
  const { page, problems } = await readChangeLog(
    { before, most: MOST },
    { store, viewer, now, caller, openDb: tools.openDb }
  )
  return { problems, changes: page.rows, older: page.next }
}
