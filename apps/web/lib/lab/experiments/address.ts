/**
 * The addresses of the experiments and the changes in the Lab: what a list shows, and from where on.
 * For the server, which reads them, and for the browser, which writes them.
 */
import {
  EXPERIMENT_SLUG,
  EXPERIMENT_STATUSES,
  EXPERIMENT_VERDICTS,
  type ExperimentStatus,
  type ExperimentVerdict,
} from "@ktrader/core/experiments"
import type { Route } from "next"

/** The state of an experiment that somebody asked to register again. It has one of the others too. */
export const REPEATED = "repeated"
export type AskedStatus = ExperimentStatus | ExperimentVerdict | typeof REPEATED
export const ASKED_STATUSES: readonly AskedStatus[] = [
  ...EXPERIMENT_STATUSES,
  ...EXPERIMENT_VERDICTS,
  REPEATED,
]

/** Null is no filter, and the newest. */
export interface ExperimentsAsked {
  text: string | null
  subject: string | null
  status: AskedStatus | null
  /** The study whose lines in the old record are asked for. */
  partOf: string | null
  /** `older` of the page before. */
  before: string | null
}

export const ALL_EXPERIMENTS: ExperimentsAsked = {
  text: null,
  subject: null,
  status: null,
  partOf: null,
  before: null,
}

/** Whether a state is one of those that say what came of the hypothesis. */
export const isVerdict = (status: AskedStatus): status is ExperimentVerdict =>
  EXPERIMENT_VERDICTS.some((verdict) => verdict === status)

export type Params = Readonly<Record<string, string | string[] | undefined>>

/** As long as `experiments_list` takes. */
const MOST_TEXT = 200
const MOST_CURSOR = 1_000

const one = (params: Params, name: string): string | null => {
  const value = params[name]
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null
}

/** Where a page begins. Anything that cannot be a place in a list means the newest. */
export const beforeIn = (params: Params): string | null => {
  const before = one(params, "before")
  return before !== null && before.length <= MOST_CURSOR ? before : null
}

/** `?practice` shows stand-in data. */
export const isPractice = ({ practice }: Params): boolean =>
  practice !== undefined

/** Turns the page's address into a request. Anything unknown means no filter. */
export function experimentsAsked(params: Params): ExperimentsAsked {
  const subject = one(params, "subject")
  const partOf = one(params, "study")
  const status = one(params, "state")
  return {
    text: one(params, "text")?.slice(0, MOST_TEXT) ?? null,
    subject: subject !== null && EXPERIMENT_SLUG.test(subject) ? subject : null,
    status: ASKED_STATUSES.find((each) => each === status) ?? null,
    partOf: partOf !== null && EXPERIMENT_SLUG.test(partOf) ? partOf : null,
    before: beforeIn(params),
  }
}

const addressOf = (
  path: string,
  values: Record<string, string | null>,
  practice: boolean
): Route => {
  const query = new URLSearchParams(
    Object.entries(values).filter(
      (entry): entry is [string, string] => entry[1] !== null
    )
  )
  if (practice) query.set("practice", "")
  const search = query.toString()
  return (search ? `${path}?${search}` : path) as Route
}

export const experimentsPath = (
  asked: Partial<ExperimentsAsked> = {},
  practice = false
): Route =>
  addressOf(
    "/lab/experiments",
    {
      text: asked.text ?? null,
      subject: asked.subject ?? null,
      state: asked.status ?? null,
      study: asked.partOf ?? null,
      before: asked.before ?? null,
    },
    practice
  )

export const experimentPath = (id: string, practice = false): Route =>
  addressOf(`/lab/experiments/${id}`, {}, practice)

/** The form of a new experiment, filled in from one that it continues. */
export const newExperimentPath = (
  followsId: string | null = null,
  practice = false
): Route => addressOf("/lab/experiments/new", { follows: followsId }, practice)

export const followsIn = (params: Params): string | null => {
  const id = one(params, "follows")
  return id !== null && EXPERIMENT_SLUG.test(id) ? id : null
}

export const changesPath = (
  before: string | null = null,
  practice = false
): Route => addressOf("/lab/changes", { before }, practice)
