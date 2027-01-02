/** Everything the Shepherd page shows: what `shepherd_read` answers, with the times as moments and each report in its parts. */

import {
  newestWakes,
  type PlainWake,
  type WakesContext,
} from "../../server/capabilities/shepherd"
import { isNewestFirst } from "../../server/newest-first"
import {
  type ReportPart,
  reportParts,
} from "../../server/shepherd/instructions"
import { storageOf } from "../../server/storage"
import { requireViewerPage } from "../owner"

export interface WakeChange {
  ts: number | null
  summary: string
  state: NonNullable<PlainWake["changes"]>[number]["state"]
  outcome: string | null
}
export interface WakeShown {
  /** Its name in file storage. */
  wake: string
  /** Null for one that cannot be read. */
  startedTs: number | null
  isOver: boolean
  /** The titles of the alarms that woke it. Empty when the day did. */
  alarms: string[]
  isResearch: boolean
  report: ReportPart[]
  problem: string | null
  /** Null when nobody can tell. */
  changes: WakeChange[] | null
  costDollars: number | null
}
export interface ShepherdReading {
  /** Null when it is on. */
  whyOff: string | null
  limitDollars: number | null
  nextTs: number | null
  problems: string[]
  wakes: WakeShown[]
  /** For the page of older ones. Null when there are none. */
  older: string | null
}

/** Wakes on one page: about two days with research every four hours. */
const MOST = 10

/** From the page's address. Anything that names no wake means the newest. */
export const beforeOf = (
  before: string | readonly string[] | undefined
): string | null =>
  typeof before === "string" && isNewestFirst(before) ? before : null

const moment = (text: string | null): number | null =>
  text === null ? null : Date.parse(text)

/** The owner's wakes, for the request at hand. Null when the account does not include what `shepherd_read` asks for. */
export async function requestWakes(): Promise<WakesContext | null> {
  const viewer = await requireViewerPage("system")
  return (
    viewer && {
      viewer,
      tools: {
        store: storageOf(viewer).store,
        now: () => Date.now(),
        env: process.env,
      },
    }
  )
}

export async function readShepherdPage(
  before: string | null,
  context: WakesContext
): Promise<ShepherdReading> {
  const read = await newestWakes({ most: MOST, before }, context)
  return {
    whyOff: read.whyOff,
    limitDollars: read.mayCostDollarsAWake,
    nextTs: moment(read.nextDayWakes),
    problems: [read.problem, read.changesProblem].filter((one) => one !== null),
    older: read.older,
    wakes: read.wakes.map((one) =>
      "started" in one
        ? shown(one)
        : {
            wake: one.wake,
            startedTs: null,
            isOver: true,
            alarms: [],
            isResearch: false,
            report: [],
            problem: one.problem,
            changes: null,
            costDollars: null,
          }
    ),
  }
}

const shown = (one: PlainWake): WakeShown => ({
  wake: one.wake,
  startedTs: moment(one.started),
  isOver: one.ended !== null || one.problem !== null,
  alarms: one.alarms.map(({ title }) => title),
  isResearch: one.research,
  report: one.report === null ? [] : reportParts(one.report),
  problem: one.problem,
  changes:
    one.changes?.map(({ time, summary, state, outcome }) => ({
      ts: moment(time),
      summary,
      state,
      outcome,
    })) ?? null,
  costDollars: one.costDollars,
})
